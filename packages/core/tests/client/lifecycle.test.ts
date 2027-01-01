import { CloseError, OpenError } from "@finos/fdc3-standard";
import type { Context, ContextMetadata } from "@finos/fdc3-standard";
import { describe, expect, test } from "vite-plus/test";
import { NEW_INSTANCE_ID } from "../../src/index.ts";
import type { DesktopAgentOptions } from "../../src/index.ts";
import { createAgent } from "../fixtures.ts";
import { connectClient, settle } from "./harness.ts";
import type { TestClient } from "./harness.ts";

const CHART = "https://chart.example.com/app/";
const BLOTTER = "https://blotter.example.com/";
const INSTRUMENT = { type: "fdc3.instrument", id: { ticker: "AAPL" } };

/** A blotter, and a host that launches apps as reference clients, running `start` in each. */
async function setUp(
  start: (client: TestClient) => Promise<void> = async () => {},
  options?: Partial<DesktopAgentOptions>,
) {
  const agent = createAgent({
    launchApp: async (_app, launchId) => {
      await start(await connectClient(agent, CHART, launchId));
    },
    // Shorter than the client's own timeout, so that the agent's error arrives first.
    launchTimeoutMs: 100,
    ...options,
  });
  const blotter = await connectClient(agent, BLOTTER);
  return { blotter };
}

describe("launching and closing through the reference client", () => {
  test("open resolves to the new instance", async () => {
    const { blotter } = await setUp();

    const app = await blotter.fdc3.open({ appId: "chart" });

    expect(app).toEqual({ appId: "chart", instanceId: expect.any(String) });
    await expect(blotter.fdc3.findInstances({ appId: "chart" })).resolves.toEqual([app]);
    expect(blotter.errors).toEqual([]);
  });

  test("open passes a context, with its metadata, to the listener", async () => {
    const received: Array<{ context: Context; metadata: ContextMetadata | undefined }> = [];
    const { blotter } = await setUp(async ({ fdc3 }) => {
      await fdc3.addContextListener("fdc3.instrument", (context, metadata) => {
        received.push({ context, metadata });
      });
    });

    await blotter.fdc3.open({ appId: "chart" }, INSTRUMENT, { traceId: "trace-1" });
    await settle();

    expect(received).toMatchObject([
      {
        context: INSTRUMENT,
        metadata: {
          source: { appId: "blotter", instanceId: blotter.instanceId },
          traceId: "trace-1",
        },
      },
    ]);
  });

  test("open rejects for an unknown app, and when the app does not listen", async () => {
    const { blotter } = await setUp();

    await expect(blotter.fdc3.open({ appId: "nope" })).rejects.toThrow(OpenError.AppNotFound);
    await expect(blotter.fdc3.open({ appId: "chart" }, INSTRUMENT)).rejects.toThrow(
      OpenError.AppTimeout,
    );
  });

  test("raiseIntent launches a new instance when the user picks one in the resolver", async () => {
    const handled: Array<string> = [];
    const { blotter } = await setUp(async ({ fdc3, instanceId }) => {
      await fdc3.addIntentListener("ViewChart", async () => {
        handled.push(instanceId);
      });
    });
    await blotter.fdc3.raiseIntent("ViewChart", INSTRUMENT, { appId: "chart" }, true);
    blotter.intentResolver.choose = ([{ intent }]) => ({
      intent: intent.name,
      appId: { appId: "chart", instanceId: NEW_INSTANCE_ID },
    });

    const { source } = await blotter.fdc3.raiseIntent("ViewChart", INSTRUMENT, { appId: "chart" });
    await settle();

    expect(blotter.intentResolver.requests).toHaveLength(1);
    expect(handled).toEqual([expect.any(String), source.instanceId]);
    expect(handled[0]).not.toBe(handled[1]);
  });

  test("close rejects when the host cannot close the app", async () => {
    const { blotter } = await setUp();

    await expect(blotter.fdc3.close()).rejects.toThrow(CloseError.ErrorOnClose);
  });

  test("the client answers heartbeats, so it stays connected", async () => {
    const unresponsive: Array<string> = [];
    const { blotter } = await setUp(undefined, {
      heartbeatIntervalMs: 10,
      onUnresponsive: ({ appId }) => unresponsive.push(appId),
    });

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 100);
    });

    await expect(blotter.fdc3.getInfo()).resolves.toMatchObject({ fdc3Version: "3.0" });
    expect(unresponsive).toEqual([]);
  });
});
