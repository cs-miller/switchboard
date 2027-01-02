import { FDC3_VERSION } from "@finos/fdc3-standard";
import { Channels, RECOMMENDED_USER_CHANNELS } from "./channels.ts";
import type { Channel } from "./channels.ts";
import { AppDirectory } from "./directory/directory.ts";
import type { DirectoryApp } from "./directory/types.ts";
import { AppHandlers } from "./handlers/apps.ts";
import { ChannelHandlers } from "./handlers/channels.ts";
import type { RequestHandlers, RequestsByType, RequestType } from "./handlers/handler.ts";
import { IntentHandlers } from "./handlers/intents.ts";
import { LifecycleHandlers } from "./handlers/lifecycle.ts";
import type { AppCloser } from "./handlers/lifecycle.ts";
import { Heartbeats } from "./heartbeats.ts";
import { matchUrlParts, parseUrl } from "./identity.ts";
import type { IdentityMatcher } from "./identity.ts";
import { InstanceRegistry } from "./instances.ts";
import type { AppInstance } from "./instances.ts";
import { Intents } from "./intents.ts";
import type { IntentResolver } from "./intents.ts";
import { Launches } from "./launches.ts";
import type { AppLauncher } from "./launches.ts";
import { isAppRequestMessage } from "./messages.ts";
import type { DACP } from "./messages.ts";
import { Metadata } from "./metadata.ts";

/** The shortest time the spec lets an agent allow by default. */
const DEFAULT_LAUNCH_TIMEOUT_MS = 15_000;

/** Slow, because an app that is disconnected by mistake stops working until it reloads. */
const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;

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
   * Picks who handles a raised intent when there are several options. Without it, the
   * options go back to the app, whose client shows the intent resolver injected into it.
   */
  resolveIntent?: IntentResolver;
  /** Starts a new instance of an app. Without it, only running instances can be used. */
  launchApp?: AppLauncher;
  /**
   * How long a launched app has to connect and add the listener for what it was launched
   * with. Defaults to 15 seconds.
   */
  launchTimeoutMs?: number;
  /** Closes an app that asks to be closed. Without it, apps cannot close themselves. */
  closeApp?: AppCloser;
  /**
   * How often to check that each app still responds, or `null` to never check. An app that
   * leaves three checks in a row unanswered is disconnected. Defaults to 30 seconds.
   */
  heartbeatIntervalMs?: number | null;
  /** Called after an app that stopped responding has been disconnected. */
  onUnresponsive?: (app: Pick<AppInstance, "appId" | "instanceId">) => void;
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
  readonly #launches: Launches;
  readonly #heartbeats: Heartbeats;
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
    this.#identityMatcher = options.identityMatcher ?? matchUrlParts;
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
    const launches = new Launches({
      launcher: options.launchApp,
      timeoutMs: options.launchTimeoutMs ?? DEFAULT_LAUNCH_TIMEOUT_MS,
      uuid,
    });
    this.#launches = launches;
    this.#heartbeats = new Heartbeats({
      intervalMs:
        options.heartbeatIntervalMs === undefined
          ? DEFAULT_HEARTBEAT_INTERVAL_MS
          : options.heartbeatIntervalMs,
      send: (instance) => {
        instance.send({ type: "heartbeatEvent", meta: metadata.event(), payload: {} });
      },
      onUnresponsive: ({ appId, instanceId }) => {
        this.disconnect(instanceId);
        options.onUnresponsive?.({ appId, instanceId });
      },
    });
    this.#appHandlers = new AppHandlers({
      directory,
      instances,
      metadata,
      provider: options.provider ?? "switchboard",
      providerVersion: options.providerVersion,
    });
    this.#channelHandlers = new ChannelHandlers({ channels, instances, launches, metadata });
    this.#intentHandlers = new IntentHandlers({
      directory,
      instances,
      channels,
      intents,
      launches,
      metadata,
      resolveIntent: options.resolveIntent,
    });

    const lifecycleHandlers = new LifecycleHandlers({
      directory,
      instances,
      channels,
      launches,
      metadata,
      closeApp: options.closeApp,
      disconnect: (instanceId) => {
        this.disconnect(instanceId);
      },
    });

    // TypeScript reports a request type missing from this table.
    this.#handlers = {
      ...this.#appHandlers.handlers,
      ...this.#channelHandlers.handlers,
      ...this.#intentHandlers.handlers,
      ...lifecycleHandlers.handlers,
      // Nothing to do: `receive` notes every message as a sign of life.
      heartbeatAcknowledgementRequest: () => {},
    };
  }

  /**
   * Validates an app's identity (WCP4) and, if it is valid, registers a new instance
   * that receives messages through `send`.
   *
   * @param origin The origin the request actually came from, as the host observed it.
   * @param launchId The id `launchApp` was given, if this is the window or frame it opened.
   */
  connect(
    request: DACP.WebConnectionProtocol4ValidateAppIdentity,
    origin: string,
    send: AppInstance["send"],
    launchId?: string,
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
    // Several records can match an URL, so the one that was launched goes before a better match.
    const awaited = launchId === undefined ? undefined : this.#launches.awaitedApp(launchId);
    const app =
      awaited && this.#identityMatcher(identity, awaited) > 0 ? awaited : this.#bestMatch(identity);
    if (!app) {
      return fail(`No app in the directory matches ${identityUrl}`);
    }

    // A new window can start with a copy of the ids of the window that opened it, so ignore
    // the ids a launched app presents. An app that is not the one launched (a login page, say)
    // connects as usual, and the launch keeps waiting.
    const isLaunched = launchId !== undefined && app === awaited;
    const previous = isLaunched ? undefined : { instanceId, instanceUuid };
    const instance = this.#instances.add(app.appId, send, previous);
    this.#heartbeats.start(instance);
    if (isLaunched) {
      this.#launches.connected(launchId, instance);
    }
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

  #bestMatch(identity: URL): DirectoryApp | undefined {
    let best: DirectoryApp | undefined;
    let bestScore = 0;
    for (const record of this.directory.all()) {
      const score = this.#identityMatcher(identity, record);
      if (score > bestScore) {
        best = record;
        bestScore = score;
      }
    }
    return best;
  }

  /** Forgets an instance, for example after WCP6Goodbye or when its window closes. */
  disconnect(instanceId: string): void {
    this.#instances.remove(instanceId);
    this.#heartbeats.stop(instanceId);
    this.#channelHandlers.leavePrivateChannels(instanceId);
    this.#channels.removeInstance(instanceId);
    this.#intents.removeInstance(instanceId);
    this.#intentHandlers.abandonResults(instanceId);
    this.#launches.removeInstance(instanceId);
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
    this.#heartbeats.alive(instanceId);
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
