import { ChannelError } from "@finos/fdc3-standard";
import type { ApiEvent, Context, PrivateChannel } from "@finos/fdc3-standard";
import { describe, expect, test } from "vite-plus/test";
import { createAgent } from "../fixtures.ts";
import { connectClient, settle } from "./harness.ts";

const CHART = "https://chart.example.com/app/";
const BLOTTER = "https://blotter.example.com/";
const INSTRUMENT = { type: "fdc3.instrument", id: { ticker: "AAPL" } };
const VALUATION = { type: "fdc3.valuation" };

/** A chart that returns a Private Channel to a blotter, with each app's side of the channel. */
async function setup() {
  const agent = createAgent();
  const chart = await connectClient(agent, CHART);
  const blotter = await connectClient(agent, BLOTTER);
  const provided = await chart.fdc3.createPrivateChannel();
  await chart.fdc3.addIntentListener("StreamPrice", async () => provided);

  const resolution = await blotter.fdc3.raiseIntent("StreamPrice", INSTRUMENT);
  const result = await resolution.getResult();
  if (!isPrivateChannel(result)) {
    throw new Error("Expected a Private Channel");
  }
  return { chart, blotter, provided, received: result };
}

/** Tells a Private Channel from other results by a method only it has. */
function isPrivateChannel(result: unknown): result is PrivateChannel {
  return typeof result === "object" && result !== null && "disconnect" in result;
}

/** Collects events of a type on a channel, as `type` or `type:contextType`. */
async function collectEvents(
  channel: PrivateChannel,
  type: Parameters<PrivateChannel["addEventListener"]>[0],
) {
  const events: Array<string> = [];
  const listener = await channel.addEventListener(type, (event: ApiEvent) => {
    expect(event.details).toMatchObject({ channelId: channel.id });
    const details: { contextType?: string | null } = event.details;
    events.push(event.type === "disconnect" ? event.type : `${event.type}:${details.contextType}`);
  });
  return { events, listener };
}

function collectContexts() {
  const contexts: Array<Context> = [];
  return { contexts, handler: (context: Context) => void contexts.push(context) };
}

describe("Private Channels through the reference client", () => {
  // Follows the steps of the conformance suite's PrivateChannelsLifecycleEvents.
  test("their events follow the other app from subscribing to disconnecting", async () => {
    const { chart, blotter, provided, received } = await setup();
    expect(received).toMatchObject({ id: provided.id, type: "private" });
    const added = await collectEvents(provided, "addContextListener");
    const unsubscribed = await collectEvents(provided, "unsubscribe");
    const disconnected = await collectEvents(provided, "disconnect");
    const all = await collectEvents(provided, null);
    const toChart = collectContexts();
    await provided.addContextListener("fdc3.instrument", toChart.handler);

    const toBlotter = collectContexts();
    const listener = await received.addContextListener("fdc3.valuation", toBlotter.handler);
    await settle();
    expect(added.events).toEqual(["addContextListener:fdc3.valuation"]);
    await provided.broadcast(VALUATION);
    await settle();
    expect(toBlotter.contexts).toEqual([VALUATION]);

    await listener.unsubscribe();
    await received.broadcast(INSTRUMENT);
    await settle();
    expect(unsubscribed.events).toEqual(["unsubscribe:fdc3.valuation"]);
    expect(toChart.contexts).toEqual([INSTRUMENT]);

    await received.addContextListener("fdc3.valuation", toBlotter.handler);
    await received.disconnect();
    await settle();
    expect(disconnected.events).toEqual(["disconnect"]);
    expect(all.events).toEqual([
      "addContextListener:fdc3.valuation",
      "unsubscribe:fdc3.valuation",
      "addContextListener:fdc3.valuation",
      "unsubscribe:fdc3.valuation",
      "disconnect",
    ]);

    await expect(received.broadcast(INSTRUMENT)).rejects.toThrow(ChannelError.AccessDenied);
    for (const { listener: events } of [added, unsubscribed, disconnected, all]) {
      await events.unsubscribe();
    }
    expect([...chart.errors, ...blotter.errors]).toEqual([]);
  });

  test("a handler added late hears of the listeners already there", async () => {
    const { provided, received } = await setup();
    await received.addContextListener(null, () => {});

    const { events } = await collectEvents(provided, "addContextListener");
    await settle();

    expect(events).toEqual(["addContextListener:null"]);
  });

  test("an app going away disconnects it from the channel", async () => {
    const { blotter, provided, received } = await setup();
    await received.addContextListener(null, () => {});
    const { events } = await collectEvents(provided, null);

    await blotter.disconnect();
    await settle();

    expect(events).toEqual(["addContextListener:null", "unsubscribe:null", "disconnect"]);
  });

  test("a handler for every event also hears of cleared context", async () => {
    const { provided, received } = await setup();
    const { events } = await collectEvents(provided, null);

    await received.clearContext("fdc3.valuation");
    await settle();

    expect(events).toEqual(["contextCleared:fdc3.valuation"]);
  });

  test("getOrCreateChannel does not return them", async () => {
    const { chart, blotter, provided } = await setup();
    for (const { fdc3 } of [chart, blotter]) {
      await expect(fdc3.getOrCreateChannel(provided.id)).rejects.toThrow(ChannelError.AccessDenied);
    }
  });
});
