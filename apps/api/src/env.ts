import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { EmailSettings } from "./mail";

const API_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export interface Config {
  port: number;
  /** The address to listen on: only this computer by default, every interface in a container. */
  host: string;
  /**
   * A Postgres server to keep accounts in, when hosted. Without it the
   * embedded database in the data folder is used.
   */
  databaseUrl: string | null;
  /** Where the embedded database and the generated secret are kept. */
  dataDir: string;
  /** The address people open in a browser. Sign-in links and device codes point here. */
  publicUrl: string;
  /** Origins allowed to call the API with a session cookie. */
  trustedOrigins: string[];
  secret: string;
  /** Seals the AI keys users add. Kept out of the database on purpose. */
  aiKeySecret: string;
  google: { clientId: string; clientSecret: string } | null;
  /**
   * How email is sent, when hosted. With it, a new account must confirm its
   * address before it can log in. Without it, each email is printed to the
   * console and accounts are signed in right away.
   */
  email: EmailSettings | null;
  /**
   * A file each unsent email is added to, without an email service. Only the
   * end-to-end tests set it, to read the links the server sends.
   */
  mailOutbox: string | null;
  /**
   * Where the Anthropic API is, when not at its usual address. Only the
   * end-to-end tests set it, to point the server at a stand-in.
   */
  anthropicBaseUrl: string | null;
  /**
   * Where OpenRouter's key details are read, when not at its usual address.
   * Only the end-to-end tests set it, to point the server at a stand-in.
   */
  openrouterKeyUrl: string | null;
  /** The built web app to serve, or null when the web dev server runs separately. */
  webDist: string | null;
}

function loadOrCreateSecret(dataDir: string, name = "auth-secret"): string {
  const path = join(dataDir, name);
  if (existsSync(path)) {
    return readFileSync(path, "utf8").trim();
  }
  mkdirSync(dataDir, { recursive: true });
  const secret = randomBytes(32).toString("base64url");
  writeFileSync(path, `${secret}\n`, { mode: 0o600 });
  return secret;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.CROSSWALK_PORT ?? 8787);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error("CROSSWALK_PORT must be a port number.");
  }
  const dataDir = resolve(env.CROSSWALK_DATA_DIR ?? join(API_ROOT, ".data"));
  const serverUrl = `http://localhost:${port}`;
  const publicUrl = (env.CROSSWALK_PUBLIC_URL ?? serverUrl).replace(/\/$/, "");
  const defaultWebDist = join(API_ROOT, "..", "web", "out");
  const webDist =
    env.CROSSWALK_WEB_DIST === "none" ? null : resolve(env.CROSSWALK_WEB_DIST ?? defaultWebDist);
  const databaseUrl = env.DATABASE_URL?.trim() || null;
  const secretFrom = (variable: string, file: string): string => {
    const given = env[variable]?.trim();
    if (given) {
      return given;
    }
    if (databaseUrl !== null) {
      // A hosted server's disk does not last, so a secret made on it would be
      // lost on restart, signing everyone out and unsealing no AI key again.
      throw new Error(`${variable} must be set when DATABASE_URL is set.`);
    }
    return loadOrCreateSecret(dataDir, file);
  };
  const secret = secretFrom("CROSSWALK_AUTH_SECRET", "auth-secret");
  const aiKeySecret = secretFrom("CROSSWALK_AI_KEY_SECRET", "ai-key-secret");
  const resendApiKey = env.CROSSWALK_RESEND_API_KEY?.trim() || null;
  const emailFrom = env.CROSSWALK_EMAIL_FROM?.trim() || null;
  if (resendApiKey === null && databaseUrl !== null) {
    // Without email a hosted site could not confirm who owns an address or
    // send a forgotten password's reset link.
    throw new Error("CROSSWALK_RESEND_API_KEY must be set when DATABASE_URL is set.");
  }
  if (resendApiKey !== null && emailFrom === null) {
    throw new Error("CROSSWALK_EMAIL_FROM must be set when CROSSWALK_RESEND_API_KEY is set.");
  }
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  return {
    port,
    host: env.CROSSWALK_HOST?.trim() || "127.0.0.1",
    databaseUrl,
    dataDir,
    publicUrl,
    trustedOrigins: [...new Set([publicUrl, serverUrl])],
    secret,
    aiKeySecret,
    google: clientId && clientSecret ? { clientId, clientSecret } : null,
    email:
      resendApiKey !== null && emailFrom !== null
        ? { apiKey: resendApiKey, from: emailFrom }
        : null,
    mailOutbox: env.CROSSWALK_MAIL_OUTBOX?.trim()
      ? resolve(env.CROSSWALK_MAIL_OUTBOX.trim())
      : null,
    anthropicBaseUrl: env.CROSSWALK_ANTHROPIC_BASE_URL?.trim() || null,
    openrouterKeyUrl: onThisMachine(
      "CROSSWALK_OPENROUTER_KEY_URL",
      env.CROSSWALK_OPENROUTER_KEY_URL?.trim() || null,
    ),
    webDist: webDist !== null && existsSync(webDist) ? webDist : null,
  };
}

/**
 * A stand-in's address, taken only when it is on this machine: every saved
 * key is sent to it, so a mistyped setting must not send keys elsewhere.
 */
function onThisMachine(variable: string, value: string | null): string | null {
  if (value === null) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${variable} must be an http address on this machine.`);
  }
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (!local || (url.protocol !== "http:" && url.protocol !== "https:")) {
    throw new Error(`${variable} must be an http address on this machine.`);
  }
  return value;
}
