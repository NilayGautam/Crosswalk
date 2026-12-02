import { z } from "zod";
import type { Plan } from "./plan";

/**
 * AI keys and the planning chat, as the server, the web app, and the command share them.
 *
 * A user adds one key per provider on the AI keys page. The server keeps it
 * sealed and never sends it back: a browser only ever sees its last four
 * characters. In v2 only the Anthropic key is used, by the chat.
 */

/** Providers a user can add a key for. */
export const AI_PROVIDERS = ["anthropic", "openai", "openrouter"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export function isProvider(value: string): value is AiProvider {
  return (AI_PROVIDERS as readonly string[]).includes(value);
}

/** A saved key as the account page shows it. Never the key itself. */
export interface AiKeySummary {
  provider: AiProvider;
  /** The last four characters, so the user can tell keys apart. */
  last4: string;
  /**
   * The Anthropic workspace a key that belongs to the whole organization is
   * used in, or null. It is not a secret, so it is shown whole.
   */
  workspaceId: string | null;
  addedAt: string;
}

/** An Anthropic workspace ID as the Claude Console shows it. */
export const WORKSPACE_ID_PATTERN = /^wrkspc_[A-Za-z0-9]+$/;
export const WORKSPACE_ID_MAX_LENGTH = 100;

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
  /**
   * The workspace to use a key in that belongs to the whole Anthropic
   * organization. Left out, or left empty, for a key made inside a workspace.
   */
  workspaceId: z
    .string()
    .optional()
    .transform((value) => value?.trim() ?? "")
    .pipe(
      z
        .string()
        .max(WORKSPACE_ID_MAX_LENGTH, "That is too long to be a workspace ID.")
        .refine(
          (value) => value === "" || WORKSPACE_ID_PATTERN.test(value),
          "A workspace ID starts with wrkspc_ followed by letters and digits. Copy it from the workspace's settings in the Claude Console.",
        ),
    )
    .transform((value) => (value === "" ? null : value)),
});

/** Why a key was refused, beyond the sentence in `error`. */
export type KeyRefusalCode = "workspace_required";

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

/** Longest reply kept in a canvas's chat. */
export const CHAT_REPLY_MAX = 100_000;
/** Most messages a canvas keeps in its chat. */
export const CHAT_SAVED_MAX = 10_000;

/**
 * One message of a canvas's conversation, as the command saves it in
 * canvas.json and the chat panel shows it.
 */
/** The longest template request kept, and how many one chat turn can record. */
export const TEMPLATE_REQUEST_MAX = 4000;
export const TEMPLATE_REQUESTS_PER_TURN = 5;

export const chatEntrySchema = z.object({
  role: z.enum(["user", "assistant"]),
  text: z.string().max(CHAT_REPLY_MAX),
  /** The model declined to help with the message before it. */
  refused: z.boolean().optional(),
  /** The reply stopped before it finished: the person stopped it, or it broke off. */
  stopped: z.boolean().optional(),
  /** How many proposed parts a reply that stopped had added by then. They stay dashed on the canvas. */
  proposed: z.number().int().min(0).max(100_000).optional(),
  /**
   * Parts of the message no template can do yet, in the person's words. The
   * reply says so, and each is kept in the canvas's template requests.
   */
  requested: z
    .array(z.string().min(1).max(TEMPLATE_REQUEST_MAX))
    .max(TEMPLATE_REQUESTS_PER_TURN)
    .optional(),
});
export type ChatEntry = z.infer<typeof chatEntrySchema>;

/**
 * The turns sent with a new message: each message that got a full reply, with
 * that reply, newest last. A declined or failed exchange is left out, so the
 * model sees only the conversation that worked.
 */
export function historyFor(entries: readonly ChatEntry[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  entries.forEach((entry, index) => {
    const reply = entries[index + 1];
    if (
      entry.role === "user" &&
      reply?.role === "assistant" &&
      reply.refused !== true &&
      entry.text.trim() !== "" &&
      reply.text.trim() !== ""
    ) {
      turns.push(
        { role: "user", text: entry.text.slice(0, CHAT_TEXT_MAX) },
        { role: "assistant", text: reply.text.slice(0, CHAT_TEXT_MAX) },
      );
    }
  });
  // The limit is even, so the newest turns are whole exchanges that start with the person.
  return turns.slice(-CHAT_HISTORY_MAX);
}

/**
 * A message for the chat. The history is not sent: the server holds the
 * conversation the command saved, and sends the model its last turns.
 */
export const chatBodySchema = z.object({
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
  /** The revision the browser's plan was saved at. The chat works only on the plan the server saved at it. */
  revision: z.number().int().min(0),
});
export type ChatBody = z.infer<typeof chatBodySchema>;

/** Why a chat could not start, beyond the sentence in `error`. */
export type ChatRefusalCode = "no_key" | "plan_moved" | "disconnected";

/**
 * The chat answers with a server-sent event stream:
 * - `text`: `{ delta }`, a piece of the reply as it is written.
 * - `plan`: `{ plan }`, the plan after each change the AI made.
 * - `done`: the ChatDone below, last.
 * - `error`: `{ message }`, a plain sentence, last.
 *
 * When the reply ends, the server sends the turn to the command, which saves
 * it in the canvas's chat: the message and the reply, or, for a reply that
 * stopped after it wrote or proposed something, what it had by then.
 */
export interface ChatDone {
  plan: Plan;
  changed: boolean;
  reply: string;
  /** True when the model declined to help with the request. */
  refused: boolean;
  /** Parts of the request no template can do yet, recorded as template requests. */
  requested: string[];
}

/**
 * A request to write a matcher's instructions from a link's note. The server
 * reads the note and the columns from the canvas it holds, never from the
 * browser, so the instructions are written from what the plan says.
 */
export const matchInstructionsBodySchema = z.object({
  linkId: z.string().min(1).max(100),
  /** The matcher the instructions are for; the server decides from its tier who reads them. */
  provider: z.string().min(1).max(50),
  model: z.string().min(1).max(200),
  /** The revision the browser's plan was saved at, as the chat asks it. */
  revision: z.number().int().min(0),
});
export type MatchInstructionsBody = z.infer<typeof matchInstructionsBodySchema>;

/** What `POST /sessions/:id/match-instructions` answers; the browser saves it in the plan. */
export interface MatchInstructionsAnswer {
  written: import("./plan").WrittenMatch;
}
