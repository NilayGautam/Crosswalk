import { defineConfig } from "vitest/config";

// Every test starts its own server and embedded database, which takes a few
// seconds on a busy machine, so the limits leave room for that.
export default defineConfig({
  test: { testTimeout: 30_000, hookTimeout: 60_000 },
});
