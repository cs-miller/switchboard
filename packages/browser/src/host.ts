import { DesktopAgent, FDC3_VERSION } from "@switchboard/core";
import type { AppInstance, DACP, DesktopAgentOptions, DirectoryApp } from "@switchboard/core";
import { isGoodbye, isHello, isIdentityRequest } from "./messages.ts";

/**
 * Opens an app and returns its window: the `contentWindow` of a new frame, or what
 * `window.open` returned. The app finds the agent through its parent or opener, so it must
 * not be opened with `noopener`. Return the window as soon as it exists, as an app that
 * connects before that is not recognized as the launched one. If this throws or returns null,
 * the launch fails.
 */
export type WindowOpener = (app: DirectoryApp) => Window | null | Promise<Window | null>;

/** Closes the window or removes the frame of an app that asked to be closed. */
export type WindowCloser = (
  window: Window,
  app: Pick<AppInstance, "appId" | "instanceId">,
) => void | Promise<void>;

export interface BrowserHostOptions extends Omit<DesktopAgentOptions, "launchApp" | "closeApp"> {
  /** Opens an app. Without it, only apps that are already open can be used. */
  openWindow?: WindowOpener;
  /** Closes an app that asks for it. Without it, apps cannot close themselves. */
  closeWindow?: WindowCloser;
  /** The page of the channel selector that apps load into a frame, or `false` for none. */
  channelSelectorUrl?: string | false;
  /** The page of the intent resolver that apps load into a frame, or `false` for none. */
  intentResolverUrl?: string | false;
  /** Called when handling a message from an app failed. Logs to the console by default. */
  onError?: (error: unknown, app: Pick<AppInstance, "appId" | "instanceId">) => void;
}

/** An app that passed identity validation, and how to reach it. */
interface Connection {
  appId: string;
  instanceId: string;
  window: Window;
  port: MessagePort;
}

/** What is known about a window, kept for as long as the window itself exists. */
interface KnownWindow {
  /** The id of the launch that opened it, if this host did. */
  launchId?: string;
  /** The instanceUuids issued to it. */
  issued: Set<string>;
  connection?: Connection;
}

/**
 * Runs a {@link DesktopAgent} in a page and connects apps to it over the FDC3 Web Connection
 * Protocol. Apps run in frames of the page or in windows it opened, and connect with
 * `getAgent()` from `@finos/fdc3`.
 */
export class BrowserHost {
  readonly agent: DesktopAgent;
  readonly #window: Window;
  readonly #closeWindow: WindowCloser | undefined;
  readonly #channelSelectorUrl: string | false;
  readonly #intentResolverUrl: string | false;
  readonly #onError: NonNullable<BrowserHostOptions["onError"]>;
  readonly #windows = new WeakMap<Window, KnownWindow>();
  readonly #connections = new Map<string, Connection>();

  /** @param window The window that apps connect to, which is their parent or opener. */
  constructor(window: Window, options: BrowserHostOptions) {
    const {
      openWindow,
      closeWindow,
      channelSelectorUrl = false,
      intentResolverUrl = false,
      onError = (error) => {
        console.error(error);
      },
      ...agentOptions
    } = options;
    this.#window = window;
    this.#closeWindow = closeWindow;
    this.#channelSelectorUrl = channelSelectorUrl;
    this.#intentResolverUrl = intentResolverUrl;
    this.#onError = onError;
    this.agent = new DesktopAgent({
      ...agentOptions,
      ...(openWindow && {
        launchApp: async (app, launchId) => this.#launch(openWindow, app, launchId),
      }),
      ...(closeWindow && { closeApp: async ({ instanceId }) => this.#close(instanceId) }),
      onUnresponsive: (app) => {
        this.#forget(app.instanceId);
        agentOptions.onUnresponsive?.(app);
      },
    });
    window.addEventListener("message", this.#onWindowMessage);
  }

  /** Stops accepting apps and disconnects the connected ones. */
  dispose(): void {
    this.#window.removeEventListener("message", this.#onWindowMessage);
    for (const instanceId of this.#connections.keys()) {
      this.#disconnect(instanceId);
    }
  }

  async #launch(openWindow: WindowOpener, app: DirectoryApp, launchId: string): Promise<void> {
    const opened = await openWindow(app);
    if (!opened) {
      throw new Error(`No window was opened for ${app.appId}`);
    }
    this.#known(opened).launchId = launchId;
  }

  async #close(instanceId: string): Promise<void> {
    const connection = this.#connections.get(instanceId);
    if (!connection) {
      throw new Error(`No connected instance ${instanceId}`);
    }
    const { appId, window } = connection;
    await this.#closeWindow?.(window, { appId, instanceId });
    this.#forget(instanceId);
  }

  #known(window: Window): KnownWindow {
    let known = this.#windows.get(window);
    if (!known) {
      known = { issued: new Set() };
      this.#windows.set(window, known);
    }
    return known;
  }

  /** Answers WCP1Hello with a MessagePort, over which everything else is sent. */
  readonly #onWindowMessage = ({ data, source, origin }: MessageEvent<unknown>): void => {
    // Pages with an opaque origin, such as sandboxed frames, have no identity to validate.
    if (!source || origin === "null" || !isHello(data)) {
      return;
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only other windows can send messages to a window's own listener.
    const window = source as Window;
    const { port1, port2 } = new MessageChannel();
    this.#awaitIdentity(port1, window, origin);
    const handshake: DACP.WebConnectionProtocol3Handshake = {
      type: "WCP3Handshake",
      meta: {
        connectionAttemptUuid: data.meta.connectionAttemptUuid,
        timestamp: new Date(),
      },
      payload: {
        fdc3Version: FDC3_VERSION,
        channelSelectorUrl: this.#channelSelectorUrl,
        intentResolverUrl: this.#intentResolverUrl,
      },
    };
    window.postMessage(handshake, { targetOrigin: origin, transfer: [port2] });
  };

  /** Waits for WCP4ValidateAppIdentity on a new port, and ignores anything before it. */
  #awaitIdentity(port: MessagePort, window: Window, origin: string): void {
    let connection: Connection | undefined;
    port.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
      if (connection) {
        this.#receive(connection, data);
      } else if (isIdentityRequest(data)) {
        connection = this.#connect(port, window, origin, data);
      }
    });
    port.start();
  }

  #connect(
    port: MessagePort,
    window: Window,
    origin: string,
    request: DACP.WebConnectionProtocol4ValidateAppIdentity,
  ): Connection | undefined {
    const known = this.#known(window);
    // A window shows one page at a time, so the app connected from it before is gone, even
    // if its goodbye did not arrive.
    if (known.connection) {
      this.#disconnect(known.connection.instanceId);
    }
    const { instanceId: _, instanceUuid, ...payload } = request.payload;
    const result = this.agent.connect(
      {
        ...request,
        // A new window can start with a copy of the ids of the window that opened it, so
        // ids are only valid in the window they were issued to.
        payload:
          instanceUuid !== undefined && known.issued.has(instanceUuid) ? request.payload : payload,
      },
      origin,
      (message) => {
        port.postMessage(message);
      },
      known.launchId,
    );
    port.postMessage(result);
    if (result.type === "WCP5ValidateAppIdentityFailedResponse") {
      port.close();
      return undefined;
    }
    const connection: Connection = {
      appId: result.payload.appId,
      instanceId: result.payload.instanceId,
      window,
      port,
    };
    known.issued.add(result.payload.instanceUuid);
    known.connection = connection;
    this.#connections.set(connection.instanceId, connection);
    return connection;
  }

  #receive(connection: Connection, message: unknown): void {
    const { appId, instanceId } = connection;
    // Messages that were on their way when the app was disconnected can still arrive.
    if (this.#connections.get(instanceId) !== connection) {
      return;
    }
    if (isGoodbye(message)) {
      this.#disconnect(instanceId);
      return;
    }
    this.agent.receive(instanceId, message).catch((error: unknown) => {
      this.#onError(error, { appId, instanceId });
    });
  }

  #disconnect(instanceId: string): void {
    this.#forget(instanceId);
    this.agent.disconnect(instanceId);
  }

  /** Drops the connection to an app that the agent disconnects, or is about to. */
  #forget(instanceId: string): void {
    const connection = this.#connections.get(instanceId);
    if (connection) {
      connection.port.close();
      this.#connections.delete(instanceId);
      delete this.#known(connection.window).connection;
    }
  }
}
