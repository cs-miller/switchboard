import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import type { BrowserHostOptions } from "../src/index.ts";
import { createHost, FakeAppWindow, settle } from "./fixtures.ts";

const ONE = "https://one.example.com";
const TWO = "https://two.example.com";

const disposers: Array<() => void> = [];
function start(options?: Partial<BrowserHostOptions>) {
  const started = createHost(options);
  disposers.push(() => {
    started.host.dispose();
  });
  return started;
}
afterEach(() => {
  for (const dispose of disposers.splice(0)) {
    dispose();
  }
});

/** The ids of the connected instances of an app, as another app finds them. */
async function instancesOf(appId: string, observer: Awaited<ReturnType<typeof connectTwo>>) {
  await observer.call("findInstancesRequest", { app: { appId } });
  const response = observer.inbox.at(-1);
  return response?.type === "findInstancesResponse" ? response.payload.appIdentifiers : undefined;
}
async function connectTwo({ connect }: ReturnType<typeof start>) {
  return connect(new FakeAppWindow(), TWO);
}

describe("handshake", () => {
  test("answers a hello with a port, and only to the origin it came from", () => {
    const { sayHello } = start({ channelSelectorUrl: "https://agent.example.com/channels" });
    const window = new FakeAppWindow();
    const handshake = sayHello(window, ONE);
    expect(handshake?.message).toMatchObject({
      type: "WCP3Handshake",
      meta: { connectionAttemptUuid: "attempt" },
      payload: {
        fdc3Version: "3.0",
        channelSelectorUrl: "https://agent.example.com/channels",
        intentResolverUrl: false,
      },
    });
    expect(handshake?.port).toBeInstanceOf(MessagePort);
    expect(window.received[0]?.targetOrigin).toBe(ONE);
  });

  test("ignores other messages, and pages without an origin", () => {
    const { send, sayHello } = start();
    const window = new FakeAppWindow();
    for (const data of [undefined, "hello", { type: "other" }, { type: "WCP1Hello" }]) {
      send(data, window, ONE);
    }
    sayHello(window, "null");
    expect(window.received).toEqual([]);
  });

  test("connects an app, and passes its requests to the agent", async () => {
    const { connect } = start();
    const app = await connect(new FakeAppWindow(), ONE);
    expect(app.inbox[0]).toMatchObject({
      type: "WCP5ValidateAppIdentityResponse",
      payload: { appId: "one" },
    });
    expect(await app.call("getInfoRequest", {})).toMatchObject({
      implementationMetadata: { appMetadata: { appId: "one", instanceId: app.instanceId } },
    });
  });

  test("refuses an unknown app, and ignores what it sends next", async () => {
    const { connect } = start();
    const app = await connect(new FakeAppWindow(), "https://other.example.com");
    expect(app.inbox.map(({ type }) => type)).toEqual(["WCP5ValidateAppIdentityFailedResponse"]);
    expect(await app.call("getInfoRequest", {})).toBeUndefined();
  });

  test("ignores requests sent before the identity is validated", async () => {
    const { sayHello } = start();
    const port = sayHello(new FakeAppWindow(), ONE)!.port;
    const inbox: Array<unknown> = [];
    port.addEventListener("message", ({ data }) => {
      inbox.push(data);
    });
    port.start();
    port.postMessage({ type: "getInfoRequest", meta: { requestUuid: "1" }, payload: {} });
    port.postMessage({ type: "WCP4ValidateAppIdentity" });
    await settle();
    expect(inbox).toEqual([]);
  });
});

describe("instance identity", () => {
  test("a window that reloads keeps its instanceId, even without a goodbye", async () => {
    const { connect } = start();
    const window = new FakeAppWindow();
    const { instanceId, instanceUuid } = await connect(window, ONE);
    const reloaded = await connect(window, ONE, { instanceId, instanceUuid });
    expect(reloaded.instanceId).toBe(instanceId);
  });

  test("another window that presents the same ids gets its own", async () => {
    const { connect } = start();
    const first = await connect(new FakeAppWindow(), ONE);
    const { instanceId, instanceUuid } = first;
    first.port.postMessage({ type: "WCP6Goodbye", meta: { timestamp: new Date() } });
    await settle();
    const copy = await connect(new FakeAppWindow(), ONE, { instanceId, instanceUuid });
    expect(copy.instanceId).not.toBe("");
    expect(copy.instanceId).not.toBe(instanceId);
  });

  test("an app is gone once its window shows another one", async () => {
    const started = start();
    const observer = await connectTwo(started);
    const window = new FakeAppWindow();
    await started.connect(window, ONE);
    expect(await instancesOf("one", observer)).toHaveLength(1);
    await started.connect(window, TWO);
    expect(await instancesOf("one", observer)).toEqual([]);
  });
});

describe("disconnecting", () => {
  test("a goodbye disconnects the app", async () => {
    const started = start();
    const observer = await connectTwo(started);
    const app = await started.connect(new FakeAppWindow(), ONE);
    app.port.postMessage({ type: "WCP6Goodbye", meta: { timestamp: new Date() } });
    await settle();
    expect(await instancesOf("one", observer)).toEqual([]);
  });

  test("an app that stops responding is disconnected, and its later messages ignored", async () => {
    const onUnresponsive = vi.fn();
    const onError = vi.fn();
    const { connect } = start({ heartbeatIntervalMs: 30, onUnresponsive, onError });
    const app = await connect(new FakeAppWindow(), ONE);
    await vi.waitFor(() => {
      expect(onUnresponsive).toHaveBeenCalledWith({ appId: "one", instanceId: app.instanceId });
    });
    app.port.postMessage({ type: "getInfoRequest", meta: { requestUuid: "1" }, payload: {} });
    await settle();
    expect(app.inbox.at(-1)?.type).toBe("heartbeatEvent");
    expect(onError).not.toHaveBeenCalled();
  });

  test("dispose disconnects every app and stops answering", async () => {
    const { host, connect, sayHello } = start();
    const app = await connect(new FakeAppWindow(), ONE);
    host.dispose();
    expect(await app.call("getInfoRequest", {})).toBeUndefined();
    expect(sayHello(new FakeAppWindow(), ONE)).toBeUndefined();
  });
});

describe("opening and closing", () => {
  test("open resolves to the app in the opened window", async () => {
    const opened = new FakeAppWindow();
    const openWindow = vi.fn(() => opened.proxy);
    const { connect } = start({ openWindow });
    const opener = await connect(new FakeAppWindow(), ONE);
    const response = opener.call("openRequest", { app: { appId: "two" } });
    // Another instance that happens to connect first is not the one that was opened.
    await connect(new FakeAppWindow(), TWO);
    const { instanceId } = await connect(opened, TWO);
    await response;
    expect(openWindow).toHaveBeenCalledWith(expect.objectContaining({ appId: "two" }));
    expect(opener.inbox.at(-1)).toMatchObject({
      type: "openResponse",
      payload: { appIdentifier: { appId: "two", instanceId } },
    });
  });

  test("open fails if no window opened", async () => {
    const { connect } = start({ openWindow: () => null });
    const opener = await connect(new FakeAppWindow(), ONE);
    expect(await opener.call("openRequest", { app: { appId: "two" } })).toEqual({
      error: "ErrorOnLaunch",
    });
  });

  test("an app that closes itself has its window closed and is disconnected", async () => {
    const closeWindow = vi.fn();
    const started = start({ closeWindow });
    const observer = await connectTwo(started);
    const window = new FakeAppWindow();
    const app = await started.connect(window, ONE);
    expect(await app.call("closeRequest", {})).toBeUndefined();
    expect(closeWindow).toHaveBeenCalledWith(window.proxy, {
      appId: "one",
      instanceId: app.instanceId,
    });
    expect(await instancesOf("one", observer)).toEqual([]);
  });

  test("an app whose window could not be closed stays connected", async () => {
    const { connect } = start({
      closeWindow: () => {
        throw new Error("no");
      },
    });
    const app = await connect(new FakeAppWindow(), ONE);
    expect(await app.call("closeRequest", {})).toEqual({ error: "ErrorOnClose" });
    expect(await app.call("getInfoRequest", {})).toBeDefined();
  });
});
