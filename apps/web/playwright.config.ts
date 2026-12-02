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
/** Where the server adds each email it would have sent. There is no email service in the tests. */
export const OUTBOX = join(dataDir, "outbox.jsonl");

// The tests run against the real thing: the built web app served by the API
// server with a fresh database, and the real command line tool.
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
    cwd: join(here, "..", ".."),
    url: `${SERVER_URL}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      CROSSWALK_PORT: String(PORT),
      CROSSWALK_DATA_DIR: dataDir,
      CROSSWALK_WEB_DIST: join(here, "out"),
      CROSSWALK_ANTHROPIC_BASE_URL: `http://localhost:${FAKE_ANTHROPIC_PORT}`,
      CROSSWALK_OPENROUTER_KEY_URL: `http://127.0.0.1:${FAKE_OPENROUTER_PORT}/api/v1/key`,
      CROSSWALK_MAIL_OUTBOX: OUTBOX,
    },
  },
});
