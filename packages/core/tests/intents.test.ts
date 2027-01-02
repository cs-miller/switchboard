import { describe, expect, test } from "vite-plus/test";
import type { AppIntent, DACP, DirectoryApp } from "../src/index.ts";
import { connectApp, createAgent } from "./fixtures.ts";

const CHART = "https://chart.example.com/app/";
const BLOTTER = "https://blotter.example.com/";
const INSTRUMENT = { type: "fdc3.instrument", id: { ticker: "AAPL" } };
const INSTRUMENT_LIST = { type: "fdc3.instrumentList", instruments: [] };
const CONTACT = { type: "fdc3.contact" };

/** The apps found, as `appId` or `appId/instanceId`. */
function found(appIntent: AppIntent | undefined): Array<string> | undefined {
  return appIntent?.apps.map(({ appId, instanceId }) =>
    instanceId === undefined ? appId : `${appId}/${instanceId}`,
  );
}

type App = ReturnType<typeof connectApp>;

/** An app that declares ViewChart, and perhaps a display name for it. */
function declaring(appId: string, displayName?: string): DirectoryApp {
  return {
    appId,
    title: appId,
    type: "web",
    details: { url: `https://${appId}.example.com/` },
    interop: {
      intents: {
        listensFor: {
          ViewChart: { contexts: [], ...(displayName !== undefined && { displayName }) },
        },
      },
    },
  };
}

async function find(app: App, payload: DACP.FindIntentRequestPayload) {
  const { appIntent, error } = (
    await app.call({
      type: "findIntentRequest",
      payload,
    })
  ).payload;
  return error ?? found(appIntent);
}

async function findAll(app: App, context: { type: string }, resultType?: string) {
  const { appIntents, error } = (
    await app.call({
      type: "findIntentsByContextRequest",
      payload: { context, ...(resultType !== undefined && { resultType }) },
    })
  ).payload;
  return (
    error ??
    Object.fromEntries(
      appIntents!.map((appIntent) => [appIntent.intent.name, found(appIntent)] as const),
    )
  );
}

async function listen(app: App, intent: string, contextTypes?: Array<string>) {
  return (
    await app.call({
      type: "addIntentListenerRequest",
      payload: { intent, ...(contextTypes && { contextTypes }) },
    })
  ).payload;
}

describe("findIntent", () => {
  test("returns the apps that declare the intent, with their metadata", async () => {
    const app = connectApp(createAgent(), CHART);

    const { payload } = await app.call({
      type: "findIntentRequest",
      payload: { intent: "StreamPrice" },
    });

    expect(payload).toEqual({
      appIntent: {
        intent: { name: "StreamPrice" },
        apps: [
          {
            appId: "chart",
            title: "Chart",
            version: "1.2.0",
            description: "Charts instruments",
            icons: [{ src: "https://chart.example.com/icon.png" }],
            resultType: "channel<fdc3.valuation>",
          },
          { appId: "blotter", title: "Blotter", resultType: "channel" },
        ],
      },
    });
  });

  test("returns the display name of the intent, from the first app that gives it one", async () => {
    const agent = createAgent({
      apps: [declaring("a"), declaring("b", "View Chart"), declaring("c", "Show Chart")],
    });
    const response = await connectApp(agent, "https://a.example.com/").call({
      type: "findIntentRequest",
      payload: { intent: "ViewChart" },
    });
    expect(response.payload.appIntent?.intent).toEqual({
      name: "ViewChart",
      displayName: "View Chart",
    });
  });

  test("filters by context type", async () => {
    const app = connectApp(createAgent(), CHART);

    expect(await find(app, { intent: "ViewChart", context: INSTRUMENT })).toEqual([
      "chart",
      "blotter",
    ]);
    expect(await find(app, { intent: "ViewChart", context: INSTRUMENT_LIST })).toEqual(["chart"]);
    expect(await find(app, { intent: "ViewChart", context: CONTACT })).toBe("NoAppsFound");
  });

  test.each([
    ["channel", ["chart", "blotter"]],
    ["channel<fdc3.valuation>", ["chart"]],
    ["channel<fdc3.order>", "NoAppsFound"],
    ["fdc3.valuation", "NoAppsFound"],
  ])("filters by result type %s", async (resultType, expected) => {
    const app = connectApp(createAgent(), CHART);

    expect(await find(app, { intent: "StreamPrice", resultType })).toEqual(expected);
  });

  test.each(["Unknown", "constructor"])("finds no apps for the intent %s", async (intent) => {
    expect(await find(connectApp(createAgent(), CHART), { intent })).toBe("NoAppsFound");
  });

  test.each([
    [{ intent: "ViewChart", context: { id: {} } }, "MalformedContext"],
    [{ intent: "ViewChart", context: null }, "MalformedContext"],
    [{ intent: "" }, "InvalidArguments"],
    [{}, "InvalidArguments"],
    [{ intent: "ViewChart", resultType: 1 }, "InvalidArguments"],
  ])("rejects the payload %j", async (payload, error) => {
    const app = connectApp(createAgent(), CHART);

    expect(await app.callUnchecked("findIntentRequest", payload)).toEqual({ error });
  });
});

describe("running instances", () => {
  test("are found only while they have a listener for the intent", async () => {
    const agent = createAgent();
    const app = connectApp(agent, BLOTTER);
    const chart = connectApp(agent, CHART);
    const query = { intent: "ViewChart", context: INSTRUMENT_LIST };
    expect(await find(app, query)).toEqual(["chart"]);

    const { listenerUUID } = await listen(chart, "ViewChart");
    expect(await find(app, query)).toEqual(["chart", `chart/${chart.instanceId}`]);

    await chart.call({
      type: "intentListenerUnsubscribeRequest",
      payload: { listenerUUID: listenerUUID! },
    });
    expect(await find(app, query)).toEqual(["chart"]);
  });

  test("are forgotten when they disconnect, listeners included", async () => {
    const agent = createAgent();
    const app = connectApp(agent, BLOTTER);
    const chart = connectApp(agent, CHART);
    await listen(chart, "Undeclared");

    agent.disconnect(chart.instanceId);

    expect(await find(app, { intent: "Undeclared" })).toBe("NoAppsFound");
    // The same instance reconnecting starts without its old listeners.
    const { instanceId, instanceUuid } = chart;
    const again = connectApp(agent, CHART, { instanceId, instanceUuid });
    expect(again.instanceId).toBe(instanceId);
    expect(await find(app, { intent: "Undeclared" })).toBe("NoAppsFound");
  });

  test("carry the result type their app declares", async () => {
    const chart = connectApp(createAgent(), CHART);
    await listen(chart, "StreamPrice");

    const { payload } = await chart.call({
      type: "findIntentRequest",
      payload: { intent: "StreamPrice", resultType: "channel<fdc3.valuation>" },
    });

    expect(payload.appIntent?.apps[1]).toMatchObject({
      instanceId: chart.instanceId,
      resultType: "channel<fdc3.valuation>",
    });
  });

  test("are left out when their listener's filter excludes the context", async () => {
    const chart = connectApp(createAgent(), CHART);
    await listen(chart, "ViewChart", ["fdc3.instrument"]);

    expect(await find(chart, { intent: "ViewChart", context: INSTRUMENT_LIST })).toEqual(["chart"]);
    expect(await find(chart, { intent: "ViewChart" })).toEqual([
      "chart",
      `chart/${chart.instanceId}`,
      "blotter",
    ]);
  });

  test("are listed once when several of their listeners match", async () => {
    const chart = connectApp(createAgent(), CHART);
    await listen(chart, "ViewChart", ["fdc3.instrument"]);
    await listen(chart, "ViewChart", ["fdc3.instrumentList"]);

    expect(await find(chart, { intent: "ViewChart" })).toEqual([
      "chart",
      `chart/${chart.instanceId}`,
      "blotter",
    ]);
  });

  test("with an unfiltered listener support only the context types their app declares", async () => {
    const blotter = connectApp(createAgent(), BLOTTER);
    await listen(blotter, "ViewChart");

    expect(await find(blotter, { intent: "ViewChart", context: INSTRUMENT_LIST })).toEqual([
      "chart",
    ]);
  });

  test("can handle an intent or context type their app does not declare", async () => {
    const blotter = connectApp(createAgent(), BLOTTER);
    const instance = `blotter/${blotter.instanceId}`;
    await listen(blotter, "Undeclared");
    await listen(blotter, "ViewChart", ["fdc3.contact"]);

    expect(await find(blotter, { intent: "Undeclared", context: CONTACT })).toEqual([instance]);
    expect(await find(blotter, { intent: "ViewChart", context: CONTACT })).toEqual([instance]);
    // Nothing says what the undeclared intent returns.
    expect(await find(blotter, { intent: "Undeclared", resultType: "channel" })).toBe(
      "NoAppsFound",
    );
  });
});

describe("findIntentsByContext", () => {
  test("returns each intent that takes the context, with its apps", async () => {
    const agent = createAgent();
    const app = connectApp(agent, CHART);
    const blotter = connectApp(agent, BLOTTER);
    await listen(blotter, "Undeclared", ["fdc3.instrumentList"]);

    expect(await findAll(app, INSTRUMENT)).toEqual({
      ViewChart: ["chart", "blotter"],
      StreamPrice: ["chart", "blotter"],
      CreateOrder: ["blotter"],
    });
    expect(await findAll(app, INSTRUMENT_LIST)).toEqual({
      ViewChart: ["chart"],
      Undeclared: [`blotter/${blotter.instanceId}`],
    });
    expect(await findAll(app, CONTACT)).toBe("NoAppsFound");
  });

  test("filters by result type", async () => {
    const app = connectApp(createAgent(), CHART);

    expect(await findAll(app, INSTRUMENT, "fdc3.order")).toEqual({ CreateOrder: ["blotter"] });
    expect(await findAll(app, INSTRUMENT, "fdc3.nothing")).toBe("NoAppsFound");
  });

  test.each([
    [{}, "MalformedContext"],
    [{ context: { type: 1 } }, "MalformedContext"],
    [{ context: INSTRUMENT, resultType: "" }, "InvalidArguments"],
  ])("rejects the payload %j", async (payload, error) => {
    const app = connectApp(createAgent(), CHART);

    expect(await app.callUnchecked("findIntentsByContextRequest", payload)).toEqual({ error });
  });
});

describe("addIntentListener", () => {
  test.each([
    { name: "both unfiltered", first: undefined, second: undefined, conflict: true },
    { name: "first unfiltered", first: undefined, second: ["a"], conflict: true },
    { name: "second unfiltered", first: ["a"], second: undefined, conflict: true },
    { name: "overlapping types", first: ["a", "b"], second: ["b", "c"], conflict: true },
    { name: "separate types", first: ["a"], second: ["b"], conflict: false },
  ])("conflicts for the same intent, $name: $conflict", async ({ first, second, conflict }) => {
    const chart = connectApp(createAgent(), CHART);
    await listen(chart, "ViewChart", first);

    expect(await listen(chart, "ViewChart", second)).toEqual(
      conflict ? { error: "IntentListenerConflict" } : { listenerUUID: expect.any(String) },
    );
  });

  test("does not conflict with another intent or instance, or a removed listener", async () => {
    const agent = createAgent();
    const chart = connectApp(agent, CHART);
    const other = connectApp(agent, CHART);
    const { listenerUUID } = await listen(chart, "ViewChart");
    const added = { listenerUUID: expect.any(String) };

    expect(await listen(chart, "StreamPrice")).toEqual(added);
    expect(await listen(other, "ViewChart")).toEqual(added);

    const unsubscribe = {
      type: "intentListenerUnsubscribeRequest",
      payload: { listenerUUID: listenerUUID! },
    } as const;
    // Only the owner can remove it.
    await other.call(unsubscribe);
    expect(await listen(chart, "ViewChart")).toEqual({ error: "IntentListenerConflict" });
    await chart.call(unsubscribe);
    expect(await listen(chart, "ViewChart")).toEqual(added);
  });

  test.each([
    {},
    { intent: "" },
    { intent: "ViewChart", contextTypes: [] },
    { intent: "ViewChart", contextTypes: [1] },
    { intent: "ViewChart", contextTypes: "fdc3.instrument" },
    { intent: "ViewChart", contextTypes: null },
  ])("rejects the payload %j", async (payload) => {
    const app = connectApp(createAgent(), CHART);

    expect(await app.callUnchecked("addIntentListenerRequest", payload)).toEqual({
      error: "InvalidArguments",
    });
  });
});
