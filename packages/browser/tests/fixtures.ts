import type {
  AgentMessage,
  AppInstance,
  ConnectResult,
  DACP,
  DirectoryApp,
} from "@switchboard/core";
import { BrowserHost } from "../src/index.ts";
import type { BrowserHostOptions } from "../src/index.ts";

export const apps: Array<DirectoryApp> = [
  { appId: "one", title: "One", type: "web", details: { url: "https://one.example.com/" } },
  { appId: "two", title: "Two", type: "web", details: { url: "https://two.example.com/" } },
];

/** Waits for messages already in flight over ports to arrive and be handled. */
export async function settle(): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
}

interface Handshake {
  message: DACP.WebConnectionProtocol3Handshake;
  port: MessagePort;
}

/** Any message an app receives over its port. */
type ReceivedMessage = AgentMessage | ConnectResult;

/** Stands in for an app's window, and for what `getAgent()` does in it. */
export class FakeAppWindow extends EventTarget {
  /** What the host posted to this window. */
  readonly received: Array<{ message: unknown; targetOrigin: string; port: MessagePort }> = [];

  /** This window, as the host sees it. */
  get proxy(): Window {
    const target: EventTarget = this;
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the host only posts messages to an app's window.
    return target as Window;
  }

  postMessage(
    message: unknown,
    { targetOrigin, transfer }: { targetOrigin: string; transfer: [MessagePort] },
  ): void {
    this.received.push({ message, targetOrigin, port: transfer[0] });
  }
}

/** Runs a host in a window that tests can send messages to. */
export function createHost(options: Partial<BrowserHostOptions> = {}) {
  const page = new EventTarget();
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the host only listens for messages on its own window.
  const host = new BrowserHost(page as Window, { apps, heartbeatIntervalMs: null, ...options });

  function send(data: unknown, source: FakeAppWindow | null, origin: string): void {
    page.dispatchEvent(Object.assign(new Event("message"), { data, source, origin }));
  }

  /** Sends WCP1Hello from a window and returns the answer, if there is one. */
  function sayHello(window: FakeAppWindow, origin: string): Handshake | undefined {
    const before = window.received.length;
    send(
      {
        type: "WCP1Hello",
        meta: { connectionAttemptUuid: "attempt", timestamp: new Date() },
        payload: { identityUrl: `${origin}/`, actualUrl: `${origin}/`, fdc3Version: "3.0" },
      },
      window,
      origin,
    );
    const answer = window.received[before];
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- tests check what it is.
    return answer && { ...answer, message: answer.message as Handshake["message"] };
  }

  /** Connects an app from a window, as `getAgent()` does. */
  async function connect(
    window: FakeAppWindow,
    origin: string,
    ids: Partial<Pick<AppInstance, "instanceId" | "instanceUuid">> = {},
  ) {
    const handshake = sayHello(window, origin);
    if (!handshake) {
      throw new Error("The host did not answer WCP1Hello");
    }
    const { port } = handshake;
    const inbox: Array<ReceivedMessage> = [];
    port.addEventListener("message", ({ data }: MessageEvent<ReceivedMessage>) => {
      inbox.push(data);
    });
    port.start();
    port.postMessage({
      type: "WCP4ValidateAppIdentity",
      meta: { connectionAttemptUuid: "attempt", timestamp: new Date() },
      payload: { identityUrl: `${origin}/`, actualUrl: `${origin}/`, ...ids },
    });
    await settle();
    const result = inbox[0];
    const { instanceId, instanceUuid } =
      result?.type === "WCP5ValidateAppIdentityResponse"
        ? result.payload
        : { instanceId: "", instanceUuid: "" };

    /** Sends a request and returns the payload of what the app receives next. */
    async function call(type: string, payload: unknown) {
      const next = inbox.length;
      port.postMessage({ type, meta: { requestUuid: type, timestamp: new Date() }, payload });
      await settle();
      return inbox[next]?.payload;
    }
    return { port, inbox, call, instanceId, instanceUuid };
  }

  return { host, send, sayHello, connect };
}
