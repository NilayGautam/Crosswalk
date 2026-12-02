import { z } from "zod";
import {
  CHAT_SAVED_MAX,
  chatEntrySchema,
  TEMPLATE_REQUEST_MAX,
  TEMPLATE_REQUESTS_PER_TURN,
} from "./ai";
import {
  CANVAS_NAME_MAX,
  canvasDatasetSchema,
  MAX_DATASETS_PER_REQUEST,
  positionSchema,
} from "./index";
import { planV1Schema, upgradePlan } from "./legacy";
import { acceptsRetiredProvider, planSchema } from "./plan";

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
export const CANVAS_SCHEMA_VERSION = 2;

/** A part of the work the chat could not do with any template, kept with the canvas. */
export const templateRequestSchema = z.object({
  /** What the person asked for, in their words. */
  request: z.string().min(1).max(TEMPLATE_REQUEST_MAX),
  createdAt: z.string().min(1).max(40),
});
export type TemplateRequest = z.infer<typeof templateRequestSchema>;

const canvasFields = {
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
};

/** A card's id, as the Plan names it. */
const cardId = z.string().min(1).max(64);

export const canvasFileSchema = z.object({
  schemaVersion: z.literal(CANVAS_SCHEMA_VERSION),
  ...canvasFields,
  /**
   * Where each derived card sits on the canvas. A dataset's card sits where
   * its dataset says, and a derived card with no position is placed beside
   * its source.
   */
  cardPositions: z.record(cardId, positionSchema),
});
export type CanvasFile = z.infer<typeof canvasFileSchema>;

/**
 * canvas.json as it was saved before Canvas tools, with the Plan's old
 * shape. The command still reads it, and the server converts it once with
 * `upgradeCanvas` when the canvas is opened.
 */
export const canvasFileV1Schema = z.object({
  schemaVersion: z.literal(1),
  ...canvasFields,
  plan: planV1Schema,
});
export type CanvasFileV1 = z.infer<typeof canvasFileV1Schema>;

/** Either shape of canvas.json the command can read. */
export const storedCanvasSchema = z.union([canvasFileSchema, canvasFileV1Schema]);
export type StoredCanvas = z.infer<typeof storedCanvasSchema>;

/**
 * A canvas in the shape saved now. One saved before Canvas tools has its
 * Plan converted, as `upgradePlan` describes, and its revision moved on by
 * one, since its Plan changed.
 */
export function upgradeCanvas(canvas: StoredCanvas): CanvasFile {
  if (canvas.schemaVersion === CANVAS_SCHEMA_VERSION) {
    return canvas;
  }
  const plan = upgradePlan(
    canvas.plan,
    canvas.datasets.map((dataset) => ({
      id: dataset.id,
      name: dataset.name,
      columns: dataset.columns.map((column) => column.name),
    })),
  );
  return {
    ...canvas,
    schemaVersion: CANVAS_SCHEMA_VERSION,
    plan,
    revision: canvas.revision + 1,
    cardPositions: {},
  };
}

/**
 * canvas.json as JSON Schema, which the command validates every canvas it
 * reads against. The copies in packages/contract/canvas.schema.json and in
 * the command's package are written from this by
 * `pnpm --filter @crosswalk/contract schema`.
 */
export function canvasJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(canvasFileSchema.meta({ title: "Crosswalk canvas" }), {
    override: acceptsRetiredProvider,
  });
}

/** canvas.json as it was saved before Canvas tools, for the command to read it. */
export function canvasV1JsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(canvasFileV1Schema.meta({ title: "Crosswalk canvas, version 1" }));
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
  /** A card moved: a dataset's card moves its dataset, and a derived card its position. */
  z.object({
    kind: z.literal("move"),
    cardId,
    x: canvasDatasetSchema.shape.x,
    y: canvasDatasetSchema.shape.y,
  }),
  /** A new Plan, made on `revision`. The command refuses it when its Plan has moved on. */
  z.object({ kind: z.literal("plan"), plan: planSchema, revision: z.number().int().min(0) }),
  /**
   * A finished chat turn: the message and the reply, appended to the conversation,
   * and what the reply found no template for, appended to the template requests.
   */
  z.object({
    kind: z.literal("chat"),
    entries: z.array(chatEntrySchema).min(1).max(2),
    templateRequests: z.array(templateRequestSchema).max(TEMPLATE_REQUESTS_PER_TURN).optional(),
  }),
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
