import { DesktopAgent } from "../src/index.ts";
import type { AgentMessage, DACP, DirectoryApp } from "../src/index.ts";

export const apps: Array<DirectoryApp> = [
  {
    appId: "chart",
    title: "Chart",
    type: "web",
    details: { url: "https://chart.example.com/app/" },
    version: "1.2.0",
    description: "Charts instruments",
    icons: [{ src: "https://chart.example.com/icon.png" }],
  },
  {
    appId: "blotter",
    title: "Blotter",
    type: "web",
    details: { url: "https://blotter.example.com/" },
    fdc3Version: "^3.0",
  },
  {
    appId: "legacy",
    title: "Legacy",
    type: "web",
    details: { url: "https://legacy.example.com/" },
    fdc3Version: "<=2.2",
  },
];

export function createAgent(): DesktopAgent {
  let next = 0;
  return new DesktopAgent({
    apps,
    providerVersion: "0.0.0",
    uuid: () => `uuid-${++next}`,
    now: () => new Date(0),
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

/** Connects an app by its directory URL and collects the messages sent to it. */
export function connectApp(agent: DesktopAgent, url: string) {
  const inbox: Array<AgentMessage> = [];
  const result = agent.connect(identityRequest(url), new URL(url).origin, (message) => {
    inbox.push(message);
  });
  if (result.type !== "WCP5ValidateAppIdentityResponse") {
    throw new Error(`Connection failed: ${result.payload.message}`);
  }
  const { instanceId } = result.payload;
  let request = 0;

  /** Sends a request and returns the response to it. */
  async function call(message: WithoutMeta<DACP.AppRequestMessage>): Promise<AgentMessage> {
    const requestUuid = `${instanceId}-request-${++request}`;
    await agent.receive(instanceId, { ...message, meta: { requestUuid, timestamp: new Date(0) } });
    const response = inbox.find(
      (message) => "requestUuid" in message.meta && message.meta.requestUuid === requestUuid,
    );
    if (!response) {
      throw new Error(`No response to ${message.type}`);
    }
    return response;
  }

  return { ...result.payload, inbox, call };
}
