import { describe, expect, test } from "vite-plus/test";
import type { ContextMetadata } from "../src/index.ts";
import { connectApp, createAgent } from "./fixtures.ts";

const CHART = "https://chart.example.com/app/";
const BLOTTER = "https://blotter.example.com/";
const INSTRUMENT = { type: "fdc3.instrument", id: { ticker: "AAPL" } };
const ORDER = { type: "fdc3.order" };

/** An intent raised by a blotter and delivered to a chart, whose handler has not returned. */
async function setUp() {
  const agent = createAgent();
  const blotter = connectApp(agent, BLOTTER);
  const chart = connectApp(agent, CHART);
  await chart.call({ type: "addIntentListenerRequest", payload: { intent: "ViewChart" } });
  const raised = await blotter.call({
    type: "raiseIntentRequest",
    payload: { intent: "ViewChart", context: INSTRUMENT, metadata: { traceId: "trace-1" } },
  });
  const { meta } = chart.received("intentEvent")[0];
  const event = {
    intentEventUuid: meta.eventUuid,
    raiseIntentRequestUuid: raised.meta.requestUuid,
  };
  return {
    agent,
    blotter,
    chart,
    event,
    /** Returns a result from the chart, and gives the response to it. */
    answer: async (intentResult: unknown, metadata?: Partial<ContextMetadata>) =>
      chart.callUnchecked("intentResultRequest", {
        ...event,
        intentResult,
        ...(metadata && { metadata }),
      }),
    results: () => blotter.received("raiseIntentResultResponse"),
  };
}

describe("intentResultRequest", () => {
  test("passes a context to the app that raised the intent, with its metadata", async () => {
    const { chart, event, answer, results } = await setUp();
    const signature = { protected: "p", signature: "s" };

    expect(
      await answer(
        { context: ORDER },
        { traceId: "theirs", signature, source: { appId: "forged" } },
      ),
    ).toEqual({});

    expect(results()).toEqual([
      {
        type: "raiseIntentResultResponse",
        meta: expect.objectContaining({ requestUuid: event.raiseIntentRequestUuid }),
        payload: {
          intentResult: { context: ORDER },
          resultMetadata: {
            source: { appId: "chart", instanceId: chart.instanceId },
            timestamp: new Date(0),
            // The one the intent was raised with, not the handler's.
            traceId: "trace-1",
            signature,
          },
        },
      },
    ]);
  });

  test("passes on that a handler returned nothing, with only the agent's metadata", async () => {
    const { answer, results } = await setUp();

    await answer({}, { custom: { a: 1 } });

    expect(results()[0].payload).toEqual({
      intentResult: {},
      resultMetadata: {
        source: expect.anything(),
        timestamp: new Date(0),
        traceId: "trace-1",
      },
    });
  });

  test("passes the agent's own record of a channel", async () => {
    const { chart, answer, results } = await setUp();
    await chart.call({ type: "getOrCreateChannelRequest", payload: { channelId: "prices" } });

    await answer({ channel: { id: "prices", type: "user", displayMetadata: { name: "Fake" } } });

    expect(results()[0].payload.intentResult).toEqual({ channel: { id: "prices", type: "app" } });
  });

  test.each([
    { result: undefined },
    { result: "text" },
    { result: { context: 5 } },
    { result: { context: null } },
    { result: { channel: { id: "unknown", type: "app" } } },
    { result: { channel: { type: "app" } } },
    { result: { channel: { id: "fdc3.channel.1", type: "user" }, context: ORDER } },
  ])("reports NoResultReturned for the invalid result %j", async ({ result }) => {
    const { answer, results } = await setUp();

    expect(await answer(result)).toEqual({ error: "InvalidArguments" });
    expect(results().map(({ payload }) => payload)).toEqual([{ error: "NoResultReturned" }]);
  });

  test("accepts one result, and only from the instance that got the intent", async () => {
    const { agent, chart, event, answer, results } = await setUp();
    const other = connectApp(agent, CHART);
    const payload = { ...event, intentResult: { context: ORDER } };
    const error = { error: "InvalidArguments" };

    expect(await other.callUnchecked("intentResultRequest", payload)).toEqual(error);
    expect(results()).toEqual([]);

    expect(await answer({ context: ORDER })).toEqual({});
    expect(await answer({ context: ORDER })).toEqual(error);
    expect(results()).toHaveLength(1);
    expect(chart.received("intentResultResponse")).toHaveLength(2);
  });
});

describe("disconnecting before the handler returns", () => {
  test("the handling app: reports NoResultReturned", async () => {
    const { agent, chart, results } = await setUp();

    agent.disconnect(chart.instanceId);

    expect(results().map(({ payload }) => payload)).toEqual([{ error: "NoResultReturned" }]);
  });

  test("the app that raised the intent: accepts the result and drops it", async () => {
    const { agent, blotter, answer, results } = await setUp();

    agent.disconnect(blotter.instanceId);

    expect(await answer({ context: ORDER })).toEqual({});
    expect(results()).toEqual([]);
  });
});
