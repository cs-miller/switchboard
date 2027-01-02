import { expect, test } from "@playwright/test";
import type { FrameLocator, Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

/** Opens an app from the platform's list and waits until it has connected. */
async function openApp(page: Page, title: string): Promise<FrameLocator> {
  await appItem(page, title).getByRole("button", { name: "Frame" }).click();
  return connected(page.frameLocator(`iframe[title="${title}"]`).last());
}

async function connected(app: FrameLocator): Promise<FrameLocator> {
  await expect(app.getByText("Ready", { exact: true })).toBeVisible();
  return app;
}

function appItem(page: Page, title: string) {
  return page.getByRole("listitem").filter({ hasText: title });
}

test("apps in frames share context over a user channel", async ({ page }) => {
  const blotter = await openApp(page, "Blotter");
  const news = await openApp(page, "News");
  for (const app of [blotter, news]) {
    await app.getByRole("combobox").selectOption("Channel 1");
    await expect(app.getByText("Joined fdc3.channel.1")).toBeVisible();
  }
  await blotter.getByRole("textbox").fill("MSFT");
  await blotter.getByRole("button", { name: "Broadcast" }).click();
  await expect(news.getByText("Received context: fdc3.instrument MSFT")).toBeVisible();
});

test("an app opens another one with a context", async ({ page }) => {
  const blotter = await openApp(page, "Blotter");
  await blotter.getByRole("button", { name: "Open chart" }).click();
  const chart = await connected(page.frameLocator('iframe[title="Chart"]'));
  await expect(chart.getByText("Received context: fdc3.instrument AAPL")).toBeVisible();
  const instanceId = await chart.locator("#instance").textContent();
  await expect(blotter.getByText(`Open chart: ${instanceId}`)).toBeVisible();
});

test("an app in its own window connects, and is gone once the window closes", async ({ page }) => {
  const popup = page.waitForEvent("popup");
  await appItem(page, "Chart").getByRole("button", { name: "Window" }).click();
  const window = await popup;
  await expect(window.getByText("Ready", { exact: true })).toBeVisible();
  await expect(window.getByRole("heading")).toHaveText("Chart");

  const blotter = await openApp(page, "Blotter");
  await expect(blotter.getByRole("heading")).toHaveText("Blotter");
  expect(await instancesOf(page, "chart")).toHaveLength(1);
  await window.close();
  await expect.poll(async () => instancesOf(page, "chart")).toEqual([]);
});

test("an app keeps its instance id when it reloads", async ({ page }) => {
  const chart = await openApp(page, "Chart");
  const before = await chart.locator("#instance").textContent();
  await frameOf(page, "chart").evaluate(() => {
    document.querySelector("#log")!.textContent = "";
    location.reload();
  });
  await connected(chart);
  await expect(chart.locator("#instance")).toHaveText(before!);
});

test("an app is gone when it closes itself or its frame is closed", async ({ page }) => {
  await openApp(page, "Blotter");
  const chart = await openApp(page, "Chart");
  await openApp(page, "Chart");
  expect(await instancesOf(page, "chart")).toHaveLength(2);

  await page
    .locator("section")
    .filter({ hasText: "Chart" })
    .last()
    .getByRole("button", { name: "Close" })
    .click();
  await expect.poll(async () => instancesOf(page, "chart")).toHaveLength(1);

  await chart.getByRole("button", { name: "Close" }).click();
  await expect(page.locator("section")).toHaveCount(1);
  await expect.poll(async () => instancesOf(page, "chart")).toEqual([]);
});

/** The connected instances of an app, as the Blotter finds them through the FDC3 API. */
async function instancesOf(page: Page, appId: string) {
  return frameOf(page, "blotter").evaluate(
    async (id) => window.fdc3!.findInstances({ appId: id }),
    appId,
  );
}

function frameOf(page: Page, appId: string) {
  return page.frames().find((frame) => frame.url().includes(`app=${appId}`))!;
}
