import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { DesktopAgentOptions } from "../src/index.ts";
import { connectApp, createAgent } from "./fixtures.ts";

const CHART = "https://chart.example.com/app/";
const BLOTTER = "https://blotter.example.com/";
const INTERVAL_MS = 30_000;

type App = ReturnType<typeof connectApp>;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function setUp(options?: Partial<DesktopAgentOptions>) {
  const onUnresponsive = vi.fn<NonNullable<DesktopAgentOptions["onUnresponsive"]>>();
  const agent = createAgent({ heartbeatIntervalMs: undefined, onUnresponsive, ...options });
  return { agent, onUnresponsive, chart: connectApp(agent, CHART) };
}

/** Lets a number of intervals pass, with `each` run after every one. */
async function pass(intervals: number, each: () => Promise<void> = async () => {}) {
  for (let i = 0; i < intervals; i++) {
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    await each();
  }
}

/** Answers the latest heartbeat, as an app's client does. */
async function acknowledge(app: App) {
  const heartbeatEventUuid = app.received("heartbeatEvent").at(-1)!.meta.eventUuid;
  await app.send({ type: "heartbeatAcknowledgementRequest", payload: { heartbeatEventUuid } });
}

describe("heartbeats", () => {
  test("go to an app at each interval, and it stays connected while it answers", async () => {
    const { chart, onUnresponsive } = setUp();

    await pass(10, async () => acknowledge(chart));

    expect(chart.received("heartbeatEvent")).toHaveLength(10);
    expect(chart.received("heartbeatEvent")[0]).toEqual({
      type: "heartbeatEvent",
      meta: { eventUuid: expect.any(String), timestamp: new Date(0) },
      payload: {},
    });
    expect(onUnresponsive).not.toHaveBeenCalled();
  });

  test("disconnect an app that leaves three in a row unanswered", async () => {
    const { agent, chart, onUnresponsive } = setUp();
    const blotter = connectApp(agent, BLOTTER);
    const findCharts = async () => {
      const { payload } = await blotter.call({
        type: "findInstancesRequest",
        payload: { app: { appId: "chart" } },
      });
      return payload.appIdentifiers;
    };
    const { appId, instanceId } = chart;

    await pass(3, async () => acknowledge(blotter));
    expect(await findCharts()).toEqual([{ appId, instanceId }]);
    await pass(1, async () => acknowledge(blotter));

    expect(await findCharts()).toEqual([]);
    expect(onUnresponsive.mock.calls).toEqual([[{ appId, instanceId }]]);
    expect(chart.received("heartbeatEvent")).toHaveLength(3);
  });

  test("count any message from the app as an answer", async () => {
    const { chart, onUnresponsive } = setUp();

    await pass(3);
    await chart.call({ type: "getInfoRequest", payload: {} });
    await pass(3);
    expect(onUnresponsive).not.toHaveBeenCalled();

    await pass(1);
    expect(onUnresponsive).toHaveBeenCalledOnce();
  });

  test("stop when the app disconnects", () => {
    const { agent, chart } = setUp();

    agent.disconnect(chart.instanceId);

    expect(vi.getTimerCount()).toBe(0);
  });

  test("are not sent when turned off", () => {
    setUp({ heartbeatIntervalMs: null });

    expect(vi.getTimerCount()).toBe(0);
  });
});
