import { CloseError, OpenError } from "@finos/fdc3-standard";
import { isContext } from "../channels.ts";
import type { Channels } from "../channels.ts";
import type { AppDirectory } from "../directory/directory.ts";
import type { AppInstance, InstanceRegistry } from "../instances.ts";
import type { Launches, LaunchFailure } from "../launches.ts";
import type { DACP } from "../messages.ts";
import type { Metadata } from "../metadata.ts";
import type { RequestHandlers } from "./handler.ts";
import { isAppIdentifier } from "./validation.ts";

type LifecycleRequestType = "openRequest" | "closeRequest";

/**
 * Closes an instance's window or frame, because the app asked for it. If this throws, the app
 * is told that it could not be closed and stays connected.
 */
export type AppCloser = (app: Pick<AppInstance, "appId" | "instanceId">) => void | Promise<void>;

const OPEN_ERRORS: Record<LaunchFailure, OpenError> = {
  failed: OpenError.ErrorOnLaunch,
  notConnected: OpenError.ApiTimeout,
  notReady: OpenError.AppTimeout,
};

const errorOnClose: string = CloseError.ErrorOnClose;
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the message schema allows every CloseError, but the type generated from it only has ApiTimeout.
const ERROR_ON_CLOSE = errorOnClose as "ApiTimeout";

/** Handles opening apps, and apps closing themselves. */
export class LifecycleHandlers {
  readonly #directory: AppDirectory;
  readonly #instances: InstanceRegistry;
  readonly #channels: Channels;
  readonly #launches: Launches;
  readonly #metadata: Metadata;
  readonly #closeApp: AppCloser | undefined;
  readonly #disconnect: (instanceId: string) => void;

  constructor(options: {
    directory: AppDirectory;
    instances: InstanceRegistry;
    channels: Channels;
    launches: Launches;
    metadata: Metadata;
    closeApp: AppCloser | undefined;
    disconnect: (instanceId: string) => void;
  }) {
    this.#directory = options.directory;
    this.#instances = options.instances;
    this.#channels = options.channels;
    this.#launches = options.launches;
    this.#metadata = options.metadata;
    this.#closeApp = options.closeApp;
    this.#disconnect = options.disconnect;
  }

  readonly handlers: RequestHandlers<LifecycleRequestType> = {
    openRequest: async (instance, request) => {
      const payload = await this.#open(instance, request.payload);
      // Launching takes time, in which the app that asked for it may have gone.
      if (this.#isConnected(instance)) {
        instance.send({
          type: "openResponse",
          meta: this.#metadata.response(instance, request),
          payload,
        });
      }
    },
    closeRequest: async (instance, request) => {
      const { appId, instanceId } = instance;
      try {
        if (!this.#closeApp) {
          throw new Error("The host cannot close apps");
        }
        await this.#closeApp({ appId, instanceId });
      } catch {
        if (this.#isConnected(instance)) {
          instance.send({
            type: "closeResponse",
            meta: this.#metadata.response(instance, request),
            payload: { error: ERROR_ON_CLOSE },
          });
        }
        return;
      }
      // There is no response to a successful close, as the app is gone.
      if (this.#isConnected(instance)) {
        this.#disconnect(instanceId);
      }
    },
  };

  /** Launches an app and, if there is a context for it, delivers that once it listens. */
  async #open(
    instance: AppInstance,
    { app: target, context, metadata }: DACP.OpenRequestPayload,
  ): Promise<DACP.OpenResponsePayload> {
    // Opening always starts a new instance, so an instanceId in the target has no meaning.
    if (!isAppIdentifier(target)) {
      return { error: OpenError.InvalidArguments };
    }
    if (context !== undefined && !isContext(context)) {
      return { error: OpenError.MalformedContext };
    }
    const app = this.#directory.get(target.appId);
    if (!app) {
      return { error: OpenError.AppNotFound };
    }
    if (!this.#launches.available) {
      return { error: OpenError.ResolverUnavailable };
    }

    // The timestamp is when the app was opened, so take it before launching.
    const contextMetadata = context && this.#metadata.context(instance, metadata);
    const result = await this.#launches.launch(
      app,
      ({ instanceId }) =>
        context === undefined || this.#channels.hasAgentLevelListener(instanceId, context.type),
    );
    if ("failure" in result) {
      return { error: OPEN_ERRORS[result.failure] };
    }
    const { appId, instanceId } = result.instance;
    if (context && contextMetadata) {
      result.instance.send({
        type: "broadcastEvent",
        meta: this.#metadata.event(),
        payload: { channelId: null, context, metadata: contextMetadata },
      });
    }
    return { appIdentifier: { appId, instanceId } };
  }

  #isConnected(instance: AppInstance): boolean {
    return this.#instances.get(instance.instanceId) === instance;
  }
}
