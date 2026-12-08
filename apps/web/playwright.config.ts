import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
const PORT = 8899;
/** Where the tests' stand-in for the Anthropic API listens while a test needs it. */
export const FAKE_ANTHROPIC_PORT = 8898;
/** Where the tests' stand-in for OpenRouter listens, for the key check and the command's AI steps. */
export const FAKE_OPENROUTER_PORT = 8897;
const dataDir = join(here, "test-results", "server-data");

export const SERVER_URL = `http://localhost:${PORT}`;
/** Where the tests' stand-in for an email service listens. The server posts each email it would have sent there. */
export const OUTBOX_PORT = 8896;

// The tests run against the real thing: the built web app and the API served
// by the Worker in the local Workers runtime, with a fresh database and its
// Durable Objects on this computer, and the real command line tool.
export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  timeout: 60_000,
  use: {
    baseURL: SERVER_URL,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `rm -rf "${dataDir}" && pnpm --filter @crosswalk/api start`,
    // Ctrl+C, so the launcher stops the runtime it started with it.
    gracefulShutdown: { signal: "SIGINT", timeout: 10_000 },
    cwd: join(here, "..", ".."),
    url: `${SERVER_URL}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      CROSSWALK_PORT: String(PORT),
      CROSSWALK_DATA_DIR: dataDir,
      CROSSWALK_ANTHROPIC_BASE_URL: `http://localhost:${FAKE_ANTHROPIC_PORT}`,
      CROSSWALK_OPENROUTER_KEY_URL: `http://127.0.0.1:${FAKE_OPENROUTER_PORT}/api/v1/key`,
      CROSSWALK_MAIL_OUTBOX_URL: `http://127.0.0.1:${OUTBOX_PORT}/`,
    },
  },
});
