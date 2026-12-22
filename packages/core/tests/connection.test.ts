import { describe, expect, test } from "vite-plus/test";
import { connectApp, createAgent, identityRequest } from "./fixtures.ts";

const ignore = () => {};

describe("identity validation (WCP4/WCP5)", () => {
  test("accepts an app whose identity URL matches its directory record", () => {
    const agent = createAgent();
    const result = agent.connect(
      identityRequest("https://chart.example.com/app/?symbol=MSFT#top"),
      "https://chart.example.com",
      ignore,
    );
    expect(result).toEqual({
      type: "WCP5ValidateAppIdentityResponse",
      meta: { connectionAttemptUuid: "attempt-1", timestamp: new Date(0) },
      payload: {
        appId: "chart",
        instanceId: "uuid-1",
        instanceUuid: "uuid-2",
        implementationMetadata: {
          fdc3Version: "3.0",
          provider: "switchboard",
          providerVersion: "0.0.0",
          optionalFeatures: { UserChannelMembershipAPIs: true, DesktopAgentBridging: false },
          appMetadata: expect.objectContaining({ appId: "chart", instanceId: "uuid-1" }),
        },
      },
    });
  });

  test.each([
    ["an unknown URL", "https://chart.example.com/other/", "https://chart.example.com"],
    ["a mismatched origin", "https://chart.example.com/app/", "https://evil.example.com"],
    ["a relative URL", "/app/", "https://chart.example.com"],
    ["an app excluded by fdc3Version", "https://legacy.example.com/", "https://legacy.example.com"],
  ])("rejects %s", (_, url, origin) => {
    const result = createAgent().connect(identityRequest(url), origin, ignore);
    expect(result.type).toBe("WCP5ValidateAppIdentityFailedResponse");
  });

  test("rejects an actualUrl on another origin", () => {
    const result = createAgent().connect(
      identityRequest("https://chart.example.com/app/", {
        actualUrl: "https://evil.example.com/app/",
      }),
      "https://chart.example.com",
      ignore,
    );
    expect(result.type).toBe("WCP5ValidateAppIdentityFailedResponse");
  });

  test("a reloaded app reclaims its instanceId with the matching instanceUuid", () => {
    const agent = createAgent();
    const url = "https://chart.example.com/app/";
    const first = connectApp(agent, url);
    agent.disconnect(first.instanceId);

    const again = agent.connect(
      identityRequest(url, { instanceId: first.instanceId, instanceUuid: first.instanceUuid }),
      "https://chart.example.com",
      ignore,
    );
    expect(again.type === "WCP5ValidateAppIdentityResponse" && again.payload.instanceId).toBe(
      first.instanceId,
    );
  });

  test("an instanceId is not reissued while it is still connected or with a wrong uuid", () => {
    const agent = createAgent();
    const url = "https://chart.example.com/app/";
    const first = connectApp(agent, url);

    const whileConnected = agent.connect(
      identityRequest(url, { instanceId: first.instanceId, instanceUuid: first.instanceUuid }),
      "https://chart.example.com",
      ignore,
    );
    agent.disconnect(first.instanceId);
    const wrongUuid = agent.connect(
      identityRequest(url, { instanceId: first.instanceId, instanceUuid: "guess" }),
      "https://chart.example.com",
      ignore,
    );
    for (const result of [whileConnected, wrongUuid]) {
      expect(
        result.type === "WCP5ValidateAppIdentityResponse" && result.payload.instanceId,
      ).not.toBe(first.instanceId);
    }
  });
});
