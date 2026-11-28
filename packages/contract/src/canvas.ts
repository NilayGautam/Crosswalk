import { z } from "zod";
import { CHAT_SAVED_MAX, chatEntrySchema } from "./ai";
import { CANVAS_NAME_MAX, canvasDatasetSchema, MAX_DATASETS_PER_REQUEST } from "./index";
import { planSchema } from "./plan";

/**
 * A canvas as the command saves it on the user's machine.
 *
 * Everything Crosswalk keeps about the work lives in a `crosswalk/` folder
 * at the top of the data folder, which a marker file inside it names as
 * Crosswalk's. Each canvas has a subfolder there, `crosswalk/<folder name>/`,
 * whose name is a filesystem-safe form of the canvas's name, and which holds:
 *
 * - `canvas.json`: the file below, written whole to a temporary file and
 *   renamed into place, so it is never half written.
 * - `canvas.lock`: held while a command has the canvas open, so a second
 *   command for the same canvas is refused.
 * - `runs/<YYYY-MM-DD-HHMMSS>/`: each run's output, run record, script, and
 *   log, and its `cache/` while the run is incomplete.
 * - `estimate-cache/`: the steps of the estimates since the last run.
 *
 * The server never stores any of it. It holds a canvas in memory only while
 * the canvas's command is connected, and for a short while after.
 */

/** The version of canvas.json's shape. A change to the shape bumps it. */
export const CANVAS_SCHEMA_VERSION = 1;

/** A part of the work the chat could not do with any template, kept with the canvas. */
export const templateRequestSchema = z.object({
  /** What the person asked for, in their words. */
  request: z.string().min(1).max(4000),
  createdAt: z.string().min(1).max(40),
});
export type TemplateRequest = z.infer<typeof templateRequestSchema>;

export const canvasFileSchema = z.object({
  schemaVersion: z.literal(CANVAS_SCHEMA_VERSION),
  /** The name the person gave the canvas, shown in the terminal and the browser. */
  name: z.string().min(1).max(CANVAS_NAME_MAX),
  createdAt: z.string().min(1).max(40),
  updatedAt: z.string().min(1).max(40),
  datasets: z.array(canvasDatasetSchema).max(MAX_DATASETS_PER_REQUEST),
  plan: planSchema,
  /** The Plan's revision, bumped by every saved change to it. A change made on an older one is refused. */
  revision: z.number().int().min(0),
  chat: z.array(chatEntrySchema).max(CHAT_SAVED_MAX),
  templateRequests: z.array(templateRequestSchema).max(1000),
});
export type CanvasFile = z.infer<typeof canvasFileSchema>;

/**
 * canvas.json as JSON Schema, which the command validates every canvas it
 * reads against. The copies in packages/contract/canvas.schema.json and in
 * the command's package are written from this by
 * `pnpm --filter @crosswalk/contract schema`.
 */
export function canvasJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(canvasFileSchema.meta({ title: "Crosswalk canvas" }));
}

/**
 * A change to a canvas that the server asks the command to save. The command
 * writes canvas.json and answers; only then is the change confirmed to the
 * browser.
 */
export const canvasChangeSchema = z.discriminatedUnion("kind", [
  /** A new canvas, named and sent from the browser: the command makes its folder and saves it. */
  z.object({ kind: z.literal("create"), canvas: canvasFileSchema }),
  /** The canvas's datasets as they are now, after the browser sent changed files or removed a card. */
  z.object({
    kind: z.literal("datasets"),
    datasets: z.array(canvasDatasetSchema).max(MAX_DATASETS_PER_REQUEST),
  }),
  /** A card moved. */
  z.object({
    kind: z.literal("move"),
    datasetId: z.string().min(1).max(64),
    x: canvasDatasetSchema.shape.x,
    y: canvasDatasetSchema.shape.y,
  }),
  /** A new Plan, made on `revision`. The command refuses it when its Plan has moved on. */
  z.object({ kind: z.literal("plan"), plan: planSchema, revision: z.number().int().min(0) }),
  /** A finished chat turn: the message and the reply, appended to the conversation. */
  z.object({ kind: z.literal("chat"), entries: z.array(chatEntrySchema).min(1).max(2) }),
]);
export type CanvasChange = z.infer<typeof canvasChangeSchema>;

/** What the command answers once it has saved a change, or why it could not. */
export const changeAnswerSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    /** The Plan's revision after the change. */
    revision: z.number().int().min(0),
    updatedAt: z.string().min(1).max(40),
  }),
  z.object({
    ok: z.literal(false),
    /** A plain sentence for the person. Never a cell value. */
    error: z.string().min(1).max(1000),
    /** True when the change was refused because it was made on an older revision. */
    stale: z.boolean().default(false),
  }),
]);
export type ChangeAnswer = z.infer<typeof changeAnswerSchema>;
