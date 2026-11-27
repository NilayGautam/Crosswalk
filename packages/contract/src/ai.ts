import { z } from "zod";
import { type Plan, planSchema } from "./plan";

/**
 * AI keys and the planning chat, as the server and the web app share them.
 *
 * A user adds one key per provider on the AI keys page. The server keeps it
 * sealed and never sends it back: a browser only ever sees its last four
 * characters. In v2 only the Anthropic key is used, by the chat.
 */

/** Providers a user can add a key for. */
export const AI_PROVIDERS = ["anthropic", "openai", "typesafe"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export function isProvider(value: string): value is AiProvider {
  return (AI_PROVIDERS as readonly string[]).includes(value);
}

/** A saved key as the account page shows it. Never the key itself. */
export interface AiKeySummary {
  provider: AiProvider;
  /** The last four characters, so the user can tell keys apart. */
  last4: string;
  addedAt: string;
}

/** Shortest and longest key accepted. Real keys are far inside these bounds. */
export const KEY_MIN_LENGTH = 20;
export const KEY_MAX_LENGTH = 500;

/**
 * A key as typed or pasted: surrounding spaces are dropped, and what is left
 * must be visible ASCII with no spaces, which every provider's keys are.
 */
export const putKeyBodySchema = z.object({
  key: z
    .string()
    .transform((value) => value.trim())
    .pipe(
      z
        .string()
        .min(1, "Paste the key.")
        .min(KEY_MIN_LENGTH, "That is too short to be a key. Check that you copied all of it.")
        .max(KEY_MAX_LENGTH, "That is too long to be a key. Check that you copied only the key.")
        .regex(
          /^[\x21-\x7e]+$/,
          "A key has only letters, digits, and punctuation, with no spaces. Check what you pasted.",
        ),
    ),
});

/** What saving a key answers: the summary, and a note when the key could not be checked yet. */
export interface PutKeyResponse {
  key: AiKeySummary;
  note: string | null;
}

/** Longest message, and longest turn of history, the chat accepts. */
export const CHAT_TEXT_MAX = 8000;
/** Most turns of history sent with a message. */
export const CHAT_HISTORY_MAX = 40;

export const chatTurnSchema = z.object({
  role: z.enum(["user", "assistant"]),
  text: z.string().min(1).max(CHAT_TEXT_MAX),
});
export type ChatTurn = z.infer<typeof chatTurnSchema>;

export const chatBodySchema = z.object({
  history: z.array(chatTurnSchema).max(CHAT_HISTORY_MAX),
  message: z
    .string()
    .transform((value) => value.trim())
    .pipe(
      z
        .string()
        .min(1, "Write a message first.")
        .max(
          CHAT_TEXT_MAX,
          `Keep a message under ${CHAT_TEXT_MAX.toLocaleString("en-US")} characters.`,
        ),
    ),
  plan: planSchema,
  /** The revision the plan was saved at. The chat works only on the saved plan. */
  revision: z.number().int().min(0),
});
export type ChatBody = z.infer<typeof chatBodySchema>;

/** Why a chat could not start, beyond the sentence in `error`. */
export type ChatRefusalCode = "no_key" | "plan_moved";

/**
 * The chat answers with a server-sent event stream:
 * - `text`: `{ delta }`, a piece of the reply as it is written.
 * - `plan`: `{ plan }`, the plan after each change the AI made.
 * - `done`: the ChatDone below, last.
 * - `error`: `{ message }`, a plain sentence, last.
 */
export interface ChatDone {
  plan: Plan;
  changed: boolean;
  reply: string;
  /** True when the model declined to help with the request. */
  refused: boolean;
}
