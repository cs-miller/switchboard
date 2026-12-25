import { expect, test } from "vite-plus/test";
import { DesktopAgent } from "../src/index.ts";
import type { AgentMessage } from "../src/index.ts";
import { apps, identityRequest } from "./fixtures.ts";

test.each([
  ["a non-object", "hello"],
  ["an unknown type", { type: "fooRequest", meta: { requestUuid: "r" }, payload: {} }],
  ["a response type", { type: "broadcastResponse", meta: { requestUuid: "r" }, payload: {} }],
  ["a missing requestUuid", { type: "getInfoRequest", meta: {}, payload: {} }],
  ["a missing payload", { type: "getInfoRequest", meta: { requestUuid: "r" } }],
])("ignores %s and reports it", async (_, message) => {
  const invalid: Array<unknown> = [];
  const agent = new DesktopAgent({
    apps,
    onInvalidMessage: (_instanceId, received) => invalid.push(received),
  });
  const inbox: Array<AgentMessage> = [];
  const url = "https://chart.example.com/app/";
  const result = agent.connect(identityRequest(url), new URL(url).origin, (sent) => {
    inbox.push(sent);
  });
  if (result.type !== "WCP5ValidateAppIdentityResponse") {
    throw new Error("connection failed");
  }

  await agent.receive(result.payload.instanceId, message);
  expect(inbox).toEqual([]);
  expect(invalid).toEqual([message]);
});

test("rejects messages for an instance that is not connected", async () => {
  const agent = new DesktopAgent({ apps });
  await expect(agent.receive("nope", {})).rejects.toThrow("No connected instance nope");
});
