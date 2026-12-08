import type { D1Database, DurableObjectNamespace, Fetcher } from "@cloudflare/workers-types";
import type { EmailSettings } from "./mail";

/**
 * What the Worker is given: its database, its Durable Objects, the built web
 * app, and its settings. `wrangler.jsonc` names the first four; the settings
 * are Worker variables and secrets on the site, and `.dev.vars` on a laptop.
 */
export interface Env {
  /** Accounts, sign-in sessions, linked computers, and sealed AI keys. */
  DB: D1Database;
  /** One object per live session, named by the session. */
  SESSIONS: DurableObjectNamespace;
  /** One object per account, which knows that account's live sessions. */
  DIRECTORY: DurableObjectNamespace;
  /** The built web app. */
  ASSETS: Fetcher;
  /** "true" on the hosted site, which must be able to send email. */
  CROSSWALK_HOSTED?: string;
  CROSSWALK_PUBLIC_URL?: string;
  CROSSWALK_AUTH_SECRET?: string;
  CROSSWALK_AI_KEY_SECRET?: string;
  CROSSWALK_RESEND_API_KEY?: string;
  CROSSWALK_EMAIL_FROM?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  CROSSWALK_ANTHROPIC_BASE_URL?: string;
  CROSSWALK_OPENROUTER_KEY_URL?: string;
  CROSSWALK_MAIL_OUTBOX_URL?: string;
}

/** The settings among what a Worker is given: every one a text, or left out. */
export type Settings = {
  [Name in keyof Env as Env[Name] extends string | undefined ? Name : never]?: string;
};

export interface Config {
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
   * A stand-in on this machine that each unsent email is posted to, without
   * an email service. Only the end-to-end tests set it, to read the links the
   * server sends.
   */
  mailOutboxUrl: string | null;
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
}

/**
 * The server's settings. `origin` is the address the request came to, which
 * is the public address too unless CROSSWALK_PUBLIC_URL names another, as it
 * does on the site and when the web app's dev server forwards to this one.
 */
export function loadConfig(settings: Settings, origin: string): Config {
  const given = (name: keyof Settings): string | null => settings[name]?.trim() || null;
  const hosted = given("CROSSWALK_HOSTED") === "true";
  const publicUrl = (given("CROSSWALK_PUBLIC_URL") ?? origin).replace(/\/$/, "");
  const secretFrom = (name: keyof Settings): string => {
    const secret = given(name);
    if (secret === null) {
      // A secret made up here would differ in every copy of the Worker,
      // signing everyone out and unsealing no AI key.
      throw new Error(
        hosted
          ? `${name} must be set as a Worker secret.`
          : `${name} is not set. Start the server with pnpm start or pnpm dev, which make it.`,
      );
    }
    return secret;
  };
  const secret = secretFrom("CROSSWALK_AUTH_SECRET");
  const aiKeySecret = secretFrom("CROSSWALK_AI_KEY_SECRET");
  const resendApiKey = given("CROSSWALK_RESEND_API_KEY");
  const emailFrom = given("CROSSWALK_EMAIL_FROM");
  if (resendApiKey === null && hosted) {
    // Without email a hosted site could not confirm who owns an address or
    // send a forgotten password's reset link.
    throw new Error("CROSSWALK_RESEND_API_KEY must be set on the hosted site.");
  }
  if (resendApiKey !== null && emailFrom === null) {
    throw new Error("CROSSWALK_EMAIL_FROM must be set when CROSSWALK_RESEND_API_KEY is set.");
  }
  const clientId = given("GOOGLE_CLIENT_ID");
  const clientSecret = given("GOOGLE_CLIENT_SECRET");
  return {
    publicUrl,
    trustedOrigins: [...new Set([publicUrl, origin])],
    secret,
    aiKeySecret,
    google: clientId !== null && clientSecret !== null ? { clientId, clientSecret } : null,
    email:
      resendApiKey !== null && emailFrom !== null
        ? { apiKey: resendApiKey, from: emailFrom }
        : null,
    mailOutboxUrl: onThisMachine("CROSSWALK_MAIL_OUTBOX_URL", given("CROSSWALK_MAIL_OUTBOX_URL")),
    anthropicBaseUrl: given("CROSSWALK_ANTHROPIC_BASE_URL"),
    openrouterKeyUrl: onThisMachine(
      "CROSSWALK_OPENROUTER_KEY_URL",
      given("CROSSWALK_OPENROUTER_KEY_URL"),
    ),
  };
}

/**
 * A stand-in's address, taken only when it is on this machine: every saved
 * key, or every email, is sent to it, so a mistyped setting must not send
 * them elsewhere.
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
