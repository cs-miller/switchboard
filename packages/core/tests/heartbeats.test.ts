import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { DesktopAgentOptions } from "../src/index.ts";
import { connectApp, createAgent } from "./fixtures.ts";

const CHART = "https://chart.example.com/app/";
const BLOTTER = "https://blotter.example.com/";
const INTERVAL_MS = 30_000;
const INSTRUMENT = { type: "fdc3.instrument", id: { ticker: "AAPL" } };

type App = ReturnType<typeof connectApp>;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function setUp(options?: Partial<DesktopAgentOptions>) {
  const onResponsiveChange = vi.fn<NonNullable<DesktopAgentOptions["onResponsiveChange"]>>();
  const agent = createAgent({ heartbeatIntervalMs: undefined, onResponsiveChange, ...options });
  return { agent, onResponsiveChange, chart: connectApp(agent, CHART) };
}

/** Lets a number of intervals pass, with `each` run after every one. */
async function pass(intervals: number, each: () => Promise<void> = async () => {}) {
  for (let i = 0; i < intervals; i++) {
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    await each();
  }
}

async function listen(app: App) {
  await app.call({ type: "addIntentListenerRequest", payload: { intent: "ViewChart" } });
}

/** Answers the latest heartbeat, as an app's client does. */
async function acknowledge(app: App) {
  const heartbeatEventUuid = app.received("heartbeatEvent").at(-1)!.meta.eventUuid;
  await app.send({ type: "heartbeatAcknowledgementRequest", payload: { heartbeatEventUuid } });
}

describe("heartbeats", () => {
  test("go to an app at each interval, and it counts as responsive while it answers", async () => {
    const { chart, onResponsiveChange } = setUp();

    await pass(10, async () => acknowledge(chart));

    expect(chart.received("heartbeatEvent")).toHaveLength(10);
    expect(chart.received("heartbeatEvent")[0]).toEqual({
      type: "heartbeatEvent",
      meta: { eventUuid: expect.any(String), timestamp: new Date(0) },
      payload: {},
    });
    expect(onResponsiveChange).not.toHaveBeenCalled();
  });

  test("find an app that leaves three in a row unanswered, which then gets no intents", async () => {
    const { agent, chart, onResponsiveChange } = setUp();
    const blotter = connectApp(agent, BLOTTER);
    await listen(chart);
    const { appId, instanceId } = chart;
    const raise = async () =>
      blotter.callUnchecked("raiseIntentRequest", {
        intent: "ViewChart",
        context: INSTRUMENT,
        app: { appId, instanceId },
      });

    await pass(3, async () => acknowledge(blotter));
    expect(await raise()).toHaveProperty("intentResolution");
    expect(onResponsiveChange).not.toHaveBeenCalled();
    await pass(5, async () => acknowledge(blotter));

    expect(onResponsiveChange.mock.calls).toEqual([[{ appId, instanceId }, false]]);
    expect(chart.received("heartbeatEvent")).toHaveLength(3);
    expect(await raise()).toEqual({ error: "IntentDeliveryFailed" });
    expect(chart.received("intentEvent")).toHaveLength(1);
  });

  test("let an app that responds again carry on, with its channel and listeners", async () => {
    const { agent, chart, onResponsiveChange } = setUp();
    const blotter = connectApp(agent, BLOTTER);
    const channelId = "fdc3.channel.1";
    await listen(chart);
    await chart.call({
      type: "addContextListenerRequest",
      payload: { channelId: null, contextType: null },
    });
    await chart.call({ type: "joinUserChannelRequest", payload: { channelId } });
    await pass(4, async () => acknowledge(blotter));

    // Sent while it is paused, so it is waiting for the app.
    await blotter.call({ type: "broadcastRequest", payload: { channelId, context: INSTRUMENT } });
    expect(chart.received("broadcastEvent")).toHaveLength(1);
    await acknowledge(chart);

    const { appId, instanceId } = chart;
    expect(onResponsiveChange.mock.calls.at(-1)).toEqual([{ appId, instanceId }, true]);
    const { payload } = await blotter.call({
      type: "raiseIntentRequest",
      payload: { intent: "ViewChart", context: INSTRUMENT, app: { appId, instanceId } },
    });
    expect(payload).toHaveProperty("intentResolution");
    await pass(1);
    expect(chart.received("heartbeatEvent")).toHaveLength(4);
  });

  test("count any message from the app as an answer", async () => {
    const { chart, onResponsiveChange } = setUp();

    await pass(3);
    await chart.call({ type: "getInfoRequest", payload: {} });
    await pass(3);
    expect(onResponsiveChange).not.toHaveBeenCalled();

    await pass(1);
    expect(onResponsiveChange).toHaveBeenCalledOnce();
  });

  test("stop when the app disconnects, also if it was unresponsive", async () => {
    const { agent, chart } = setUp();
    agent.disconnect(connectApp(agent, CHART).instanceId);
    expect(vi.getTimerCount()).toBe(1);

    await pass(4);

    agent.disconnect(chart.instanceId);

    expect(vi.getTimerCount()).toBe(0);
  });

  test("are not sent when turned off", () => {
    setUp({ heartbeatIntervalMs: null });

    expect(vi.getTimerCount()).toBe(0);
  });
});
