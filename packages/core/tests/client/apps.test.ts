import { ResolveError } from "@finos/fdc3-standard";
import { describe, expect, test } from "vite-plus/test";
import { FDC3_VERSION } from "../../src/index.ts";
import { createAgent } from "../fixtures.ts";
import { connectClient, settle } from "./harness.ts";

const CHART = "https://chart.example.com/app/";
const BLOTTER = "https://blotter.example.com/";

describe("through the reference client", () => {
  test("getInfo describes the agent and the calling app", async () => {
    const { fdc3, instanceId, errors } = await connectClient(createAgent(), CHART);

    const info = await fdc3.getInfo();

    expect(info).toMatchObject({
      fdc3Version: FDC3_VERSION,
      provider: "switchboard",
      providerVersion: "0.0.0",
      optionalFeatures: { UserChannelMembershipAPIs: true, DesktopAgentBridging: false },
      appMetadata: { appId: "chart", instanceId, title: "Chart", version: "1.2.0" },
    });
    expect(errors).toEqual([]);
  });

  test("getAppMetadata returns directory metadata, and rejects for an unknown app", async () => {
    const { fdc3 } = await connectClient(createAgent(), CHART);

    await expect(fdc3.getAppMetadata({ appId: "blotter" })).resolves.toMatchObject({
      appId: "blotter",
      title: "Blotter",
    });
    await expect(fdc3.getAppMetadata({ appId: "nope" })).rejects.toThrow(
      ResolveError.TargetAppUnavailable,
    );
  });

  test("findInstances lists connected instances, and forgets one that disconnects", async () => {
    const agent = createAgent();
    const blotter = await connectClient(agent, BLOTTER);
    const first = await connectClient(agent, CHART);
    const second = await connectClient(agent, CHART);

    const before = await blotter.fdc3.findInstances({ appId: "chart" });
    expect(new Set(before.map(({ instanceId }) => instanceId))).toEqual(
      new Set([first.instanceId, second.instanceId]),
    );

    await first.disconnect();
    await settle();

    await expect(blotter.fdc3.findInstances({ appId: "chart" })).resolves.toEqual([
      { appId: "chart", instanceId: second.instanceId },
    ]);
  });
});
