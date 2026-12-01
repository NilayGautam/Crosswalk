import { z } from "zod";

/** The client id the CLI presents in the device authorization flow. */
export const CLI_CLIENT_ID = "crosswalk-cli";

export const COLUMN_TYPES = [
  "text",
  "integer",
  "number",
  "boolean",
  "date",
  "datetime",
  "empty",
] as const;
export type ColumnType = (typeof COLUMN_TYPES)[number];

export const DATASET_FORMATS = ["csv", "tsv", "xlsx", "xls", "parquet", "dta"] as const;
export type DatasetFormat = (typeof DATASET_FORMATS)[number];

export const MAX_COLUMNS = 5000;
export const MAX_DATASETS_PER_REQUEST = 500;
/** Row counts are stored as 32-bit integers. */
export const MAX_ROW_COUNT = 2_147_483_647;

/**
 * Text the database can store. Postgres refuses a NUL character, so it is
 * refused here first, with a message instead of a server error.
 */
function text(max: number, min = 0) {
  return z
    .string()
    .min(min)
    .max(max)
    .refine((value) => !value.includes("\u0000"), "must not contain a NUL character");
}

/**
 * What the CLI reports about one column. It describes the column's form and
 * never carries a cell value.
 */
export const columnProfileSchema = z.object({
  name: text(500),
  type: z.enum(COLUMN_TYPES),
  /** Share of profiled rows where the cell is empty, from 0 to 1. */
  nullRate: z.number().min(0).max(1),
  /** Number of different non-empty values among the profiled rows. */
  distinctCount: z.number().int().min(0),
  /** Distinct non-empty values divided by non-empty rows, from 0 to 1. */
  uniqueRate: z.number().min(0).max(1),
  /** A description of what values look like, for example "6 digits". */
  shape: text(200),
});
export type ColumnProfile = z.infer<typeof columnProfileSchema>;

/**
 * Which row of a CSV, TSV, or Excel table holds its column names, when the
 * person said so in the terminal. `row` counts from 1, as the file numbers
 * its rows, and the rows above it are skipped: they are not read, counted, or
 * sent. `none` says the table has no column names, so its columns are named
 * by position, column_1, column_2, and so on. Left out, the first row holds them.
 */
export const datasetHeaderSchema = z.union([
  z.strictObject({ row: z.number().int().min(1).max(MAX_ROW_COUNT) }),
  z.strictObject({ none: z.literal(true) }),
]);
export type DatasetHeader = z.infer<typeof datasetHeaderSchema>;

export const datasetCardSchema = z.object({
  /** Stable identity inside a data folder: the relative path, plus the sheet for workbooks. */
  key: text(1000, 1),
  /** The name shown on the card. */
  name: text(500, 1),
  /** Path relative to the linked folder. */
  path: text(1000, 1),
  sheet: text(500).nullable(),
  format: z.enum(DATASET_FORMATS),
  rowCount: z.number().int().min(0).max(MAX_ROW_COUNT),
  /** How many rows the column profiles were computed from. */
  profiledRows: z.number().int().min(0).max(MAX_ROW_COUNT),
  columns: z.array(columnProfileSchema).max(MAX_COLUMNS),
  /** How the file is read when the person chose its header row; left out for the first row. */
  header: datasetHeaderSchema.optional(),
});
export type DatasetCard = z.infer<typeof datasetCardSchema>;

export const positionSchema = z.object({
  x: z.number().finite().min(-1_000_000).max(1_000_000),
  y: z.number().finite().min(-1_000_000).max(1_000_000),
});
export type Position = z.infer<typeof positionSchema>;

/** The longest a canvas's name can be. */
export const CANVAS_NAME_MAX = 80;

/**
 * A canvas's name as a person types it: trimmed, and something a file can
 * hold. Names are unique within a data folder, ignoring case.
 */
export const canvasNameSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(
    z
      .string()
      .min(1, "Give the canvas a name.")
      .max(CANVAS_NAME_MAX, `Keep the name under ${CANVAS_NAME_MAX} characters.`)
      .refine(
        // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
        (value) => !/[\u0000-\u001f\u007f]/.test(value),
        "The name holds a character that cannot be stored.",
      ),
  );

/** Whether two canvas names are the same name, as the folder tells them apart. */
export function sameCanvasName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * A name for a new canvas that none of the folder's canvases has: the
 * folder's own name, or that name with a number after it.
 */
export function suggestCanvasName(folderName: string, taken: readonly string[]): string {
  const base =
    folderName
      .trim()
      .slice(0, CANVAS_NAME_MAX - 4)
      .trim() || "Canvas";
  const free = (name: string) => !taken.some((other) => sameCanvasName(other, name));
  if (free(base)) {
    return base;
  }
  for (let number = 2; ; number += 1) {
    const name = `${base} ${number}`;
    if (free(name)) {
      return name;
    }
  }
}

/**
 * A dataset on a canvas, as the command saves it in canvas.json and the
 * canvas draws it: the card the command sent, where it sits, and whether it
 * is confidential.
 */
export const canvasDatasetSchema = datasetCardSchema.extend({
  id: z.string().min(1).max(64),
  x: positionSchema.shape.x,
  y: positionSchema.shape.y,
  /** Marked confidential when it was sent: none of its values is ever sent to an AI provider. */
  confidential: z.boolean(),
  /** When the card last came from the folder. An estimate asked for before then is out of date. */
  updatedAt: z.string().min(1).max(40),
});
export type Dataset = z.infer<typeof canvasDatasetSchema>;

export interface PublicConfig {
  googleSignIn: boolean;
  /** Whether a new account must confirm its email before it can log in. */
  emailVerification: boolean;
  /** The address of the web app. */
  publicUrl: string;
}

export * from "./ai-steps";
export * from "./audit";
export * from "./cards";
export * from "./formula";
export * from "./layout";
export * from "./legacy";
export * from "./plan";
