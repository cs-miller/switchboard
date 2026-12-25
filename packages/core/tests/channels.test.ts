import { describe, expect, test } from "vite-plus/test";
import type { Context, DACP } from "../src/index.ts";
import { connectApp, createAgent } from "./fixtures.ts";

const CHART = "https://chart.example.com/app/";
const BLOTTER = "https://blotter.example.com/";
const RED = "fdc3.channel.1";
const ORANGE = "fdc3.channel.2";
const instrument = { type: "fdc3.instrument", id: { ticker: "MSFT" } };
const contact = { type: "fdc3.contact", id: { email: "a@example.com" } };

/** Two connected apps. */
function setup() {
  const agent = createAgent();
  return { agent, chart: connectApp(agent, CHART), blotter: connectApp(agent, BLOTTER) };
}

type App = ReturnType<typeof connectApp>;

async function listen(app: App, channelId: string | null, contextType: string | null = null) {
  const response = await app.call({
    type: "addContextListenerRequest",
    payload: { channelId, contextType },
  });
  return response.payload.listenerUUID!;
}

async function join(app: App, channelId: string) {
  return app.call({ type: "joinUserChannelRequest", payload: { channelId } });
}

async function broadcast(
  app: App,
  channelId: string,
  context: Context,
  metadata?: DACP.AppProvidableContextMetadata,
) {
  return app.call({
    type: "broadcastRequest",
    payload: { channelId, context, ...(metadata && { metadata }) },
  });
}

async function getCurrent(app: App, contextType: string | null) {
  const response = await app.call({
    type: "getCurrentContextRequest",
    payload: { channelId: RED, contextType },
  });
  return response.payload.context;
}

describe("User Channels", () => {
  test("getUserChannels returns the FDC3 recommended set", async () => {
    const { chart } = setup();
    const response = await chart.call({ type: "getUserChannelsRequest", payload: {} });
    const channels = response.payload.userChannels!;
    expect(channels.map(({ id }) => id)).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `fdc3.channel.${n}`),
    );
    expect(channels[0]).toEqual({
      id: RED,
      type: "user",
      displayMetadata: { name: "Channel 1", color: "red", glyph: "1" },
    });
  });

  test("join, getCurrentChannel and leave", async () => {
    const { chart } = setup();
    const current = async () =>
      (await chart.call({ type: "getCurrentChannelRequest", payload: {} })).payload;

    expect(await current()).toEqual({ channel: null });
    expect((await join(chart, RED)).payload).toEqual({});
    expect(await current()).toEqual({
      channel: expect.objectContaining({ id: RED, type: "user" }),
    });
    await chart.call({ type: "leaveCurrentChannelRequest", payload: {} });
    expect(await current()).toEqual({ channel: null });
  });

  test.each([
    ["an unknown channel", "nope"],
    ["an App Channel", "my-app-channel"],
  ])("joining %s fails with NoChannelFound", async (_, channelId) => {
    const { chart } = setup();
    await chart.call({
      type: "getOrCreateChannelRequest",
      payload: { channelId: "my-app-channel" },
    });
    expect((await join(chart, channelId)).payload).toEqual({ error: "NoChannelFound" });
  });

  test("channelChangedEvent goes only to a listening app, before the join response", async () => {
    const { chart, blotter } = setup();
    await chart.call({
      type: "addEventListenerRequest",
      payload: { channelId: null, type: "USER_CHANNEL_CHANGED" },
    });
    await join(chart, RED);
    await join(blotter, RED);

    const types = chart.inbox.map(({ type }) => type);
    expect(types.indexOf("channelChangedEvent")).toBeLessThan(
      types.indexOf("joinUserChannelResponse"),
    );
    expect(chart.received("channelChangedEvent").map(({ payload }) => payload)).toEqual([
      { currentChannelId: RED, newChannelId: RED },
    ]);
    expect(blotter.received("channelChangedEvent")).toEqual([]);

    await chart.call({ type: "leaveCurrentChannelRequest", payload: {} });
    expect(chart.received("channelChangedEvent").at(-1)?.payload).toEqual({
      currentChannelId: null,
      newChannelId: null,
    });
  });

  test("rejoining the current channel changes nothing", async () => {
    const { chart } = setup();
    await chart.call({
      type: "addEventListenerRequest",
      payload: { channelId: null, type: null },
    });
    await join(chart, RED);
    await join(chart, RED);
    expect(chart.received("channelChangedEvent")).toHaveLength(1);
  });

  test("a host can move an app between channels", async () => {
    const { agent, chart } = setup();
    expect(agent.joinUserChannel(chart.instanceId, ORANGE)).toBe(true);
    const response = await chart.call({ type: "getCurrentChannelRequest", payload: {} });
    expect(response.payload).toEqual({ channel: expect.objectContaining({ id: ORANGE }) });
    expect(agent.joinUserChannel(chart.instanceId, "nope")).toBe(false);
    expect(agent.joinUserChannel("nope", RED)).toBe(false);
  });
});

describe("broadcast", () => {
  test("reaches DesktopAgent-level listeners of apps joined to the channel, once per app", async () => {
    const { agent, chart, blotter } = setup();
    const other = connectApp(agent, BLOTTER);
    await listen(blotter, null);
    await listen(blotter, null, "fdc3.instrument");
    await listen(other, null);
    await join(blotter, RED);
    await join(other, ORANGE);

    expect((await broadcast(chart, RED, instrument)).payload).toEqual({});
    expect(blotter.received("broadcastEvent").map(({ payload }) => payload)).toEqual([
      {
        channelId: RED,
        context: instrument,
        metadata: {
          source: { appId: "chart", instanceId: chart.instanceId },
          timestamp: new Date(0),
          traceId: expect.any(String),
        },
      },
    ]);
    expect(other.received("broadcastEvent")).toEqual([]);
  });

  test("is not delivered back to the sender, or to listeners for other types", async () => {
    const { chart, blotter } = setup();
    await listen(chart, null);
    await listen(blotter, null, "fdc3.contact");
    await join(chart, RED);
    await join(blotter, RED);
    await broadcast(chart, RED, instrument);
    expect(chart.received("broadcastEvent")).toEqual([]);
    expect(blotter.received("broadcastEvent")).toEqual([]);
  });

  test("reaches listeners added on a specific channel without joining it", async () => {
    const { chart, blotter } = setup();
    await chart.call({ type: "getOrCreateChannelRequest", payload: { channelId: "orders" } });
    await listen(blotter, "orders");
    await broadcast(chart, "orders", instrument);
    expect(blotter.received("broadcastEvent").map(({ payload }) => payload.channelId)).toEqual([
      "orders",
    ]);
  });

  test("a listener for several types takes any of them", async () => {
    const { chart, blotter } = setup();
    await blotter.call({
      type: "addContextListenerRequest",
      payload: { channelId: RED, contextTypes: ["fdc3.contact", "fdc3.instrument"] },
    });
    await broadcast(chart, RED, instrument);
    await broadcast(chart, RED, contact);
    await broadcast(chart, RED, { type: "fdc3.order" });
    expect(blotter.received("broadcastEvent").map(({ payload }) => payload.context.type)).toEqual([
      "fdc3.instrument",
      "fdc3.contact",
    ]);
  });

  test("keeps the app's traceId, signature, antiReplay and custom, but sets source and timestamp", async () => {
    const { chart, blotter } = setup();
    await listen(blotter, RED);
    const supplied = {
      traceId: "trace-1",
      signature: { protected: "header", signature: "sig" },
      antiReplay: { iat: 1, exp: 2, jti: "jti-1" },
      custom: { desk: "rates" },
      source: { appId: "spoofed" },
      timestamp: new Date(1234),
    };
    await broadcast(chart, RED, instrument, supplied);
    expect(blotter.received("broadcastEvent")[0]?.payload.metadata).toEqual({
      traceId: "trace-1",
      signature: supplied.signature,
      antiReplay: supplied.antiReplay,
      custom: supplied.custom,
      source: { appId: "chart", instanceId: chart.instanceId },
      timestamp: new Date(0),
    });
  });

  test.each([
    ["an unknown channel", "nope", instrument, "NoChannelFound"],
    ["a context without a type", RED, { id: {} }, "MalformedContext"],
    ["a context whose type is not a string", RED, { type: 7 }, "MalformedContext"],
  ])("rejects %s", async (_, channelId, context, error) => {
    const { chart } = setup();
    const payload = await chart.callUnchecked("broadcastRequest", { channelId, context });
    expect(payload).toEqual({ error });
  });
});

describe("current context", () => {
  test("getCurrentContext returns the latest context by type, or of any type", async () => {
    const { chart, blotter } = setup();
    await broadcast(chart, RED, instrument, { traceId: "t1" });
    await broadcast(chart, RED, contact, { traceId: "t2" });
    const get = async (contextType: string | null) =>
      (
        await blotter.call({
          type: "getCurrentContextRequest",
          payload: { channelId: RED, contextType },
        })
      ).payload;

    expect(await get("fdc3.instrument")).toEqual({
      context: instrument,
      metadata: expect.objectContaining({ traceId: "t1" }),
    });
    expect(await get(null)).toEqual({
      context: contact,
      metadata: expect.objectContaining({ traceId: "t2" }),
    });
    expect(await get("fdc3.order")).toEqual({ context: null, metadata: null });
  });

  test("getCurrentContext on an unknown channel fails with NoChannelFound", async () => {
    const { chart } = setup();
    const response = await chart.call({
      type: "getCurrentContextRequest",
      payload: { channelId: "nope", contextType: null },
    });
    expect(response.payload).toEqual({ error: "NoChannelFound" });
  });

  test("an app joining by itself is not sent the current context: its client fetches it", async () => {
    const { chart, blotter } = setup();
    await broadcast(chart, RED, instrument);
    await listen(blotter, null);
    await join(blotter, RED);
    expect(blotter.received("broadcastEvent")).toEqual([]);
  });

  test("a host-driven move delivers the current context to DesktopAgent-level listeners", async () => {
    const { agent, chart, blotter } = setup();
    await broadcast(chart, RED, instrument);
    await broadcast(chart, RED, contact);
    await listen(blotter, null, "fdc3.instrument");
    agent.joinUserChannel(blotter.instanceId, RED);
    expect(blotter.received("broadcastEvent").map(({ payload }) => payload.context)).toEqual([
      instrument,
    ]);
  });

  test("on a host-driven move, a listener for every type gets only the most recent context", async () => {
    const { agent, chart, blotter } = setup();
    await broadcast(chart, RED, instrument);
    await broadcast(chart, RED, contact);
    await listen(blotter, null);
    agent.joinUserChannel(blotter.instanceId, RED);
    expect(blotter.received("broadcastEvent").map(({ payload }) => payload.context)).toEqual([
      contact,
    ]);
  });
});

describe("clearContext", () => {
  test("clearing one type leaves the others", async () => {
    const { chart } = setup();
    await broadcast(chart, RED, instrument);
    await broadcast(chart, RED, contact);
    await chart.call({
      type: "clearContextRequest",
      payload: { channelId: RED, contextType: "fdc3.instrument" },
    });
    expect(await getCurrent(chart, "fdc3.instrument")).toBeNull();
    expect(await getCurrent(chart, "fdc3.contact")).toEqual(contact);
    expect(await getCurrent(chart, null)).toEqual(contact);
  });

  test("clearing the type of the most recent context clears the most recent context", async () => {
    const { chart } = setup();
    await broadcast(chart, RED, instrument);
    await broadcast(chart, RED, contact);
    await chart.call({
      type: "clearContextRequest",
      payload: { channelId: RED, contextType: "fdc3.contact" },
    });
    expect(await getCurrent(chart, null)).toBeNull();
    expect(await getCurrent(chart, "fdc3.instrument")).toEqual(instrument);
  });

  test("clearing all types leaves nothing, and nothing is delivered on a move", async () => {
    const { agent, chart, blotter } = setup();
    await broadcast(chart, RED, instrument);
    const response = await chart.call({
      type: "clearContextRequest",
      payload: { channelId: RED, contextType: null },
    });
    expect(response.payload).toEqual({});
    expect(await getCurrent(chart, null)).toBeNull();
    await listen(blotter, null);
    agent.joinUserChannel(blotter.instanceId, RED);
    expect(blotter.received("broadcastEvent")).toEqual([]);
  });

  test("notifies other apps listening for CONTEXT_CLEARED on the channel, not the clearer", async () => {
    const { agent, chart, blotter } = setup();
    const joined = connectApp(agent, BLOTTER);
    const elsewhere = connectApp(agent, BLOTTER);
    for (const app of [chart, joined, elsewhere]) {
      await app.call({
        type: "addEventListenerRequest",
        payload: { channelId: null, type: "CONTEXT_CLEARED" },
      });
    }
    await blotter.call({
      type: "addEventListenerRequest",
      payload: { channelId: RED, type: null },
    });
    await join(chart, RED);
    await join(joined, RED);
    await join(elsewhere, ORANGE);

    await chart.call({
      type: "clearContextRequest",
      payload: { channelId: RED, contextType: "fdc3.instrument" },
    });
    const cleared = { channelId: RED, contextType: "fdc3.instrument" };
    expect(blotter.received("contextClearedEvent").map(({ payload }) => payload)).toEqual([
      cleared,
    ]);
    expect(joined.received("contextClearedEvent").map(({ payload }) => payload)).toEqual([cleared]);
    expect(elsewhere.received("contextClearedEvent")).toEqual([]);
    expect(chart.received("contextClearedEvent")).toEqual([]);
  });

  test("clearing an unknown channel fails with NoChannelFound", async () => {
    const { chart } = setup();
    const response = await chart.call({
      type: "clearContextRequest",
      payload: { channelId: "nope", contextType: null },
    });
    expect(response.payload).toEqual({ error: "NoChannelFound" });
  });
});

describe("listeners", () => {
  test.each([
    ["both contextType and contextTypes", { contextType: "a", contextTypes: ["b"] }],
    ["neither contextType nor contextTypes", {}],
    ["an empty contextTypes array", { contextTypes: [] }],
    ["a non-string in contextTypes", { contextTypes: ["a", null] }],
  ])("addContextListener rejects %s with InvalidArguments", async (_, types) => {
    const { chart } = setup();
    const payload = await chart.callUnchecked("addContextListenerRequest", {
      channelId: RED,
      ...types,
    });
    expect(payload).toEqual({ error: "InvalidArguments" });
  });

  test("addContextListener on an unknown channel fails with NoChannelFound", async () => {
    const { chart } = setup();
    const response = await chart.call({
      type: "addContextListenerRequest",
      payload: { channelId: "nope", contextType: null },
    });
    expect(response.payload).toEqual({ error: "NoChannelFound" });
  });

  test("an unsubscribed listener gets nothing more, and other apps cannot unsubscribe it", async () => {
    const { chart, blotter } = setup();
    const listenerUUID = await listen(blotter, RED);
    await chart.call({ type: "contextListenerUnsubscribeRequest", payload: { listenerUUID } });
    await broadcast(chart, RED, instrument);
    expect(blotter.received("broadcastEvent")).toHaveLength(1);

    await blotter.call({ type: "contextListenerUnsubscribeRequest", payload: { listenerUUID } });
    await broadcast(chart, RED, contact);
    expect(blotter.received("broadcastEvent")).toHaveLength(1);
  });

  test("an unsubscribed event listener gets nothing more", async () => {
    const { chart } = setup();
    const added = await chart.call({
      type: "addEventListenerRequest",
      payload: { channelId: null, type: "USER_CHANNEL_CHANGED" },
    });
    await chart.call({
      type: "eventListenerUnsubscribeRequest",
      payload: { listenerUUID: added.payload.listenerUUID! },
    });
    await join(chart, RED);
    expect(chart.received("channelChangedEvent")).toEqual([]);
  });

  test("addEventListener rejects an unknown event type", async () => {
    const { chart } = setup();
    const payload = await chart.callUnchecked("addEventListenerRequest", {
      channelId: null,
      type: "NOPE",
    });
    expect(payload).toEqual({ error: "InvalidArguments" });
  });

  test("a disconnected app's listeners are removed", async () => {
    const { agent, chart, blotter } = setup();
    await listen(blotter, RED);
    agent.disconnect(blotter.instanceId);
    await broadcast(chart, RED, instrument);
    expect(blotter.received("broadcastEvent")).toEqual([]);
  });
});

describe("getOrCreateChannel", () => {
  test("creates an App Channel once and returns it again", async () => {
    const { chart, blotter } = setup();
    const first = await chart.call({
      type: "getOrCreateChannelRequest",
      payload: { channelId: "orders" },
    });
    const second = await blotter.call({
      type: "getOrCreateChannelRequest",
      payload: { channelId: "orders" },
    });
    expect(first.payload).toEqual({ channel: { id: "orders", type: "app" } });
    expect(second.payload).toEqual(first.payload);
  });

  test("refuses a User Channel id with AccessDenied", async () => {
    const { chart } = setup();
    const response = await chart.call({
      type: "getOrCreateChannelRequest",
      payload: { channelId: RED },
    });
    expect(response.payload).toEqual({ error: "AccessDenied" });
  });

  test("refuses an empty id with CreationFailed", async () => {
    const { chart } = setup();
    const response = await chart.call({
      type: "getOrCreateChannelRequest",
      payload: { channelId: "" },
    });
    expect(response.payload).toEqual({ error: "CreationFailed" });
  });
});
