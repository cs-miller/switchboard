import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { DACP, DesktopAgentOptions, IntentChoice, IntentChoiceRequest } from "../src/index.ts";
import { connectApp, createAgent } from "./fixtures.ts";

const CHART = "https://chart.example.com/app/";
const BLOTTER = "https://blotter.example.com/";
const INSTRUMENT = { type: "fdc3.instrument", id: { ticker: "AAPL" } };
const TARGET = { app: { appId: "chart" } };

type App = ReturnType<typeof connectApp>;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/** A blotter that raises intents, and a host that records what it is asked to launch. */
function setUp(options?: Partial<DesktopAgentOptions>) {
  const launches: Array<{ appId: string; launchId: string }> = [];
  const agent = createAgent({
    launchApp: ({ appId }, launchId) => {
      launches.push({ appId, launchId });
    },
    ...options,
  });
  const blotter = connectApp(agent, BLOTTER);
  /** Lets the agent launch a chart, and connects it, as its window does once it has loaded. */
  const connectLaunched = async () => {
    await vi.advanceTimersByTimeAsync(0);
    return connectApp(agent, CHART, undefined, launches.at(-1)!.launchId);
  };
  return { agent, blotter, launches, connectLaunched };
}

/** As {@link setUp}, with a chart already running and listening. */
async function setUpRunning(options?: Partial<DesktopAgentOptions>) {
  const host = setUp(options);
  const chart = connectApp(host.agent, CHART);
  await listen(chart);
  return { ...host, chart };
}

async function listen(app: App, intent = "ViewChart", contextTypes?: Array<string>) {
  await app.call({
    type: "addIntentListenerRequest",
    payload: { intent, ...(contextTypes && { contextTypes }) },
  });
}

async function raise(app: App, payload: Partial<DACP.RaiseIntentRequestPayload> = {}) {
  const response = await app.call({
    type: "raiseIntentRequest",
    payload: { intent: "ViewChart", context: INSTRUMENT, ...payload },
  });
  return response.payload;
}

function resolvedBy({ appId, instanceId }: App) {
  return { intentResolution: { intent: "ViewChart", source: { appId, instanceId } } };
}

/** The options in a response, as pairs of an appId and an instanceId. */
function optionsIn({ appIntent }: DACP.RaiseIntentResponsePayload) {
  return appIntent?.apps.map(({ appId, instanceId }) => [appId, instanceId]);
}

describe("raising an intent for an app that is not running", () => {
  test("launches it, and delivers once it listens for the intent and context", async () => {
    let time = 1;
    const { blotter, launches, connectLaunched } = setUp({ now: () => new Date(time) });

    const response = raise(blotter, TARGET);
    time = 2;
    const chart = await connectLaunched();
    await listen(chart, "StreamPrice");
    await listen(chart, "ViewChart", ["fdc3.instrumentList"]);
    expect(blotter.received("raiseIntentResponse")).toEqual([]);
    await listen(chart, "ViewChart", ["fdc3.instrument"]);

    expect(await response).toEqual(resolvedBy(chart));
    expect(launches).toMatchObject([{ appId: "chart" }]);
    const events = chart.received("intentEvent");
    expect(events).toMatchObject([{ payload: { intent: "ViewChart", context: INSTRUMENT } }]);
    // When the intent was raised.
    expect(events[0].payload.metadata.timestamp).toEqual(new Date(1));
    expect(vi.getTimerCount()).toBe(0);
  });

  test("returns the result of the launched app's handler", async () => {
    const { blotter, connectLaunched } = setUp();
    const response = raise(blotter, TARGET);
    const chart = await connectLaunched();
    await listen(chart);
    await response;

    const { meta, payload } = chart.received("intentEvent")[0];
    await chart.call({
      type: "intentResultRequest",
      payload: {
        intentEventUuid: meta.eventUuid,
        raiseIntentRequestUuid: payload.raiseIntentRequestUuid,
        intentResult: { context: INSTRUMENT },
      },
    });

    expect(blotter.received("raiseIntentResultResponse")).toHaveLength(1);
  });

  test("fails with IntentDeliveryFailed when it does not connect or listen in time", async () => {
    const { blotter, connectLaunched } = setUp();

    const neverConnects = raise(blotter, TARGET);
    await vi.advanceTimersByTimeAsync(15_000);
    const neverListens = raise(blotter, TARGET);
    await connectLaunched();
    await vi.advanceTimersByTimeAsync(15_000);

    expect(await neverConnects).toEqual({ error: "IntentDeliveryFailed" });
    expect(await neverListens).toEqual({ error: "IntentDeliveryFailed" });
  });

  test("fails with TargetAppUnavailable when the host cannot start it", async () => {
    const { blotter } = setUp({
      launchApp: async () => {
        throw new Error("Blocked");
      },
    });

    expect(await raise(blotter, TARGET)).toEqual({ error: "TargetAppUnavailable" });
  });

  test("still delivers when the app that raised the intent has gone", async () => {
    const { agent, blotter, connectLaunched } = setUp();

    const response = raise(blotter, TARGET);
    const chart = await connectLaunched();
    agent.disconnect(blotter.instanceId);
    await listen(chart);

    await expect(response).rejects.toThrow("No response");
    expect(chart.received("intentEvent")).toHaveLength(1);
  });
});

describe("newInstance", () => {
  test("true launches even when an instance is running, or named", async () => {
    const { blotter, chart, connectLaunched } = await setUpRunning();
    const { appId, instanceId } = chart;

    for (const app of [{ appId }, { appId, instanceId }]) {
      const response = raise(blotter, { app, newInstance: true });
      const launched = await connectLaunched();
      await listen(launched);
      expect(await response).toEqual(resolvedBy(launched));
    }
    expect(chart.received("intentEvent")).toEqual([]);
  });

  test("true fails when only a running instance is known to handle the intent", async () => {
    const { blotter, chart, launches } = await setUpRunning();
    await listen(chart, "Undeclared");

    expect(await raise(blotter, { intent: "Undeclared", ...TARGET, newInstance: true })).toEqual({
      error: "TargetAppUnavailable",
    });
    expect(launches).toEqual([]);
  });

  test("false never launches", async () => {
    const { blotter, chart, launches } = await setUpRunning();

    expect(await raise(blotter, { newInstance: false })).toEqual(resolvedBy(chart));
    expect(await raise(blotter, { intent: "StreamPrice", newInstance: false })).toEqual({
      error: "TargetInstanceUnavailable",
    });
    expect(launches).toEqual([]);
  });

  test("left out offers a new instance next to the running ones", async () => {
    const { blotter, chart, launches } = await setUpRunning();

    expect(optionsIn(await raise(blotter))).toEqual([
      ["chart", undefined],
      ["chart", chart.instanceId],
      ["blotter", undefined],
    ]);
    expect(launches).toEqual([]);
  });

  test("left out offers a new instance even if only one app is targeted", async () => {
    const { blotter, chart } = await setUpRunning();

    expect(optionsIn(await raise(blotter, TARGET))).toEqual([
      ["chart", undefined],
      ["chart", chart.instanceId],
    ]);
  });
});

describe("raising again for the option picked in the client's resolver", () => {
  test.each([
    { name: "any app", payload: {} },
    { name: "one app", payload: TARGET },
  ])("launches a new instance, after an intent for $name", async ({ payload }) => {
    const { blotter, chart, connectLaunched } = await setUpRunning();
    await raise(blotter, payload);

    const response = raise(blotter, TARGET);
    const launched = await connectLaunched();
    await listen(launched);

    expect(await response).toEqual(resolvedBy(launched));
    expect(chart.received("intentEvent")).toEqual([]);
    // The offer is used up, so the same request asks again.
    expect(optionsIn(await raise(blotter, TARGET))).toHaveLength(3);
  });

  test("uses up the offer when a running instance was picked", async () => {
    const { blotter, chart } = await setUpRunning();
    const { appId, instanceId } = chart;
    await raise(blotter);

    expect(await raise(blotter, { app: { appId, instanceId } })).toEqual(resolvedBy(chart));
    expect(optionsIn(await raise(blotter, TARGET))).toHaveLength(2);
  });

  test("asks again for another context, or another app that raises the intent", async () => {
    const { agent, blotter } = await setUpRunning();
    const other = connectApp(agent, BLOTTER);
    await raise(blotter);

    const context = { type: "fdc3.instrument", id: { ticker: "MSFT" } };
    expect(optionsIn(await raise(blotter, { ...TARGET, context }))).toHaveLength(2);
    expect(optionsIn(await raise(other, TARGET))).toHaveLength(2);
  });

  test("works after raiseIntentForContext, which itself always asks", async () => {
    const { blotter, connectLaunched } = await setUpRunning();
    const request = {
      type: "raiseIntentForContextRequest",
      payload: { context: INSTRUMENT, ...TARGET },
    } as const;
    await blotter.call(request);
    const { payload } = await blotter.call(request);
    expect(payload.appIntents?.map(({ intent }) => intent.name)).toEqual([
      "ViewChart",
      "StreamPrice",
    ]);

    const response = raise(blotter, TARGET);
    const launched = await connectLaunched();
    await listen(launched);
    expect(await response).toEqual(resolvedBy(launched));
  });
});

test("a host's resolveIntent can pick a new instance", async () => {
  const requests: Array<IntentChoiceRequest> = [];
  const choice: IntentChoice = { intent: "ViewChart", appId: "chart" };
  const { blotter, connectLaunched } = await setUpRunning({
    resolveIntent: async (request) => {
      requests.push(request);
      return choice;
    },
  });

  const response = raise(blotter, TARGET);
  const launched = await connectLaunched();
  await listen(launched);

  expect(await response).toEqual(resolvedBy(launched));
  expect(requests).toHaveLength(1);
});
