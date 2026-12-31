import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { DesktopAgentOptions } from "../src/index.ts";
import { apps, connectApp, createAgent } from "./fixtures.ts";

const CHART = "https://chart.example.com/app/";
const BLOTTER = "https://blotter.example.com/";
const INSTRUMENT = { type: "fdc3.instrument", id: { ticker: "AAPL" } };

type App = ReturnType<typeof connectApp>;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/** A blotter that opens apps, and a host that records what it is asked to launch. */
function setUp(options?: Partial<DesktopAgentOptions>) {
  const launches: Array<{ appId: string; launchId: string }> = [];
  const agent = createAgent({
    launchApp: ({ appId }, launchId) => {
      launches.push({ appId, launchId });
    },
    ...options,
  });
  const blotter = connectApp(agent, BLOTTER);
  /** Connects the app launched last, as its window does once it has loaded. */
  const connectLaunched = (url = CHART, previous?: Parameters<typeof connectApp>[2]) =>
    connectApp(agent, url, previous, launches.at(-1)!.launchId);
  return { agent, blotter, launches, connectLaunched };
}

async function open(
  app: App,
  payload: { app?: unknown; context?: unknown; metadata?: unknown } = {},
) {
  return app.callUnchecked("openRequest", { app: { appId: "chart" }, ...payload });
}

async function listen(app: App, contextType: string | null, channelId: string | null = null) {
  await app.call({ type: "addContextListenerRequest", payload: { channelId, contextType } });
}

function opened({ appId, instanceId }: App) {
  return { appIdentifier: { appId, instanceId } };
}

describe("open", () => {
  test("launches the app and answers once it has connected", async () => {
    const { blotter, launches, connectLaunched } = setUp();

    const response = open(blotter);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(launches).toMatchObject([{ appId: "chart" }]);
    expect(blotter.received("openResponse")).toEqual([]);
    const chart = connectLaunched();

    expect(await response).toEqual(opened(chart));
    expect(vi.getTimerCount()).toBe(0);
  });

  test("delivers the context to the first listener that takes it", async () => {
    let time = 1;
    const { blotter, connectLaunched } = setUp({ now: () => new Date(time) });

    const response = open(blotter, { context: INSTRUMENT, metadata: { traceId: "trace-1" } });
    time = 2;
    const chart = connectLaunched();
    await listen(chart, "fdc3.contact");
    await listen(chart, null, "fdc3.channel.1");
    expect(blotter.received("openResponse")).toEqual([]);
    await listen(chart, "fdc3.instrument");

    expect(await response).toEqual(opened(chart));
    await listen(chart, null);
    expect(chart.received("broadcastEvent")).toEqual([
      {
        type: "broadcastEvent",
        meta: { eventUuid: expect.any(String), timestamp: new Date(2) },
        payload: {
          channelId: null,
          context: INSTRUMENT,
          metadata: {
            source: { appId: "blotter", instanceId: blotter.instanceId },
            timestamp: new Date(1),
            traceId: "trace-1",
          },
        },
      },
    ]);
    expect(chart.inbox.map(({ type }) => type).slice(-3)).toEqual([
      "addContextListenerResponse",
      "broadcastEvent",
      "addContextListenerResponse",
    ]);
  });

  test("tells apart two launches of the same app, and an instance it did not launch", async () => {
    const { agent, blotter, launches } = setUp();

    const first = open(blotter);
    const second = open(blotter);
    connectApp(agent, CHART);
    const secondChart = connectApp(agent, CHART, undefined, launches[1].launchId);
    const firstChart = connectApp(agent, CHART, undefined, launches[0].launchId);

    expect(await first).toEqual(opened(firstChart));
    expect(await second).toEqual(opened(secondChart));
  });

  test("gives a launched app its own instanceId, whatever it presents", async () => {
    const { agent, blotter, connectLaunched } = setUp();
    const old = connectApp(agent, CHART);
    agent.disconnect(old.instanceId);

    const response = open(blotter);
    const chart = connectLaunched(CHART, old);

    expect(chart.instanceId).not.toBe(old.instanceId);
    expect(await response).toEqual(opened(chart));
  });

  test("keeps waiting while another app, such as a login page, is in the window", async () => {
    const { blotter, connectLaunched } = setUp();

    const response = open(blotter);
    connectLaunched(BLOTTER);
    const chart = connectLaunched();

    expect(await response).toEqual(opened(chart));
  });

  test("connects a launched app as itself when another record has the same URL", async () => {
    const { blotter, connectLaunched } = setUp({
      apps: [...apps, { ...apps[0], appId: "chart-2" }],
    });

    const response = open(blotter, { app: { appId: "chart-2" } });
    const chart = connectLaunched();

    expect(chart.appId).toBe("chart-2");
    expect(await response).toEqual(opened(chart));
  });

  describe("fails", () => {
    test.each([
      [{ app: "chart" }, "InvalidArguments"],
      [{ app: { appId: "nope" } }, "AppNotFound"],
      [{ context: { id: {} } }, "MalformedContext"],
    ])("for the payload %j", async (payload, error) => {
      const { blotter, launches } = setUp();

      expect(await open(blotter, payload)).toEqual({ error });
      expect(launches).toEqual([]);
    });

    test("with ResolverUnavailable when the host cannot launch apps", async () => {
      const { blotter } = setUp({ launchApp: undefined });

      expect(await open(blotter)).toEqual({ error: "ResolverUnavailable" });
    });

    test.each([
      [
        "throws",
        () => {
          throw new Error("Blocked");
        },
      ],
      [
        "rejects",
        async () => {
          throw new Error("Blocked");
        },
      ],
    ])("with ErrorOnLaunch when the launcher %s", async (_, launchApp) => {
      const { blotter } = setUp({ launchApp });

      expect(await open(blotter)).toEqual({ error: "ErrorOnLaunch" });
      expect(vi.getTimerCount()).toBe(0);
    });

    test("with ErrorOnLaunch when the app goes away before it listens", async () => {
      const { agent, blotter, connectLaunched } = setUp();

      const response = open(blotter, { context: INSTRUMENT });
      agent.disconnect(connectLaunched().instanceId);

      expect(await response).toEqual({ error: "ErrorOnLaunch" });
    });

    test("with ApiTimeout when the app does not connect, which it may still do later", async () => {
      const { blotter, connectLaunched } = setUp({ launchTimeoutMs: 20_000 });

      const response = open(blotter, { context: INSTRUMENT });
      await vi.advanceTimersByTimeAsync(20_000);

      expect(await response).toEqual({ error: "ApiTimeout" });
      const chart = connectLaunched();
      await listen(chart, null);
      expect(chart.received("broadcastEvent")).toEqual([]);
    });

    test("with AppTimeout when the app connects but does not listen", async () => {
      const { blotter, connectLaunched } = setUp();

      const response = open(blotter, { context: INSTRUMENT });
      const chart = connectLaunched();
      await listen(chart, "fdc3.contact");
      await vi.advanceTimersByTimeAsync(15_000);

      expect(await response).toEqual({ error: "AppTimeout" });
    });
  });

  test("still delivers the context when the app that asked has gone", async () => {
    const { agent, blotter, connectLaunched } = setUp();

    const response = open(blotter, { context: INSTRUMENT });
    agent.disconnect(blotter.instanceId);
    const chart = connectLaunched();
    await listen(chart, null);

    await expect(response).rejects.toThrow("No response");
    expect(chart.received("broadcastEvent")).toHaveLength(1);
  });
});

describe("close", () => {
  test("closes the calling app and disconnects it, without a response", async () => {
    const closeApp = vi.fn<NonNullable<DesktopAgentOptions["closeApp"]>>();
    const { agent, blotter } = setUp({ closeApp });
    const chart = connectApp(agent, CHART);

    await expect(chart.call({ type: "closeRequest", payload: {} })).rejects.toThrow("No response");

    const { appId, instanceId } = chart;
    expect(closeApp.mock.calls).toEqual([[{ appId, instanceId }]]);
    const instances = await blotter.call({
      type: "findInstancesRequest",
      payload: { app: { appId: "chart" } },
    });
    expect(instances.payload).toEqual({ appIdentifiers: [] });
  });

  test.each([
    ["cannot close apps", undefined],
    [
      "fails to",
      async () => {
        throw new Error("Not allowed");
      },
    ],
  ])("fails with ErrorOnClose when the host %s, and the app stays", async (_, closeApp) => {
    const { blotter } = setUp({ closeApp });

    expect(await blotter.callUnchecked("closeRequest", {})).toEqual({ error: "ErrorOnClose" });
    const info = await blotter.call({ type: "getInfoRequest", payload: {} });
    expect(info.type).toBe("getInfoResponse");
  });
});
