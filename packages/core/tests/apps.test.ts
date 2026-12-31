import { describe, expect, test } from "vite-plus/test";
import { connectApp, createAgent } from "./fixtures.ts";

const CHART = "https://chart.example.com/app/";
const BLOTTER = "https://blotter.example.com/";

describe("getInfo", () => {
  test("describes the agent and the calling instance", async () => {
    const agent = createAgent();
    const chart = connectApp(agent, CHART);
    const response = await chart.call({ type: "getInfoRequest", payload: {} });
    expect(response).toEqual({
      type: "getInfoResponse",
      meta: {
        requestUuid: `${chart.instanceId}-request-1`,
        responseUuid: expect.any(String),
        timestamp: new Date(0),
        source: { appId: "chart", instanceId: chart.instanceId },
      },
      payload: {
        implementationMetadata: expect.objectContaining({
          fdc3Version: "3.0",
          appMetadata: {
            appId: "chart",
            instanceId: chart.instanceId,
            title: "Chart",
            version: "1.2.0",
            description: "Charts instruments",
            icons: [{ src: "https://chart.example.com/icon.png" }],
          },
        }),
      },
    });
  });
});

describe("getAppMetadata", () => {
  test("returns directory metadata for an appId", async () => {
    const chart = connectApp(createAgent(), CHART);
    const response = await chart.call({
      type: "getAppMetadataRequest",
      payload: { app: { appId: "blotter" } },
    });
    expect(response.payload).toEqual({ appMetadata: { appId: "blotter", title: "Blotter" } });
  });

  test("resolves a fully qualified appId", async () => {
    const chart = connectApp(createAgent(), CHART);
    const response = await chart.call({
      type: "getAppMetadataRequest",
      payload: {
        app: { appId: "blotter@appd.example.com" },
      },
    });
    expect(response.payload).toEqual({ appMetadata: { appId: "blotter", title: "Blotter" } });
  });

  test("includes the instanceId of a running instance", async () => {
    const agent = createAgent();
    const chart = connectApp(agent, CHART);
    const blotter = connectApp(agent, BLOTTER);
    const response = await chart.call({
      type: "getAppMetadataRequest",
      payload: {
        app: { appId: "blotter", instanceId: blotter.instanceId },
      },
    });
    expect(response.payload).toEqual({
      appMetadata: { appId: "blotter", instanceId: blotter.instanceId, title: "Blotter" },
    });
  });

  test.each([
    ["an unknown app", { appId: "nope" }, "TargetAppUnavailable"],
    ["an app excluded by fdc3Version", { appId: "legacy" }, "TargetAppUnavailable"],
    ["an unknown instance", { appId: "blotter", instanceId: "nope" }, "TargetInstanceUnavailable"],
  ])("rejects %s", async (_, app, error) => {
    const chart = connectApp(createAgent(), CHART);
    const response = await chart.call({ type: "getAppMetadataRequest", payload: { app } });
    expect(response.payload).toEqual({ error });
  });

  test("rejects an instanceId that belongs to another app", async () => {
    const agent = createAgent();
    const chart = connectApp(agent, CHART);
    const response = await chart.call({
      type: "getAppMetadataRequest",
      payload: {
        app: { appId: "blotter", instanceId: chart.instanceId },
      },
    });
    expect(response.payload).toEqual({ error: "TargetInstanceUnavailable" });
  });
});

describe("findInstances", () => {
  test("lists the connected instances of an app", async () => {
    const agent = createAgent();
    const chart = connectApp(agent, CHART);
    const first = connectApp(agent, BLOTTER);
    const second = connectApp(agent, BLOTTER);
    const response = await chart.call({
      type: "findInstancesRequest",
      payload: { app: { appId: "blotter" } },
    });
    expect(response.payload).toEqual({
      appIdentifiers: [
        { appId: "blotter", instanceId: first.instanceId },
        { appId: "blotter", instanceId: second.instanceId },
      ],
    });
  });

  test("leaves out disconnected instances", async () => {
    const agent = createAgent();
    const chart = connectApp(agent, CHART);
    const blotter = connectApp(agent, BLOTTER);
    agent.disconnect(blotter.instanceId);
    const response = await chart.call({
      type: "findInstancesRequest",
      payload: { app: { appId: "blotter" } },
    });
    expect(response.payload).toEqual({ appIdentifiers: [] });
  });

  test("returns an empty list for an unknown app", async () => {
    const chart = connectApp(createAgent(), CHART);
    const response = await chart.call({
      type: "findInstancesRequest",
      payload: { app: { appId: "nope" } },
    });
    expect(response.payload).toEqual({ appIdentifiers: [] });
  });
});
