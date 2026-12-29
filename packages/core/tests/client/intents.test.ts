import { ResolveError } from "@finos/fdc3-standard";
import type { Context, ContextMetadata } from "@finos/fdc3-standard";
import { describe, expect, test } from "vite-plus/test";
import { createAgent } from "../fixtures.ts";
import { connectClient } from "./harness.ts";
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
    // Results are not implemented yet, so never finish and never send one.
    return new Promise(() => {});
  });
  return received;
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
});
