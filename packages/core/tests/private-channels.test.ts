import { describe, expect, test } from "vite-plus/test";
import type { AgentMessage } from "../src/index.ts";
import { connectApp, createAgent } from "./fixtures.ts";

const CHART = "https://chart.example.com/app/";
const BLOTTER = "https://blotter.example.com/";
const INSTRUMENT = { type: "fdc3.instrument", id: { ticker: "MSFT" } };
const VALUATION = { type: "fdc3.valuation" };

type App = ReturnType<typeof connectApp>;

async function createPrivateChannel(app: App): Promise<string> {
  const response = await app.call({ type: "createPrivateChannelRequest", payload: {} });
  return response.payload.privateChannel!.id;
}

async function listen(app: App, channelId: string, ...contextTypes: Array<string>) {
  const response = await app.call({
    type: "addContextListenerRequest",
    payload: { channelId, ...(contextTypes.length > 0 ? { contextTypes } : { contextType: null }) },
  });
  return response.payload.listenerUUID!;
}

async function listenForEvents(
  app: App,
  privateChannelId: string,
  listenerType: "addContextListener" | "unsubscribe" | "disconnect" | null = null,
) {
  const response = await app.call({
    type: "privateChannelAddEventListenerRequest",
    payload: { privateChannelId, listenerType },
  });
  return response.payload.listenerUUID!;
}

async function broadcast(app: App, channelId: string) {
  const { payload } = await app.call({
    type: "broadcastRequest",
    payload: { channelId, context: VALUATION },
  });
  return payload;
}

async function disconnect(app: App, channelId: string) {
  const { payload } = await app.call({
    type: "privateChannelDisconnectRequest",
    payload: { channelId },
  });
  return payload;
}

/** The Private Channel events an app has received, in order. */
function events(app: App) {
  return app.inbox
    .filter(({ type }: AgentMessage) => type.startsWith("privateChannelOn"))
    .map(({ type, payload }) => ({ type, payload }));
}

/**
 * A chart that returns a Private Channel to the blotter that raised an intent, so both may
 * use it, and another chart that may not.
 */
async function setup() {
  const agent = createAgent();
  const chart = connectApp(agent, CHART);
  const blotter = connectApp(agent, BLOTTER);
  const channelId = await createPrivateChannel(chart);

  /** Raises an intent at `from` that `to` answers with the channel. */
  async function handOver(from: App, to: App, id = channelId) {
    const listener = await to.call({
      type: "addIntentListenerRequest",
      payload: { intent: "StreamPrice" },
    });
    await from.call({
      type: "raiseIntentRequest",
      payload: {
        intent: "StreamPrice",
        context: INSTRUMENT,
        app: { appId: to.appId, instanceId: to.instanceId },
      },
    });
    const event = to.received("intentEvent").at(-1)!;
    const response = await to.call({
      type: "intentResultRequest",
      payload: {
        intentEventUuid: event.meta.eventUuid,
        raiseIntentRequestUuid: event.payload.raiseIntentRequestUuid,
        intentResult: { channel: { id, type: "private" } },
      },
    });
    await to.call({
      type: "intentListenerUnsubscribeRequest",
      payload: { listenerUUID: listener.payload.listenerUUID! },
    });
    return response.payload;
  }

  await handOver(blotter, chart);
  const outsider = connectApp(agent, CHART);
  return { agent, chart, blotter, outsider, channelId, handOver };
}

describe("access to a Private Channel", () => {
  test("each has its own id and the type private", async () => {
    const chart = connectApp(createAgent(), CHART);
    const first = await chart.call({ type: "createPrivateChannelRequest", payload: {} });
    const second = await createPrivateChannel(chart);

    expect(first.payload).toEqual({ privateChannel: { id: expect.any(String), type: "private" } });
    expect(second).not.toBe(first.payload.privateChannel!.id);
  });

  test("the creator and the app it was returned to can both use it", async () => {
    const { chart, blotter, channelId } = await setup();
    expect(blotter.received("raiseIntentResultResponse")[0]?.payload.intentResult).toEqual({
      channel: { id: channelId, type: "private" },
    });
    await listen(chart, channelId);
    await listen(blotter, channelId);

    expect(await broadcast(chart, channelId)).toEqual({});
    expect(await broadcast(blotter, channelId)).toEqual({});

    expect(blotter.received("broadcastEvent")).toHaveLength(1);
    expect(chart.received("broadcastEvent")).toHaveLength(1);
  });

  test.each([
    ["broadcastRequest", { context: VALUATION }],
    ["getCurrentContextRequest", { contextType: null }],
    ["clearContextRequest", { contextType: null }],
    ["addContextListenerRequest", { contextType: null }],
    ["addEventListenerRequest", { type: "CONTEXT_CLEARED" }],
    ["getOrCreateChannelRequest", {}],
    ["privateChannelDisconnectRequest", {}],
  ] as const)("another app's %s fails with AccessDenied", async (type, payload) => {
    const { outsider, channelId } = await setup();
    expect(await outsider.callUnchecked(type, { channelId, ...payload })).toEqual({
      error: "AccessDenied",
    });
  });

  test("another app cannot listen for its events", async () => {
    const { outsider, channelId } = await setup();
    const payload = { privateChannelId: channelId, listenerType: null };
    expect(await outsider.callUnchecked("privateChannelAddEventListenerRequest", payload)).toEqual({
      error: "AccessDenied",
    });
  });

  test("not even its creator can get it as an App Channel or join it", async () => {
    const { chart, channelId } = await setup();
    expect(await chart.callUnchecked("getOrCreateChannelRequest", { channelId })).toEqual({
      error: "AccessDenied",
    });
    expect(await chart.callUnchecked("joinUserChannelRequest", { channelId })).toEqual({
      error: "NoChannelFound",
    });
  });

  test("an app cannot hand over a channel it may not use itself", async () => {
    const { blotter, outsider, chart, handOver } = await setup();
    const secret = await createPrivateChannel(chart);

    expect(await handOver(blotter, outsider, secret)).toEqual({ error: "InvalidArguments" });
    expect(await broadcast(blotter, secret)).toEqual({ error: "AccessDenied" });
  });

  test("an app it was handed to can hand it on", async () => {
    const { blotter, outsider, channelId, handOver } = await setup();
    expect(await handOver(outsider, blotter)).toEqual({});
    expect(await broadcast(outsider, channelId)).toEqual({});
  });

  test("clearing it notifies a participant listening for CONTEXT_CLEARED", async () => {
    const { chart, blotter, channelId } = await setup();
    await blotter.call({
      type: "addEventListenerRequest",
      payload: { channelId, type: "CONTEXT_CLEARED" },
    });
    await chart.call({ type: "clearContextRequest", payload: { channelId, contextType: null } });
    expect(blotter.received("contextClearedEvent").map(({ payload }) => payload)).toEqual([
      { channelId, contextType: null },
    ]);
  });
});

describe("Private Channel events", () => {
  test("report the context listeners other apps add and remove, not one's own", async () => {
    const { chart, blotter, channelId } = await setup();
    await listenForEvents(chart, channelId);
    await listenForEvents(blotter, channelId, "disconnect");

    await listen(chart, channelId);
    const listenerUUID = await listen(blotter, channelId, "fdc3.valuation");
    await listen(blotter, channelId, "fdc3.valuation", "fdc3.instrument");
    await blotter.call({ type: "contextListenerUnsubscribeRequest", payload: { listenerUUID } });
    await blotter.call({ type: "contextListenerUnsubscribeRequest", payload: { listenerUUID } });

    expect(events(chart)).toEqual([
      {
        type: "privateChannelOnAddContextListenerEvent",
        payload: { privateChannelId: channelId, contextType: "fdc3.valuation" },
      },
      {
        type: "privateChannelOnAddContextListenerEvent",
        payload: {
          privateChannelId: channelId,
          contextTypes: ["fdc3.valuation", "fdc3.instrument"],
        },
      },
      {
        type: "privateChannelOnUnsubscribeEvent",
        payload: { privateChannelId: channelId, contextType: "fdc3.valuation" },
      },
    ]);
    expect(events(blotter)).toEqual([]);
  });

  test.each([
    ["addContextListener", 1],
    [null, 1],
    ["unsubscribe", 0],
  ] as const)("a late %s handler gets %i events for earlier listeners", async (type, count) => {
    const { chart, blotter, channelId } = await setup();
    await listen(chart, channelId);
    await listen(blotter, channelId);
    const removed = await listen(blotter, channelId, "fdc3.valuation");
    await blotter.call({
      type: "contextListenerUnsubscribeRequest",
      payload: { listenerUUID: removed },
    });

    await listenForEvents(chart, channelId, type);

    const added = {
      type: "privateChannelOnAddContextListenerEvent",
      payload: { privateChannelId: channelId, contextType: null },
    };
    expect(events(chart)).toEqual(Array.from({ length: count }, () => added));
    if (count > 0) {
      // The client only registers the handler once it has the response.
      const types = chart.inbox.map((message) => message.type);
      expect(types.indexOf("privateChannelAddEventListenerResponse")).toBeLessThan(
        types.indexOf("privateChannelOnAddContextListenerEvent"),
      );
    }
  });

  test("stop once the event listener is removed, which only its owner can do", async () => {
    const { chart, blotter, channelId } = await setup();
    const listenerUUID = await listenForEvents(chart, channelId);
    const unsubscribe = {
      type: "privateChannelUnsubscribeEventListenerRequest",
      payload: { listenerUUID },
    } as const;

    await blotter.call(unsubscribe);
    await listen(blotter, channelId);
    expect(events(chart)).toHaveLength(1);

    await chart.call(unsubscribe);
    await listen(blotter, channelId);
    expect(events(chart)).toHaveLength(1);
  });

  test.each([
    ["an unknown event type", { listenerType: "NOPE" }, "InvalidArguments"],
    ["an unknown channel", { privateChannelId: "nope" }, "NoChannelFound"],
    ["a User Channel", { privateChannelId: "fdc3.channel.1" }, "NoChannelFound"],
  ])("cannot be listened for with %s", async (_, override, error) => {
    const { chart, channelId } = await setup();
    const payload = { privateChannelId: channelId, listenerType: null, ...override };
    expect(await chart.callUnchecked("privateChannelAddEventListenerRequest", payload)).toEqual({
      error,
    });
  });
});

describe("leaving a Private Channel", () => {
  test.each(["disconnect()", "the app going away"])(
    "by %s sends unsubscribe for each listener, then disconnect",
    async (how) => {
      const { agent, chart, blotter, channelId } = await setup();
      await listenForEvents(chart, channelId);
      await listenForEvents(blotter, channelId);
      await listen(blotter, channelId);
      await listen(blotter, channelId, "fdc3.valuation");
      chart.inbox.length = 0;

      if (how === "disconnect()") {
        expect(await disconnect(blotter, channelId)).toEqual({});
      } else {
        agent.disconnect(blotter.instanceId);
      }

      const privateChannelId = channelId;
      expect(events(chart)).toEqual([
        {
          type: "privateChannelOnUnsubscribeEvent",
          payload: { privateChannelId, contextType: null },
        },
        {
          type: "privateChannelOnUnsubscribeEvent",
          payload: { privateChannelId, contextType: "fdc3.valuation" },
        },
        { type: "privateChannelOnDisconnectEvent", payload: { privateChannelId } },
      ]);
      expect(events(blotter)).toEqual([]);
    },
  );

  test("ends the app's use of the channel, but not the other participant's", async () => {
    const { chart, blotter, channelId } = await setup();
    await listen(blotter, channelId);
    await listenForEvents(blotter, channelId);
    await disconnect(blotter, channelId);

    expect(await broadcast(blotter, channelId)).toEqual({ error: "AccessDenied" });
    expect(await broadcast(chart, channelId)).toEqual({});
    await listen(chart, channelId);
    expect(blotter.received("broadcastEvent")).toEqual([]);
    expect(events(blotter)).toEqual([]);
  });

  test("leaves the app's listeners on other channels alone", async () => {
    const { chart, blotter, channelId } = await setup();
    await listen(blotter, "fdc3.channel.1");
    await disconnect(blotter, channelId);
    await broadcast(chart, "fdc3.channel.1");
    expect(blotter.received("broadcastEvent")).toHaveLength(1);
  });

  test("does not free the id for an App Channel, even when everyone has left", async () => {
    const { chart, blotter, outsider, channelId } = await setup();
    await disconnect(chart, channelId);
    await disconnect(blotter, channelId);
    expect(await outsider.callUnchecked("getOrCreateChannelRequest", { channelId })).toEqual({
      error: "AccessDenied",
    });
  });

  test("fails with NoChannelFound for a channel that is not private", async () => {
    const { chart } = await setup();
    expect(await disconnect(chart, "fdc3.channel.1")).toEqual({ error: "NoChannelFound" });
  });
});
