import { DesktopAgent } from "../src/index.ts";
import type { AgentMessage, DACP, DesktopAgentOptions, DirectoryApp } from "../src/index.ts";

export const apps: Array<DirectoryApp> = [
  {
    appId: "chart",
    title: "Chart",
    type: "web",
    details: { url: "https://chart.example.com/app/" },
    version: "1.2.0",
    description: "Charts instruments",
    icons: [{ src: "https://chart.example.com/icon.png" }],
    interop: {
      intents: {
        listensFor: {
          ViewChart: { contexts: ["fdc3.instrument", "fdc3.instrumentList"] },
          StreamPrice: { contexts: ["fdc3.instrument"], resultType: "channel<fdc3.valuation>" },
        },
      },
    },
  },
  {
    appId: "blotter",
    title: "Blotter",
    type: "web",
    details: { url: "https://blotter.example.com/" },
    fdc3Version: "^3.0",
    interop: {
      intents: {
        listensFor: {
          ViewChart: { contexts: ["fdc3.instrument"] },
          StreamPrice: { contexts: ["fdc3.instrument"], resultType: "channel" },
          CreateOrder: { contexts: ["fdc3.instrument"], resultType: "fdc3.order" },
        },
      },
    },
  },
  {
    appId: "legacy",
    title: "Legacy",
    type: "web",
    details: { url: "https://legacy.example.com/" },
    fdc3Version: "<=2.2",
    interop: { intents: { listensFor: { ViewChart: { contexts: ["fdc3.instrument"] } } } },
  },
];

export function createAgent(options: Partial<DesktopAgentOptions> = {}): DesktopAgent {
  let next = 0;
  return new DesktopAgent({
    apps,
    providerVersion: "0.0.0",
    uuid: () => `uuid-${++next}`,
    now: () => new Date(0),
    // Off, so that tests only see the messages and timers they are about.
    heartbeatIntervalMs: null,
    ...options,
  });
}

export function identityRequest(
  identityUrl: string,
  extra: Partial<DACP.WebConnectionProtocol4ValidateAppIdentityPayload> = {},
): DACP.WebConnectionProtocol4ValidateAppIdentity {
  return {
    type: "WCP4ValidateAppIdentity",
    meta: { connectionAttemptUuid: "attempt-1", timestamp: new Date(0) },
    payload: { identityUrl, actualUrl: identityUrl, ...extra },
  };
}

type WithoutMeta<T> = T extends unknown ? Omit<T, "meta"> : never;

/** The response message that answers request `M`. */
type ResponseTo<M extends { type: string }> = Extract<
  DACP.AgentResponseMessage,
  { type: M["type"] extends `${infer Name}Request` ? `${Name}Response` : never }
>;

/** Connects an app by its directory URL and collects the messages sent to it. */
export function connectApp(
  agent: DesktopAgent,
  url: string,
  previous?: { instanceId: string; instanceUuid: string },
  launchId?: string,
) {
  const inbox: Array<AgentMessage> = [];
  const result = agent.connect(
    identityRequest(url, previous),
    new URL(url).origin,
    (message) => {
      inbox.push(message);
    },
    launchId,
  );
  if (result.type !== "WCP5ValidateAppIdentityResponse") {
    throw new Error(`Connection failed: ${result.payload.message}`);
  }
  const { instanceId } = result.payload;
  let request = 0;

  /** Sends a request and returns the response to it. */
  async function call<M extends WithoutMeta<DACP.AppRequestMessage>>(
    message: M,
  ): Promise<ResponseTo<M>> {
    const requestUuid = await send(message);
    const responseType = message.type.replace(/Request$/, "Response");
    const response = inbox.find(
      (received): received is ResponseTo<M> =>
        received.type === responseType &&
        "requestUuid" in received.meta &&
        received.meta.requestUuid === requestUuid,
    );
    if (!response) {
      throw new Error(`No response to ${message.type}`);
    }
    return response;
  }

  /**
   * Sends a message whose payload may not match its type, as a misbehaving app could,
   * and returns the response's payload.
   */
  async function callUnchecked(type: DACP.AppRequestMessage["type"], payload: unknown) {
    const requestUuid = await send({ type, payload });
    const response = inbox.find(
      (received) => "requestUuid" in received.meta && received.meta.requestUuid === requestUuid,
    );
    if (!response) {
      throw new Error(`No response to ${type}`);
    }
    return response.payload;
  }

  async function send(message: { type: string; payload: unknown }): Promise<string> {
    const requestUuid = `${instanceId}-request-${++request}`;
    await agent.receive(instanceId, { ...message, meta: { requestUuid, timestamp: new Date(0) } });
    return requestUuid;
  }

  /** The messages of one type received so far. */
  function received<T extends AgentMessage["type"]>(
    type: T,
  ): Array<Extract<AgentMessage, { type: T }>> {
    return inbox.filter(
      (message): message is Extract<AgentMessage, { type: T }> => message.type === type,
    );
  }

  return { ...result.payload, inbox, send, call, callUnchecked, received };
}
