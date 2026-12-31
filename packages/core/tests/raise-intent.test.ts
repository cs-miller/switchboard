import { describe, expect, test } from "vite-plus/test";
import type { DACP, IntentChoice, IntentChoiceRequest } from "../src/index.ts";
import { connectApp, createAgent } from "./fixtures.ts";

const CHART = "https://chart.example.com/app/";
const BLOTTER = "https://blotter.example.com/";
const INSTRUMENT = { type: "fdc3.instrument", id: { ticker: "AAPL" } };
const CONTACT = { type: "fdc3.contact" };

type App = ReturnType<typeof connectApp>;

async function listen(app: App, intent: string, contextTypes?: Array<string>) {
  const { payload } = await app.call({
    type: "addIntentListenerRequest",
    payload: { intent, ...(contextTypes && { contextTypes }) },
  });
  return payload.listenerUUID!;
}

async function raise(app: App, payload: Partial<DACP.RaiseIntentRequestPayload> = {}) {
  const response = await app.call({
    type: "raiseIntentRequest",
    payload: { intent: "ViewChart", context: INSTRUMENT, ...payload },
  });
  return response.payload;
}

async function raiseForContext(
  app: App,
  payload: Partial<DACP.RaiseIntentForContextRequestPayload> = {},
) {
  const response = await app.call({
    type: "raiseIntentForContextRequest",
    payload: { context: INSTRUMENT, ...payload },
  });
  return response.payload;
}

function resolvedBy(app: App, intent = "ViewChart") {
  return { intentResolution: { intent, source: { appId: app.appId, instanceId: app.instanceId } } };
}

/** An agent with a blotter that raises intents, and a chart listening for ViewChart. */
async function setUp(options?: Parameters<typeof createAgent>[0]) {
  const agent = createAgent(options);
  const blotter = connectApp(agent, BLOTTER);
  const chart = connectApp(agent, CHART);
  const listenerUUID = await listen(chart, "ViewChart");
  return { agent, blotter, chart, listenerUUID };
}

/** Two charts listening, and a host resolver the test answers by hand. */
async function setUpChoice(
  choose: (request: IntentChoiceRequest) => Promise<IntentChoice | null>,
  options?: Parameters<typeof createAgent>[0],
) {
  const requests: Array<IntentChoiceRequest> = [];
  const first = await setUp({
    ...options,
    resolveIntent: async (request) => {
      requests.push(request);
      return choose(request);
    },
  });
  const other = connectApp(first.agent, CHART);
  await listen(other, "ViewChart");
  return { ...first, other, requests };
}

/** A choice the test makes later, as a user takes time to pick. */
function pendingChoice() {
  let choose!: (choice: IntentChoice) => void;
  const choice = new Promise<IntentChoice>((resolve) => {
    choose = resolve;
  });
  return { choice, choose };
}

describe("raiseIntent", () => {
  test("delivers to the only running instance that can handle it", async () => {
    const { blotter, chart } = await setUp();

    const response = await blotter.call({
      type: "raiseIntentRequest",
      payload: {
        intent: "ViewChart",
        context: INSTRUMENT,
        metadata: { traceId: "trace-1", custom: { a: 1 } },
      },
    });

    expect(response.payload).toEqual(resolvedBy(chart));
    expect(chart.received("intentEvent")).toEqual([
      {
        type: "intentEvent",
        meta: { eventUuid: expect.any(String), timestamp: new Date(0) },
        payload: {
          intent: "ViewChart",
          context: INSTRUMENT,
          metadata: {
            source: { appId: "blotter", instanceId: blotter.instanceId },
            timestamp: new Date(0),
            traceId: "trace-1",
            custom: { a: 1 },
          },
          raiseIntentRequestUuid: response.meta.requestUuid,
        },
      },
    ]);
  });

  test("substitutes fdc3.nothing for an omitted context", async () => {
    const { blotter, chart } = await setUp();
    await listen(chart, "Refresh");

    const payload = await blotter.callUnchecked("raiseIntentRequest", { intent: "Refresh" });

    expect(payload).toEqual(resolvedBy(chart, "Refresh"));
    expect(chart.received("intentEvent")[0].payload.context).toEqual({ type: "fdc3.nothing" });
  });

  test("delivers to the targeted instance, or the targeted app's only instance", async () => {
    const { agent, blotter, chart } = await setUp();
    await listen(blotter, "ViewChart");
    const other = connectApp(agent, CHART);

    // `other` is not listening, so the app has one instance that can take the intent.
    expect(await raise(blotter, { app: { appId: "chart" } })).toEqual(resolvedBy(chart));

    await listen(other, "ViewChart");
    const { appId, instanceId } = other;
    expect(await raise(blotter, { app: { appId, instanceId } })).toEqual(resolvedBy(other));
    expect(chart.received("intentEvent")).toHaveLength(1);
    expect(other.received("intentEvent")).toHaveLength(1);
  });

  test("returns the running options when several could handle it", async () => {
    const { agent, blotter, chart } = await setUp();
    const other = connectApp(agent, CHART);
    await listen(other, "ViewChart");

    const { appIntent } = await raise(blotter);

    expect(appIntent?.intent).toEqual({ name: "ViewChart" });
    expect(appIntent?.apps.map(({ instanceId }) => instanceId)).toEqual([
      chart.instanceId,
      other.instanceId,
    ]);
    expect(chart.received("intentEvent")).toEqual([]);
  });

  describe("fails", () => {
    test("with NoAppsFound when nothing handles the intent or context", async () => {
      const { blotter } = await setUp();
      const error = { error: "NoAppsFound" };

      expect(await raise(blotter, { intent: "Unknown" })).toEqual(error);
      expect(await raise(blotter, { context: CONTACT })).toEqual(error);
      expect(await raise(blotter, { context: CONTACT, app: { appId: "chart" } })).toEqual(error);
    });

    test("when the target is unknown or gone", async () => {
      const { agent, blotter, chart } = await setUp();
      const { instanceId } = chart;

      expect(await raise(blotter, { app: { appId: "nope" } })).toEqual({
        error: "TargetAppUnavailable",
      });
      expect(await raise(blotter, { app: { appId: "blotter", instanceId } })).toEqual({
        error: "TargetInstanceUnavailable",
      });
      agent.disconnect(instanceId);
      expect(await raise(blotter, { app: { appId: "chart", instanceId } })).toEqual({
        error: "TargetInstanceUnavailable",
      });
    });

    test("when the targeted app or instance has no listener", async () => {
      const { blotter, chart, listenerUUID } = await setUp();
      const { appId, instanceId } = chart;
      await chart.call({ type: "intentListenerUnsubscribeRequest", payload: { listenerUUID } });

      expect(await raise(blotter, { app: { appId, instanceId } })).toEqual({
        error: "IntentDeliveryFailed",
      });
      expect(await raise(blotter, { app: { appId }, newInstance: false })).toEqual({
        error: "TargetInstanceUnavailable",
      });
    });

    test("with ResolverUnavailable when it would have to launch an app", async () => {
      const { blotter, chart } = await setUp();
      const error = { error: "ResolverUnavailable" };

      // Declared, but nothing is listening.
      expect(await raise(blotter, { intent: "StreamPrice" })).toEqual(error);
      expect(await raise(blotter, { intent: "StreamPrice", app: { appId: "chart" } })).toEqual(
        error,
      );
      expect(await raise(blotter, { newInstance: true })).toEqual(error);
      expect(await raise(blotter, { app: { appId: "chart" }, newInstance: true })).toEqual(error);
      expect(chart.received("intentEvent")).toEqual([]);
      expect(await raise(blotter, { app: { appId: "chart" }, newInstance: false })).toEqual(
        resolvedBy(chart),
      );
    });

    test.each([
      [{ context: { id: {} } }, "MalformedContext"],
      [{ intent: "" }, "InvalidArguments"],
      [{ app: "chart" }, "InvalidArguments"],
      [{ app: { appId: "chart", instanceId: 1 } }, "InvalidArguments"],
      [{ newInstance: "yes" }, "InvalidArguments"],
    ])("for the payload %j", async (payload, error) => {
      const { blotter } = await setUp();

      expect(
        await blotter.callUnchecked("raiseIntentRequest", {
          intent: "ViewChart",
          context: INSTRUMENT,
          ...payload,
        }),
      ).toEqual({ error });
    });
  });
});

describe("raiseIntentForContext", () => {
  test("delivers the only intent that is running", async () => {
    const { blotter, chart } = await setUp();

    expect(await raiseForContext(blotter)).toEqual(resolvedBy(chart));
    expect(chart.received("intentEvent")[0].payload.intent).toBe("ViewChart");
  });

  test("returns every running intent and instance, or only the target's", async () => {
    const { blotter, chart } = await setUp();
    await listen(chart, "StreamPrice");
    await listen(blotter, "CreateOrder");

    const all = await raiseForContext(blotter);
    const targeted = await raiseForContext(blotter, { app: { appId: "chart" } });

    expect(all.appIntents?.map(({ intent }) => intent.name)).toEqual([
      "ViewChart",
      "StreamPrice",
      "CreateOrder",
    ]);
    expect(targeted.appIntents?.map(({ intent }) => intent.name)).toEqual([
      "ViewChart",
      "StreamPrice",
    ]);
  });

  test("fails without a match or a valid context", async () => {
    const { blotter } = await setUp();

    expect(await raiseForContext(blotter, { context: CONTACT })).toEqual({ error: "NoAppsFound" });
    expect(await blotter.callUnchecked("raiseIntentForContextRequest", {})).toEqual({
      error: "MalformedContext",
    });
  });
});

describe("a host's resolveIntent", () => {
  test("picks between several instances, and is not asked when there is only one", async () => {
    let instanceId = "";
    const { agent, blotter, chart, other, requests } = await setUpChoice(async () => ({
      intent: "ViewChart",
      instanceId,
    }));
    ({ instanceId } = other);

    expect(await raise(blotter)).toEqual(resolvedBy(other));
    expect(chart.received("intentEvent")).toEqual([]);
    expect(requests).toMatchObject([
      {
        source: { appId: "blotter", instanceId: blotter.instanceId },
        context: INSTRUMENT,
        appIntents: [{ intent: { name: "ViewChart" } }],
      },
    ]);

    agent.disconnect(other.instanceId);
    expect(await raise(blotter)).toEqual(resolvedBy(chart));
    expect(requests).toHaveLength(1);
  });

  test.each([
    { name: "cancels", choose: async () => null, error: "UserCancelledResolution" },
    {
      name: "picks something not offered",
      choose: async () => ({ intent: "ViewChart", instanceId: "nope" }),
      error: "ResolverUnavailable",
    },
    {
      name: "throws",
      choose: async () => {
        throw new Error("The resolver failed to open");
      },
      error: "ResolverUnavailable",
    },
  ])("fails with $error when it $name", async ({ choose, error }) => {
    const { blotter, chart, other } = await setUpChoice(choose);

    expect(await raise(blotter)).toEqual({ error });
    expect([...chart.received("intentEvent"), ...other.received("intentEvent")]).toEqual([]);
  });

  test("delivers with the time the intent was raised, not when the choice was made", async () => {
    let time = 1;
    const { choice, choose } = pendingChoice();
    const { blotter, other } = await setUpChoice(async () => choice, { now: () => new Date(time) });

    const raised = raise(blotter);
    time = 2;
    choose({ intent: "ViewChart", instanceId: other.instanceId });
    await raised;

    const [event] = other.received("intentEvent");
    expect(event.payload.metadata.timestamp).toEqual(new Date(1));
    expect(event.meta.timestamp).toEqual(new Date(2));
  });

  test("fails when the chosen instance disconnects during the choice", async () => {
    const { choice, choose } = pendingChoice();
    const { agent, blotter, other } = await setUpChoice(async () => choice);

    const raised = raise(blotter);
    agent.disconnect(other.instanceId);
    choose({ intent: "ViewChart", instanceId: other.instanceId });

    expect(await raised).toEqual({ error: "TargetInstanceUnavailable" });
  });

  test("delivers nothing when the raising app disconnects during the choice", async () => {
    const { choice, choose } = pendingChoice();
    const { agent, blotter, other } = await setUpChoice(async () => choice);

    const raised = raise(blotter);
    agent.disconnect(blotter.instanceId);
    choose({ intent: "ViewChart", instanceId: other.instanceId });

    await expect(raised).rejects.toThrow("No response");
    expect(other.received("intentEvent")).toEqual([]);
  });
});
