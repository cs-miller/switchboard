import { ResolveError } from "@finos/fdc3-standard";
import type {
  AppProvidableContextMetadata,
  Channel,
  Context,
  ContextMetadata,
  IntentHandler,
  IntentResolution,
} from "@finos/fdc3-standard";
import { describe, expect, test } from "vite-plus/test";
import { createAgent } from "../fixtures.ts";
import { connectClient, settle } from "./harness.ts";
import type { TestClient } from "./harness.ts";

const CHART = "https://chart.example.com/app/";
const BLOTTER = "https://blotter.example.com/";
const INSTRUMENT = { type: "fdc3.instrument", id: { ticker: "AAPL" } };

const handler = async (): Promise<void> => {};

/** Listens for an intent and collects what the handler receives. */
async function collect(client: TestClient, intent: string) {
  const received: Array<{ context: Context; metadata: ContextMetadata | undefined }> = [];
  await client.fdc3.addIntentListener(intent, async (context, metadata) => {
    received.push({ context, metadata });
  });
  return received;
}

/** Raises an intent that a chart handles with `handle`, and returns the resolution. */
async function raiseAt(handle: IntentHandler, metadata?: AppProvidableContextMetadata) {
  const agent = createAgent();
  const chart = await connectClient(agent, CHART);
  const blotter = await connectClient(agent, BLOTTER);
  await chart.fdc3.addIntentListener("ViewChart", handle);
  const resolution = await blotter.fdc3.raiseIntent(
    "ViewChart",
    INSTRUMENT,
    null,
    undefined,
    metadata,
  );
  return { chart, resolution };
}

/** Tells a channel from a context as the spec suggests, by a method only channels have. */
function isChannel(result: Awaited<ReturnType<IntentResolution["getResult"]>>): result is Channel {
  return typeof result === "object" && "broadcast" in result;
}

describe("intents through the reference client", () => {
  test("findIntent finds apps, and an instance while it listens", async () => {
    const agent = createAgent();
    const chart = await connectClient(agent, CHART);
    const { fdc3, errors } = await connectClient(agent, BLOTTER);

    const listener = await chart.fdc3.addIntentListener("ViewChart", handler);

    await expect(fdc3.findIntent("ViewChart", INSTRUMENT)).resolves.toMatchObject({
      intent: { name: "ViewChart" },
      apps: [
        { appId: "chart", title: "Chart" },
        { appId: "chart", instanceId: chart.instanceId },
        { appId: "blotter" },
      ],
    });

    await listener.unsubscribe();

    const { apps } = await fdc3.findIntent("ViewChart");
    expect(apps.map(({ appId, instanceId }) => [appId, instanceId])).toEqual([
      ["chart", undefined],
      ["blotter", undefined],
    ]);
    expect([...errors, ...chart.errors]).toEqual([]);
  });

  test("findIntent filters by result type, and rejects when nothing matches", async () => {
    const { fdc3 } = await connectClient(createAgent(), BLOTTER);

    await expect(
      fdc3.findIntent("StreamPrice", INSTRUMENT, "channel<fdc3.valuation>"),
    ).resolves.toMatchObject({
      apps: [{ appId: "chart", resultType: "channel<fdc3.valuation>" }],
    });
    await expect(fdc3.findIntent("Unknown")).rejects.toThrow(ResolveError.NoAppsFound);
  });

  // The 3.0.1 client does not send findIntentsByContext's resultType, so only the
  // agent's own tests cover it.
  test("findIntentsByContext finds each intent, and rejects when nothing matches", async () => {
    const { fdc3 } = await connectClient(createAgent(), BLOTTER);

    const appIntents = await fdc3.findIntentsByContext(INSTRUMENT);

    expect(appIntents.map(({ intent }) => intent.name)).toEqual([
      "ViewChart",
      "StreamPrice",
      "CreateOrder",
    ]);
    await expect(fdc3.findIntentsByContext({ type: "fdc3.contact" })).rejects.toThrow(
      ResolveError.NoAppsFound,
    );
  });

  test("addIntentListenerWithContext restricts what the instance is found for", async () => {
    const { fdc3, instanceId } = await connectClient(createAgent(), CHART);
    await fdc3.addIntentListenerWithContext("ViewChart", "fdc3.instrumentList", handler);

    const forInstrument = await fdc3.findIntent("ViewChart", INSTRUMENT);
    const forList = await fdc3.findIntent("ViewChart", { type: "fdc3.instrumentList" });

    expect(forInstrument.apps.some((app) => app.instanceId === instanceId)).toBe(false);
    expect(forList.apps.some((app) => app.instanceId === instanceId)).toBe(true);
  });

  describe("raising", () => {
    test("raiseIntent reaches the handler, with the context and its metadata", async () => {
      const agent = createAgent();
      const chart = await connectClient(agent, CHART);
      const blotter = await connectClient(agent, BLOTTER);
      const received = await collect(chart, "ViewChart");

      const resolution = await blotter.fdc3.raiseIntent("ViewChart", INSTRUMENT, null, undefined, {
        traceId: "trace-1",
      });

      expect(resolution).toMatchObject({
        intent: "ViewChart",
        source: { appId: "chart", instanceId: chart.instanceId },
      });
      expect(received).toMatchObject([
        {
          context: INSTRUMENT,
          metadata: {
            source: { appId: "blotter", instanceId: blotter.instanceId },
            traceId: "trace-1",
          },
        },
      ]);
      expect([...chart.errors, ...blotter.errors]).toEqual([]);
    });

    test("an ambiguous intent opens the client's resolver, and goes to the choice", async () => {
      const agent = createAgent();
      const first = await connectClient(agent, CHART);
      const second = await connectClient(agent, CHART);
      const blotter = await connectClient(agent, BLOTTER);
      const receivedByFirst = await collect(first, "ViewChart");
      const receivedBySecond = await collect(second, "ViewChart");
      blotter.intentResolver.choose = ([appIntent]) => ({
        intent: appIntent.intent.name,
        appId: appIntent.apps[1],
      });

      const { source } = await blotter.fdc3.raiseIntent("ViewChart", INSTRUMENT);

      expect(source.instanceId).toBe(second.instanceId);
      expect(receivedByFirst).toEqual([]);
      expect(receivedBySecond).toHaveLength(1);

      blotter.intentResolver.choose = () => {};
      await expect(blotter.fdc3.raiseIntent("ViewChart", INSTRUMENT)).rejects.toThrow(
        ResolveError.UserCancelled,
      );
    });

    test("raiseIntentForContext lets the resolver pick the intent", async () => {
      const agent = createAgent();
      const chart = await connectClient(agent, CHART);
      const blotter = await connectClient(agent, BLOTTER);
      const viewed = await collect(chart, "ViewChart");
      const streamed = await collect(chart, "StreamPrice");
      blotter.intentResolver.choose = (appIntents) => ({
        intent: appIntents[1].intent.name,
        appId: appIntents[1].apps[0],
      });

      const { intent } = await blotter.fdc3.raiseIntentForContext(INSTRUMENT);

      expect(intent).toBe("StreamPrice");
      expect(viewed).toEqual([]);
      expect(streamed).toHaveLength(1);
    });

    test("rejects with the agent's error", async () => {
      const { fdc3 } = await connectClient(createAgent(), BLOTTER);

      await expect(fdc3.raiseIntent("Unknown", INSTRUMENT)).rejects.toThrow(
        ResolveError.NoAppsFound,
      );
      await expect(fdc3.raiseIntent("ViewChart", INSTRUMENT, { appId: "nope" })).rejects.toThrow(
        ResolveError.TargetAppUnavailable,
      );
    });
  });

  describe("results", () => {
    test("getResult returns the handler's context, and getResultMetadata its metadata", async () => {
      const order = { type: "fdc3.order", id: { orderId: "1" } };
      const { chart, resolution } = await raiseAt(
        async () => ({
          context: order,
          metadata: {
            source: { appId: "forged" },
            timestamp: new Date(1),
            traceId: "theirs",
            custom: { a: 1 },
          },
        }),
        { traceId: "trace-1" },
      );

      await expect(resolution.getResult()).resolves.toEqual(order);
      await expect(resolution.getResultMetadata()).resolves.toMatchObject({
        source: { appId: "chart", instanceId: chart.instanceId },
        traceId: "trace-1",
        custom: { a: 1 },
      });
    });

    test("getResult returns nothing for a handler that returns nothing", async () => {
      const { resolution } = await raiseAt(async () => {});

      await expect(resolution.getResult()).resolves.toBeUndefined();
      await expect(resolution.getResultMetadata()).resolves.toMatchObject({
        traceId: expect.any(String),
      });
    });

    test("a returned channel carries context back to the app that raised the intent", async () => {
      const agent = createAgent();
      const chart = await connectClient(agent, CHART);
      const blotter = await connectClient(agent, BLOTTER);
      const prices = await chart.fdc3.getOrCreateChannel("prices");
      await chart.fdc3.addIntentListener("StreamPrice", async () => prices);

      const resolution = await blotter.fdc3.raiseIntent("StreamPrice", INSTRUMENT);
      const channel = await resolution.getResult();
      if (!isChannel(channel)) {
        throw new Error("Expected a channel");
      }
      const received: Array<Context> = [];
      await channel.addContextListener(null, (context) => {
        received.push(context);
      });
      await prices.broadcast({ type: "fdc3.valuation" });
      await settle();

      expect(channel).toMatchObject({ id: "prices", type: "app" });
      expect(received).toEqual([{ type: "fdc3.valuation" }]);
    });
  });
});
