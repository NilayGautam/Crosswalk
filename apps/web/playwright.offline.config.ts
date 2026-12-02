import { defineConfig, devices } from "@playwright/test";

export const OFFLINE_PORT = 8877;

// The offline page, built by `pnpm build:offline`, served on its own with the
// canvas's addresses answered by each test, since the command that answers
// them for a person is not part of the page.
export default defineConfig({
  testDir: "e2e-offline",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  timeout: 60_000,
  use: { baseURL: `http://127.0.0.1:${OFFLINE_PORT}`, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "node scripts/serve-offline.mjs",
    url: `http://127.0.0.1:${OFFLINE_PORT}/canvas/`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: { OFFLINE_PORT: String(OFFLINE_PORT) },
  },
});
