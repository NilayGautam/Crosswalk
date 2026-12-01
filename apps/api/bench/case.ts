import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import type { ChatDataset } from "../src/ai/plan-editor";

/**
 * A bench case: made-up CSV files beside a case.json that holds the request
 * in plain words, its known answer, and scripted replies for the replay. See
 * README.md in this folder for the format and the rules that keep it honest.
 */

const fileAnswerSchema = z.object({
  /** The columns of the expected file, for reading the answer; matching ignores names and order. */
  columns: z.array(z.string()).min(1),
  rows: z.array(z.array(z.string())),
  /**
   * The file holds yes/no columns, written here as true and false: a made
   * column written wholly as 1 and 0, or yes and no, reads the same.
   */
  flags: z.boolean().optional(),
});
export type FileAnswer = z.infer<typeof fileAnswerSchema>;

const answerSchema = z.object({
  /**
   * The parts a right reply proposes, each a matcher over a part as the
   * scorer describes it (see score.ts): { part: "link" | "step" | "card" | "mark", ... }.
   */
  parts: z.array(z.record(z.string(), z.unknown())),
  /**
   * When the request leaves something open that changes the file: words
   * the reply must name, and kinds of part it must not propose until answered.
   */
  ask: z
    .object({
      /** Each choice the question must name; "a|b" takes either word. */
      names: z.array(z.string().min(1)).min(1),
      /**
       * Single words only a question asking for a choice uses, such as
       * "which|either": one must be a whole word of the question's own
       * sentence when a choice is named only in the list beside it.
       */
      choice: z.string().min(1).optional(),
      withhold: z.array(z.string()),
    })
    .nullable(),
  /** Kinds of part a right reply may also propose, such as "link" before a Bring over. */
  allow: z.array(z.string()).default([]),
  /** The files a right reply makes, row for row; empty when rows cannot be known ahead. */
  files: z.array(fileAnswerSchema),
});
export type Answer = z.infer<typeof answerSchema>;

const callSchema = z.object({ name: z.string(), input: z.record(z.string(), z.unknown()) });
export type ScriptedCall = z.infer<typeof callSchema>;

export const scoreSchema = z.object({
  valid: z.boolean(),
  tool: z.boolean(),
  asked: z.boolean().nullable(),
  rows: z.boolean().nullable(),
  unrequested: z.number().int().min(0),
});
export type Score = z.infer<typeof scoreSchema>;

const replaySchema = z.object({
  name: z.string(),
  /** Where the reply comes from, such as an earlier test of the chat. */
  source: z.string(),
  /**
   * The model's tool calls, one list per model turn. A later turn may name
   * what an earlier call proposed: {{3}} is the id call 3 (counting from 1)
   * answered with, and {{3:cases}} the id of the column named cases it made.
   */
  turns: z.array(z.array(callSchema)),
  reply: z.string(),
  /** The score this scripted reply must get, so the scorer and the checks are tested too. */
  expect: scoreSchema,
  /** The template requests the chat must record for this reply, when it records any. */
  requested: z.array(z.string()).default([]),
});
export type Replay = z.infer<typeof replaySchema>;

const caseFileSchema = z.object({
  about: z.string(),
  request: z.string().min(1),
  datasets: z
    .array(
      z.object({
        id: z.string(),
        /** A file directly in the case's folder: a name, never a path. */
        file: z.string().regex(/^(?!\.\.?$)[^/\\]+$/),
        /** Each column's type and what its values look like, as the command's profile would say. */
        columns: z.record(z.string(), z.object({ type: z.string(), shape: z.string() })),
      }),
    )
    .min(1),
  answer: answerSchema,
  replays: z.array(replaySchema).default([]),
});

export interface BenchCase {
  id: string;
  folder: string;
  about: string;
  request: string;
  datasets: ChatDataset[];
  answer: Answer;
  replays: Replay[];
  /** Each dataset's file, by dataset id, for the runner. */
  files: Map<string, string>;
}

/** The cells of a CSV file: quoted fields may hold commas, quotes written twice, and line feeds. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index++;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") {
        index++;
      }
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/**
 * A case's own plain file, read only after checking it is one: a case
 * folder kept outside the project cannot lead the bench to read elsewhere.
 */
function readOwn(folder: string, name: string): string {
  const path = join(folder, name);
  if (!lstatSync(path).isFile()) {
    throw new Error(`${path} is not a plain file, so the bench does not read it.`);
  }
  return readFileSync(path, "utf8");
}

/** A dataset as the chat sees it: names and profiles from the case, counts from the file. */
function profile(
  folder: string,
  item: z.infer<typeof caseFileSchema>["datasets"][number],
): ChatDataset {
  const [header = [], ...rows] = parseCsv(readOwn(folder, item.file));
  const described = Object.keys(item.columns);
  if (header.join(",") !== described.join(",")) {
    throw new Error(
      `${folder}: ${item.file} has the columns ${header.join(", ")}, but case.json describes ${described.join(", ")}.`,
    );
  }
  return {
    id: item.id,
    name: item.file,
    path: item.file,
    rowCount: rows.length,
    confidential: false,
    columns: header.map((name, index) => {
      const cells = rows.map((cells) => cells[index] ?? "");
      const filled = cells.filter((cell) => cell !== "");
      const about = item.columns[name] ?? { type: "text", shape: "text" };
      return {
        name,
        type: about.type,
        shape: about.shape,
        nullRate: rows.length === 0 ? 0 : (rows.length - filled.length) / rows.length,
        uniqueRate: filled.length === 0 ? 0 : new Set(filled).size / filled.length,
      };
    }),
  };
}

export function loadCase(folder: string, id: string): BenchCase {
  const parsed = caseFileSchema.parse(JSON.parse(readOwn(folder, "case.json")));
  return {
    id,
    folder,
    about: parsed.about,
    request: parsed.request,
    datasets: parsed.datasets.map((item) => profile(folder, item)),
    answer: parsed.answer,
    replays: parsed.replays,
    files: new Map(parsed.datasets.map((item) => [item.id, item.file])),
  };
}

/** Every case in a folder of case folders, by folder name. A linked folder is refused, not followed. */
export function loadCases(folder: string): BenchCase[] {
  const root = resolve(folder);
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => {
      if (entry.isSymbolicLink()) {
        throw new Error(`${join(root, entry.name)} is a link, so the bench does not follow it.`);
      }
      return entry.isDirectory();
    })
    .map((entry) => entry.name)
    .sort()
    .map((name) => loadCase(join(root, name), name));
}
