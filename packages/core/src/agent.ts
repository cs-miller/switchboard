import { FDC3_VERSION } from "@finos/fdc3-standard";
import { Channels, RECOMMENDED_USER_CHANNELS } from "./channels.ts";
import type { Channel } from "./channels.ts";
import { AppDirectory } from "./directory/directory.ts";
import type { DirectoryApp } from "./directory/types.ts";
import { AppHandlers } from "./handlers/apps.ts";
import { ChannelHandlers } from "./handlers/channels.ts";
import type { RequestHandlers, RequestsByType, RequestType } from "./handlers/handler.ts";
import { IntentHandlers } from "./handlers/intents.ts";
import { matchOriginAndPath, parseUrl } from "./identity.ts";
import type { IdentityMatcher } from "./identity.ts";
import { InstanceRegistry } from "./instances.ts";
import type { AppInstance } from "./instances.ts";
import { Intents } from "./intents.ts";
import type { IntentResolver } from "./intents.ts";
import { isAppRequestMessage, notImplementedResponse } from "./messages.ts";
import type { DACP } from "./messages.ts";
import { Metadata } from "./metadata.ts";

export interface DesktopAgentOptions {
  /** App Directory records. Records whose `fdc3Version` excludes 3.0 are left out. */
  apps: Iterable<DirectoryApp>;
  provider?: string;
  providerVersion?: string;
  /** How an app's claimed identity URL is matched to a directory record. */
  identityMatcher?: IdentityMatcher;
  /** Called for each directory record that is left out, with the reason. */
  onExcludedApp?: (app: DirectoryApp, reason: string) => void;
  /** The User Channels apps can join. Defaults to the FDC3 recommended set. */
  userChannels?: Iterable<Channel>;
  /** Called with each message that is not a well-formed request. Such messages are ignored. */
  onInvalidMessage?: (instanceId: string, message: unknown) => void;
  /**
   * Picks who handles a raised intent when several running instances could. Without it, the
   * options go back to the app, whose client shows the intent resolver injected into it.
   */
  resolveIntent?: IntentResolver;
  uuid?: () => string;
  now?: () => Date;
}

export type ConnectResult =
  | DACP.WebConnectionProtocol5ValidateAppIdentitySuccessResponse
  | DACP.WebConnectionProtocol5ValidateAppIdentityFailedResponse;

/**
 * The environment-agnostic Desktop Agent. A host accepts connections (in a browser,
 * over the Web Connection Protocol), passes the identity request to {@link connect},
 * and then feeds each app's messages to {@link receive}.
 */
export class DesktopAgent {
  readonly directory: AppDirectory;
  readonly #instances: InstanceRegistry;
  readonly #channels: Channels;
  readonly #intents: Intents;
  readonly #appHandlers: AppHandlers;
  readonly #channelHandlers: ChannelHandlers;
  readonly #intentHandlers: IntentHandlers;
  readonly #handlers: RequestHandlers<RequestType>;
  readonly #identityMatcher: IdentityMatcher;
  readonly #now: () => Date;
  readonly #onInvalidMessage: DesktopAgentOptions["onInvalidMessage"];

  constructor(options: DesktopAgentOptions) {
    this.directory = new AppDirectory(options.apps, {
      fdc3Version: FDC3_VERSION,
      onExcluded: options.onExcludedApp,
    });
    this.#identityMatcher = options.identityMatcher ?? matchOriginAndPath;
    this.#now = options.now ?? (() => new Date());
    this.#onInvalidMessage = options.onInvalidMessage;

    const uuid = options.uuid ?? (() => crypto.randomUUID());
    const metadata = new Metadata(uuid, this.#now);
    const { directory } = this;
    const instances = new InstanceRegistry(uuid);
    const channels = new Channels(options.userChannels ?? RECOMMENDED_USER_CHANNELS);
    const intents = new Intents(directory, instances);
    this.#instances = instances;
    this.#channels = channels;
    this.#intents = intents;
    this.#appHandlers = new AppHandlers({
      directory,
      instances,
      metadata,
      provider: options.provider ?? "switchboard",
      providerVersion: options.providerVersion,
    });
    this.#channelHandlers = new ChannelHandlers({ channels, instances, metadata });
    this.#intentHandlers = new IntentHandlers({
      directory,
      instances,
      channels,
      intents,
      metadata,
      resolveIntent: options.resolveIntent,
    });

    // Answer with an error, so the app does not wait for a timeout.
    const notImplemented = (instance: AppInstance, request: DACP.AppRequestMessage): void => {
      instance.send(notImplementedResponse(request, metadata.response(instance, request)));
    };
    // TypeScript reports a request type missing from this table.
    this.#handlers = {
      ...this.#appHandlers.handlers,
      ...this.#channelHandlers.handlers,
      ...this.#intentHandlers.handlers,
      heartbeatAcknowledgementRequest: () => {},
      openRequest: notImplemented,
      closeRequest: notImplemented,
      createPrivateChannelRequest: notImplemented,
      privateChannelAddEventListenerRequest: notImplemented,
      privateChannelDisconnectRequest: notImplemented,
      privateChannelUnsubscribeEventListenerRequest: notImplemented,
    };
  }

  /**
   * Validates an app's identity (WCP4) and, if it is valid, registers a new instance
   * that receives messages through `send`.
   *
   * @param origin The origin the request actually came from, as the host observed it.
   */
  connect(
    request: DACP.WebConnectionProtocol4ValidateAppIdentity,
    origin: string,
    send: AppInstance["send"],
  ): ConnectResult {
    const meta = {
      connectionAttemptUuid: request.meta.connectionAttemptUuid,
      timestamp: this.#now(),
    };
    const fail = (message: string): ConnectResult => ({
      type: "WCP5ValidateAppIdentityFailedResponse",
      meta,
      payload: { message },
    });

    const { identityUrl, actualUrl, instanceId, instanceUuid } = request.payload;
    const identity = parseUrl(identityUrl);
    const actual = parseUrl(actualUrl);
    if (!identity || !actual) {
      return fail("identityUrl and actualUrl must be absolute URLs");
    }
    if (identity.origin !== origin || actual.origin !== origin) {
      return fail("identityUrl and actualUrl must have the origin the request came from");
    }
    const app = this.directory.all().find((record) => this.#identityMatcher(identity, record));
    if (!app) {
      return fail(`No app in the directory matches ${identityUrl}`);
    }

    const instance = this.#instances.add(app.appId, send, { instanceId, instanceUuid });
    return {
      type: "WCP5ValidateAppIdentityResponse",
      meta,
      payload: {
        appId: instance.appId,
        instanceId: instance.instanceId,
        instanceUuid: instance.instanceUuid,
        implementationMetadata: this.#appHandlers.implementationMetadata(app, instance.instanceId),
      },
    };
  }

  /** Forgets an instance, for example after WCP6Goodbye or when its window closes. */
  disconnect(instanceId: string): void {
    this.#instances.remove(instanceId);
    this.#channels.removeInstance(instanceId);
    this.#intents.removeInstance(instanceId);
    this.#intentHandlers.abandonResults(instanceId);
  }

  /**
   * Moves an instance to a User Channel, or out of its channel when `channelId` is null,
   * as `fdc3.joinUserChannel` and `fdc3.leaveCurrentChannel` do. For hosts, such as a
   * channel selector UI. Returns false if there is no such instance or User Channel.
   */
  joinUserChannel(instanceId: string, channelId: string | null): boolean {
    const instance = this.#instances.get(instanceId);
    return instance !== undefined && this.#channelHandlers.moveInstance(instance, channelId);
  }

  /**
   * Handles one message from a connected instance, as received from the wire.
   * Responses and events go through the instances' `send`.
   */
  async receive(instanceId: string, request: unknown): Promise<void> {
    const instance = this.#instances.get(instanceId);
    if (!instance) {
      throw new Error(`No connected instance ${instanceId}`);
    }
    if (!isAppRequestMessage(request)) {
      this.#onInvalidMessage?.(instanceId, request);
      return;
    }

    await dispatch(this.#handlers, instance, request.type, request);
  }
}

/** Passes a request to the handler for its type. */
async function dispatch<T extends RequestType>(
  handlers: RequestHandlers<RequestType>,
  instance: AppInstance,
  type: T,
  request: RequestsByType[T],
): Promise<void> {
  await handlers[type](instance, request);
}
