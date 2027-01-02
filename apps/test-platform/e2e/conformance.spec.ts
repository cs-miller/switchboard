import { expect, test } from "@playwright/test";
import type { FrameLocator, Page } from "@playwright/test";

/**
 * The automated packs of the FDC3 conformance suite. Each runs in a page, and so with an
 * agent, of its own. Running all of them in one page takes about six minutes.
 */
const PACKS = [
  "fdc3.basicGetAgent",
  "fdc3.basicCL1",
  "fdc3.basicCL2",
  "fdc3.basicCL3",
  "fdc3.basicCL4",
  "fdc3.basicIL1",
  "fdc3.basicAEL1",
  "fdc3.basicAEL2",
  "fdc3.basicGI1",
  "fdc3.basicGI2",
  "fdc3.basicAC1",
  "fdc3.basicUC1",
  "fdc3.basicJC1",
  "fdc3.basicDM1",
  "fdc3.basicRI1",
  "fdc3.basicRI2",
  "fdc3.open",
  "fdc3.getInfo",
  "fdc3.getAppMetadata",
  "fdc3.appChannels",
  "fdc3.userChannels",
  "fdc3.findInstances",
  "fdc3.findIntent",
  "fdc3.findIntentsByContext",
  "fdc3.raiseIntent",
  "fdc3.raiseIntent (result)",
  "fdc3.raiseIntent (throws error)",
  "fdc3.contextMetadata",
  "fdc3.intentContextMetadata",
  "fdc3.intentListenerConflict",
  "fdc3.destructuredMethods",
];

async function openSuite(page: Page): Promise<FrameLocator> {
  await page.goto("/?directory=http://localhost:3001/directories/localhost-conformance.json");
  await page
    .getByRole("listitem")
    .filter({ hasText: "FDC3 Conformance Framework" })
    .getByRole("button", { name: "Frame" })
    .click();
  return page.frameLocator("iframe").first();
}

test("the suite has no packs that are missing here", async ({ page }) => {
  const suite = await openSuite(page);
  await expect(suite.locator("#testSuite option")).toHaveText(["All", ...PACKS]);
});

for (const pack of PACKS) {
  test(pack, async ({ page }) => {
    const suite = await openSuite(page);
    await suite.locator("#testSuite").selectOption({ label: pack });
    await suite.locator("#runButton").click();
    await expectToPass(suite);
  });
}

test.describe("manual", () => {
  // Apps H and I never listen for the intent, so picking them fails. The last two tests open
  // instances of E and F, and count on the app picked being a new one when they close them all.
  for (const { name, option } of [
    { name: "fdc3.ResolveAmbiguousIntentTarget", option: "Intent App G Open new" },
    { name: "fdc3.ResolveAmbiguousContextTarget", option: "Intent App G Open new" },
    { name: "fdc3.ResolveAmbiguousIntentTargetMultiInstance", option: "Intent App F Open new" },
    { name: "fdc3.ResolveAmbiguousContextTargetMultiInstance", option: "Intent App E Open new" },
  ]) {
    test(name, async ({ page }) => {
      const suite = await runManualTest(page, name);
      await suite
        .frameLocator('iframe[name="FDC3 Intent Resolver"]')
        .getByRole("button", { name: option })
        .first()
        .click();
      await expectToPass(suite);
    });
  }

  test("fdc3.ChannelChangedEvent", async ({ page }) => {
    const suite = await runManualTest(page, "fdc3.ChannelChangedEvent");
    const selector = suite.frameLocator('iframe[name="FDC3 Channel Selector"]');
    await selector.getByRole("button", { name: /^Change channel/ }).click();
    await selector.getByRole("button", { name: "Channel 3" }).click();
    await expectToPass(suite);
  });
});

async function runManualTest(page: Page, name: string): Promise<FrameLocator> {
  const suite = await openSuite(page);
  await expect(suite.locator('iframe[name="FDC3 Intent Resolver"]')).toBeAttached();
  await expect(
    suite.frameLocator('iframe[name="FDC3 Intent Resolver"]').locator("body[data-connected]"),
  ).toBeAttached();
  await suite.locator("#manualTests").selectOption({ label: name });
  await suite.locator("#manualTestsRunButton").click();
  return suite;
}

async function expectToPass(suite: FrameLocator): Promise<void> {
  const results = suite.locator("#mocha");
  await expect(results).toHaveAttribute("data-conformance-status", /passed|failed/, {
    timeout: 4 * 60_000,
  });
  const messages = await results.getAttribute("data-conformance-failure-messages");
  expect(JSON.parse(messages ?? "[]")).toEqual([]);
  await expect(results).toHaveAttribute("data-conformance-status", "passed");
  await expect(results).toHaveAttribute("data-conformance-passes", /^[1-9]/);
}
