/**
 * Runs the FDC3 reference client (`@finos/fdc3-agent-proxy`, the part of `@finos/fdc3` that
 * implements the API for apps) against the agent in memory, so tests can use the agent as
 * an app would. `@finos/fdc3-get-agent` normally does the wiring below after its browser
 * handshake; here `DesktopAgent.connect` stands in for that handshake.
 */
import {
  AbstractMessaging,
  DefaultAppSupport,
  DefaultChannelSupport,
  DefaultHeartbeatSupport,
  DefaultIntentSupport,
  DesktopAgentProxy,
} from "@finos/fdc3-agent-proxy";
import type { RegisterableListener } from "@finos/fdc3-agent-proxy";
import { BrowserTypesCore } from "@finos/fdc3-schema";
import { LogLevel } from "@finos/fdc3-standard";
import type {
  AppIdentifier,
  AppIntent,
  Channel,
  ChannelSelector,
  DesktopAgent as FDC3,
  IntentResolver,
} from "@finos/fdc3-standard";
import type { DesktopAgent } from "../../src/index.ts";
import type { AgentMessage, DACP } from "../../src/index.ts";
import { identityRequest } from "../fixtures.ts";

const { isWebConnectionProtocol6Goodbye } = BrowserTypesCore;

/** How long the client waits for a response, kept short so a missing one fails fast. */
const TIMEOUT_MS = 250;

type ClientMessage = Parameters<AbstractMessaging["post"]>[0];

/** Waits for messages already in flight, and the client's handling of them, to finish. */
export async function settle(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

/**
 * An in-memory transport between one client and the agent. Messages are copied and
 * delivered asynchronously in order, as a MessagePort would deliver them.
 */
class InMemoryMessaging extends AbstractMessaging {
  readonly #agent: DesktopAgent;
  readonly #instanceId: string;
  readonly #listeners = new Map<string, RegisterableListener>();
  readonly #errors: Array<unknown>;
  #connected = true;

  constructor(
    agent: DesktopAgent,
    identity: Required<Pick<AppIdentifier, "appId" | "instanceId">>,
    errors: Array<unknown>,
  ) {
    super(identity);
    this.#agent = agent;
    this.#instanceId = identity.instanceId;
    this.#errors = errors;
  }

  /**
   * Delivers a message from the agent to the client's listeners. As with a MessagePort, each
   * message is a task of its own, so the client finishes handling one before the next arrives.
   * It relies on that: it starts waiting for an intent's result only once raiseIntent resolves.
   */
  deliver(message: AgentMessage): void {
    const copy = structuredClone(message);
    setTimeout(() => {
      if (!this.#connected) {
        return;
      }
      for (const listener of this.#listeners.values()) {
        if (listener.filter(copy)) {
          listener.action(copy);
        }
      }
    }, 0);
  }

  createUUID(): string {
    return crypto.randomUUID();
  }

  async post(message: ClientMessage): Promise<void> {
    const copy = structuredClone(message);
    queueMicrotask(() => {
      if (isWebConnectionProtocol6Goodbye(copy)) {
        this.#connected = false;
        this.#agent.disconnect(this.#instanceId);
        return;
      }
      this.#agent.receive(this.#instanceId, copy).catch((error: unknown) => {
        this.#errors.push(error);
      });
    });
  }

  register(listener: RegisterableListener): void {
    if (listener.id === null) {
      throw new Error("The client registered a listener without an id");
    }
    this.#listeners.set(listener.id, listener);
  }

  unregister(id: string): void {
    this.#listeners.delete(id);
  }

  createMeta(): DACP.AppRequestMessage["meta"] {
    return {
      requestUuid: this.createUUID(),
      timestamp: new Date(),
      source: this.getAppIdentifier(),
    };
  }

  async disconnect(): Promise<void> {
    await this.post({ type: "WCP6Goodbye", meta: { timestamp: new Date() } });
  }
}

/**
 * Stands in for a channel selector injected by the agent. It records what the client tells
 * it, and `select` acts as the user picking a channel in it.
 */
export class RecordingChannelSelector implements ChannelSelector {
  readonly updates: Array<{ channelId: string | null; channels: Array<Channel> }> = [];
  #onChange: ((channelId: string | null) => void) | undefined;

  async connect(): Promise<void> {}
  async disconnect(): Promise<void> {}

  async updateChannel(channelId: string | null, channels: Array<Channel>): Promise<void> {
    this.updates.push({ channelId, channels });
  }

  setChannelChangeCallback(callback: (channelId: string | null) => void): void {
    this.#onChange = callback;
  }

  select(channelId: string | null): void {
    if (!this.#onChange) {
      throw new Error("The client did not register a channel change callback");
    }
    this.#onChange(channelId);
  }
}

type ClientIntentChoice = Awaited<ReturnType<IntentResolver["chooseIntent"]>>;

/**
 * Stands in for an intent resolver injected by the agent. It records the options the client
 * shows, and `choose` acts as the user picking one, or cancelling by returning nothing.
 */
export class RecordingIntentResolver implements IntentResolver {
  readonly requests: Array<Array<AppIntent>> = [];
  choose: (appIntents: Array<AppIntent>) => ClientIntentChoice = () => {
    throw new Error("The test did not expect the intent resolver to open");
  };

  async connect(): Promise<void> {}
  async disconnect(): Promise<void> {}

  async chooseIntent(appIntents: Array<AppIntent>): Promise<ClientIntentChoice> {
    this.requests.push(appIntents);
    return this.choose(appIntents);
  }
}

/** A connected app in a test: its FDC3 API plus the harness's handles on it. */
export interface TestClient {
  /** The FDC3 API as the app sees it. */
  fdc3: FDC3;
  /** Disconnects the client, sending WCP6Goodbye, as `@finos/fdc3` does when its page closes. */
  disconnect(): Promise<void>;
  appId: string;
  instanceId: string;
  channelSelector: RecordingChannelSelector;
  intentResolver: RecordingIntentResolver;
  /** Errors the agent raised while handling this client's messages. */
  errors: Array<unknown>;
}

/** Where the agent's messages for a client go, once its transport exists. */
interface TransportLink {
  messaging?: InMemoryMessaging;
}

/** Connects an app by its directory URL and returns the reference client's API for it. */
export async function connectClient(
  agent: DesktopAgent,
  url: string,
  launchId?: string,
): Promise<TestClient> {
  // The agent sends nothing until the client makes a request, so no message is lost
  // before the transport exists.
  const link: TransportLink = {};
  const result = agent.connect(
    identityRequest(url),
    new URL(url).origin,
    (message) => {
      link.messaging?.deliver(message);
    },
    launchId,
  );
  if (result.type !== "WCP5ValidateAppIdentityResponse") {
    throw new Error(`Connection failed: ${result.payload.message}`);
  }
  const { appId, instanceId } = result.payload;
  const errors: Array<unknown> = [];
  const messaging = new InMemoryMessaging(agent, { appId, instanceId }, errors);
  link.messaging = messaging;

  const channelSelector = new RecordingChannelSelector();
  const intentResolver = new RecordingIntentResolver();
  const heartbeat = new DefaultHeartbeatSupport(messaging);
  const channels = new DefaultChannelSupport(messaging, channelSelector, TIMEOUT_MS);
  const intents = new DefaultIntentSupport(messaging, intentResolver, TIMEOUT_MS, TIMEOUT_MS);
  const apps = new DefaultAppSupport(messaging, TIMEOUT_MS, TIMEOUT_MS);
  const fdc3 = new DesktopAgentProxy(
    heartbeat,
    channels,
    intents,
    apps,
    [heartbeat, channels, intentResolver, channelSelector],
    // The client logs every message at its default level, DEBUG. ERROR still reports
    // timeouts. (It ignores LogLevel.NONE, which is 0, as if no level were given.)
    LogLevel.ERROR,
  );
  await fdc3.connect();

  const current = await channels.getUserChannel();
  await channelSelector.updateChannel(current?.id ?? null, await channels.getUserChannels());

  return {
    fdc3,
    disconnect: async () => fdc3.disconnect(),
    appId,
    instanceId,
    channelSelector,
    intentResolver,
    errors,
  };
}
