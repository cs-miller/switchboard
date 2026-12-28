import { ChannelError } from "@finos/fdc3-standard";
import type { ApiEvent, Context, ContextMetadata } from "@finos/fdc3-standard";
import { afterEach, describe, expect, test } from "vite-plus/test";
import type { DesktopAgent } from "../../src/index.ts";
import { createAgent } from "../fixtures.ts";
import { connectClient, settle } from "./harness.ts";
import type { TestClient } from "./harness.ts";

const CHART = "https://chart.example.com/app/";
const BLOTTER = "https://blotter.example.com/";
const RED = "fdc3.channel.1";
const ORANGE = "fdc3.channel.2";
const instrument = { type: "fdc3.instrument", id: { ticker: "MSFT" } };
const contact = { type: "fdc3.contact", id: { email: "a@example.com" } };

let clients: Array<TestClient> = [];

afterEach(() => {
  for (const client of clients) {
    expect(client.errors).toEqual([]);
  }
  clients = [];
});

/** An agent with two connected apps, `chart` and `blotter`. */
async function setup(): Promise<{ agent: DesktopAgent; chart: TestClient; blotter: TestClient }> {
  const agent = createAgent();
  const chart = await connectClient(agent, CHART);
  const blotter = await connectClient(agent, BLOTTER);
  clients.push(chart, blotter);
  return { agent, chart, blotter };
}

/** A context handler that records what it receives. */
function recorder() {
  const received: Array<{ context: Context; metadata: ContextMetadata | undefined }> = [];
  const handler = (context: Context, metadata?: ContextMetadata) => {
    received.push({ context, metadata });
  };
  return { received, handler, contexts: () => received.map(({ context }) => context) };
}

/** An event handler that records what it receives. */
function eventRecorder() {
  const events: Array<ApiEvent> = [];
  return {
    events,
    handler: (event: ApiEvent) => {
      events.push(event);
    },
  };
}

describe("User Channels through the reference client", () => {
  test("getUserChannels returns the recommended channels", async () => {
    const { chart } = await setup();

    const channels = await chart.fdc3.getUserChannels();

    expect(channels.map(({ id }) => id)).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `fdc3.channel.${n}`),
    );
    expect(channels[0]).toMatchObject({
      type: "user",
      displayMetadata: { name: "Channel 1", color: "red", glyph: "1" },
    });
  });

  test("joinUserChannel, getCurrentChannel and leaveCurrentChannel", async () => {
    const { chart } = await setup();

    await expect(chart.fdc3.getCurrentChannel()).resolves.toBeNull();
    await chart.fdc3.joinUserChannel(RED);
    await expect(chart.fdc3.getCurrentChannel()).resolves.toMatchObject({ id: RED });
    await chart.fdc3.leaveCurrentChannel();
    await expect(chart.fdc3.getCurrentChannel()).resolves.toBeNull();
  });

  test("joining an unknown channel rejects with NoChannelFound", async () => {
    const { chart } = await setup();

    await expect(chart.fdc3.joinUserChannel("nope")).rejects.toThrow(ChannelError.NoChannelFound);
  });

  test("a broadcast reaches other apps on the channel, not the sender or other channels", async () => {
    const { agent, chart, blotter } = await setup();
    const other = await connectClient(agent, BLOTTER);
    clients.push(other);
    const sender = recorder();
    const receiver = recorder();
    const elsewhere = recorder();
    await chart.fdc3.addContextListener(null, sender.handler);
    await blotter.fdc3.addContextListener(null, receiver.handler);
    await other.fdc3.addContextListener(null, elsewhere.handler);
    await chart.fdc3.joinUserChannel(RED);
    await blotter.fdc3.joinUserChannel(RED);
    await other.fdc3.joinUserChannel(ORANGE);

    await chart.fdc3.broadcast(instrument);
    await settle();

    expect(receiver.contexts()).toEqual([instrument]);
    expect(receiver.received[0]?.metadata?.source).toEqual({
      appId: "chart",
      instanceId: chart.instanceId,
    });
    expect(sender.received).toEqual([]);
    expect(elsewhere.received).toEqual([]);
  });

  test("a listener added before joining gets the channel's current context once", async () => {
    const { chart, blotter } = await setup();
    await chart.fdc3.joinUserChannel(RED);
    await chart.fdc3.broadcast(instrument);
    const listener = recorder();
    await blotter.fdc3.addContextListener("fdc3.instrument", listener.handler);

    await blotter.fdc3.joinUserChannel(RED);
    await settle();

    expect(listener.contexts()).toEqual([instrument]);
  });

  test("a listener added after joining gets the channel's current context once", async () => {
    const { chart, blotter } = await setup();
    await chart.fdc3.joinUserChannel(RED);
    await chart.fdc3.broadcast(instrument);
    await blotter.fdc3.joinUserChannel(RED);
    const listener = recorder();

    await blotter.fdc3.addContextListener("fdc3.instrument", listener.handler);
    await settle();

    expect(listener.contexts()).toEqual([instrument]);
  });

  test("a host-driven move updates the app's channel and delivers the current context once", async () => {
    const { agent, chart, blotter } = await setup();
    await chart.fdc3.joinUserChannel(RED);
    await chart.fdc3.broadcast(instrument);
    const listener = recorder();
    const changes = eventRecorder();
    await blotter.fdc3.addContextListener(null, listener.handler);
    await blotter.fdc3.addEventListener("userChannelChanged", changes.handler);

    expect(agent.joinUserChannel(blotter.instanceId, RED)).toBe(true);
    await settle();

    await expect(blotter.fdc3.getCurrentChannel()).resolves.toMatchObject({ id: RED });
    expect(listener.contexts()).toEqual([instrument]);
    expect(changes.events).toEqual([
      { type: "userChannelChanged", details: { currentChannelId: RED } },
    ]);
  });

  test("picking a channel in the channel selector joins it", async () => {
    const { chart } = await setup();

    chart.channelSelector.select(ORANGE);
    await settle();

    await expect(chart.fdc3.getCurrentChannel()).resolves.toMatchObject({ id: ORANGE });
  });

  test("unsubscribing a context listener stops delivery", async () => {
    const { chart, blotter } = await setup();
    await chart.fdc3.joinUserChannel(RED);
    await blotter.fdc3.joinUserChannel(RED);
    const listener = recorder();
    const subscription = await blotter.fdc3.addContextListener(null, listener.handler);

    await subscription.unsubscribe();
    await chart.fdc3.broadcast(instrument);
    await settle();

    expect(listener.received).toEqual([]);
  });

  test("clearContext tells other apps' contextCleared listeners", async () => {
    const { chart, blotter } = await setup();
    await chart.fdc3.joinUserChannel(RED);
    await blotter.fdc3.joinUserChannel(RED);
    await chart.fdc3.broadcast(instrument);
    const cleared = eventRecorder();
    await blotter.fdc3.addEventListener("contextCleared", cleared.handler);

    const channel = await chart.fdc3.getCurrentChannel();
    await channel?.clearContext();
    await settle();

    expect(cleared.events).toEqual([
      { type: "contextCleared", details: { channelId: RED, contextType: null } },
    ]);
    await expect(channel?.getCurrentContext()).resolves.toBeNull();
  });
});

describe("App Channels through the reference client", () => {
  test("apps share context on an App Channel", async () => {
    const { chart, blotter } = await setup();
    const sending = await chart.fdc3.getOrCreateChannel("trades");
    const receiving = await blotter.fdc3.getOrCreateChannel("trades");
    const listener = recorder();
    await receiving.addContextListener("fdc3.instrument", listener.handler);

    await sending.broadcast(contact);
    await sending.broadcast(instrument);
    await settle();

    expect(listener.contexts()).toEqual([instrument]);
    await expect(receiving.getCurrentContext()).resolves.toEqual(instrument);
    await expect(receiving.getCurrentContext("fdc3.contact")).resolves.toEqual(contact);
    await expect(receiving.getCurrentContextWithMetadata()).resolves.toMatchObject({
      context: instrument,
      metadata: { source: { appId: "chart", instanceId: chart.instanceId } },
    });
  });

  test("clearing one type tells the channel's contextCleared listeners", async () => {
    const { chart, blotter } = await setup();
    const sending = await chart.fdc3.getOrCreateChannel("trades");
    const receiving = await blotter.fdc3.getOrCreateChannel("trades");
    await sending.broadcast(contact);
    await sending.broadcast(instrument);
    const cleared = eventRecorder();
    await receiving.addEventListener("contextCleared", cleared.handler);

    await sending.clearContext("fdc3.instrument");
    await settle();

    expect(cleared.events).toEqual([
      { type: "contextCleared", details: { channelId: "trades", contextType: "fdc3.instrument" } },
    ]);
    await expect(receiving.getCurrentContext("fdc3.instrument")).resolves.toBeNull();
    await expect(receiving.getCurrentContext("fdc3.contact")).resolves.toEqual(contact);
  });

  test("getOrCreateChannel rejects a User Channel's id", async () => {
    const { chart } = await setup();

    await expect(chart.fdc3.getOrCreateChannel(RED)).rejects.toThrow(ChannelError.AccessDenied);
  });
});
