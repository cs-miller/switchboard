import { ResolveError } from "@finos/fdc3-standard";
import { describe, expect, test } from "vite-plus/test";
import { createAgent } from "../fixtures.ts";
import { connectClient } from "./harness.ts";

const CHART = "https://chart.example.com/app/";
const BLOTTER = "https://blotter.example.com/";
const INSTRUMENT = { type: "fdc3.instrument", id: { ticker: "AAPL" } };

const handler = async (): Promise<void> => {};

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
});
