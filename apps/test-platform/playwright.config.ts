import { defineConfig } from "@playwright/test";

const isCI = process.env["CI"] !== undefined;

/** Starts a workspace package's dev server, unless one is already running on its port. */
function server(packageName: string, url: string) {
  return {
    command: `pnpm --filter ${packageName} run dev`,
    url,
    reuseExistingServer: !isCI,
  };
}

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: isCI,
  // The conformance tests mostly wait, so more of them can run at once than there are CPUs.
  workers: 6,
  reporter: "list",
  use: { baseURL: "http://localhost:4000" },
  projects: [
    { name: "platform", testMatch: "platform.spec.ts" },
    { name: "conformance", testMatch: "conformance.spec.ts", timeout: 5 * 60_000 },
  ],
  webServer: [
    server("test-platform", "http://localhost:4000"),
    server("test-app", "http://localhost:4001"),
    server("conformance-suite", "http://localhost:3001/apps/app/"),
  ],
});
