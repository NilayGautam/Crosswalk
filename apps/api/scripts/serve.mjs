// Starts the Crosswalk server on this computer, in the local Workers runtime,
// as `pnpm start` and `pnpm dev` and the end-to-end tests do.
//
//   node scripts/serve.mjs          the built web app and the API at localhost:8787
//   node scripts/serve.mjs --live   the API alone, restarted when its code changes
//
// It keeps the accounts database, and the two secrets it makes on its first
// start, in the data folder: apps/api/.data, or CROSSWALK_DATA_DIR. The
// database is brought up to the latest migration here, before the server
// starts, which is the step the deploy does for the site.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = process.env;
const live = process.argv.includes("--live");
const port = Number(env.CROSSWALK_PORT ?? 8787);
if (!Number.isInteger(port) || port <= 0) {
  console.error("CROSSWALK_PORT must be a port number.");
  process.exit(2);
}
const dataDir = resolve(env.CROSSWALK_DATA_DIR ?? join(root, ".data"));
const state = join(dataDir, "state");
mkdirSync(dataDir, { recursive: true });
// The assets folder must exist for the server to start, even before the web app is built.
mkdirSync(join(root, "..", "web", "out"), { recursive: true });

/** The secret kept in the data folder under this name, made on the first start. */
function secret(name) {
  const path = join(dataDir, name);
  if (existsSync(path)) {
    return readFileSync(path, "utf8").trim();
  }
  const made = randomBytes(32).toString("base64url");
  writeFileSync(path, `${made}\n`, { mode: 0o600 });
  return made;
}

const settings = {
  CROSSWALK_HOSTED: "false",
  CROSSWALK_PUBLIC_URL: env.CROSSWALK_PUBLIC_URL ?? `http://localhost:${port}`,
  CROSSWALK_AUTH_SECRET: env.CROSSWALK_AUTH_SECRET ?? secret("auth-secret"),
  CROSSWALK_AI_KEY_SECRET: env.CROSSWALK_AI_KEY_SECRET ?? secret("ai-key-secret"),
  // No email leaves a laptop unless it is asked to: each one is printed instead.
  CROSSWALK_RESEND_API_KEY: env.CROSSWALK_RESEND_API_KEY ?? "",
  CROSSWALK_EMAIL_FROM: env.CROSSWALK_EMAIL_FROM ?? "",
};
for (const name of [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "CROSSWALK_ANTHROPIC_BASE_URL",
  "CROSSWALK_OPENROUTER_KEY_URL",
  "CROSSWALK_MAIL_OUTBOX_URL",
]) {
  if (env[name]) {
    settings[name] = env[name];
  }
}
// The settings go in a file, not on the command line, where other programs could read the secrets.
const envFile = join(dataDir, "settings.env");
writeFileSync(
  envFile,
  Object.entries(settings)
    .map(([name, value]) => `${name}=${JSON.stringify(value)}\n`)
    .join(""),
  { mode: 0o600 },
);

const wrangler = join(root, "node_modules", ".bin", "wrangler");
const quiet = { ...env, WRANGLER_SEND_METRICS: "false", CI: "true" };

const migrated = spawnSync(
  wrangler,
  ["d1", "migrations", "apply", "crosswalk", "--local", "--persist-to", state],
  { cwd: root, env: quiet, encoding: "utf8" },
);
if (migrated.status !== 0) {
  console.error(`${migrated.stdout}${migrated.stderr}`);
  console.error("The accounts database could not be brought up to date.");
  process.exit(1);
}

if (settings.CROSSWALK_RESEND_API_KEY === "") {
  console.log(
    "Email is not set up, so each email is printed here and new accounts need no confirmation.",
  );
}
if (!settings.GOOGLE_CLIENT_ID) {
  console.log(
    "Google sign-in is off. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to turn it on.",
  );
}
console.log(`Crosswalk is starting at ${settings.CROSSWALK_PUBLIC_URL}`);

const server = spawn(
  wrangler,
  [
    "dev",
    "--port",
    String(port),
    "--ip",
    env.CROSSWALK_HOST ?? "127.0.0.1",
    "--persist-to",
    state,
    "--env-file",
    envFile,
    "--local-protocol",
    "http",
    "--show-interactive-dev-session=false",
    ...(live ? [] : ["--live-reload=false"]),
  ],
  { cwd: root, env: quiet, stdio: "inherit" },
);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.kill(signal));
}
server.on("exit", (code) => process.exit(code ?? 0));
