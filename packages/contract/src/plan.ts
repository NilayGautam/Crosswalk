import { z } from "zod";

/**
 * The Plan: the one description of a canvas's output file.
 *
 * The canvas draws it, the chat edits it, the command saves it in the
 * canvas's folder, and the command compiles it into a script with tested
 * templates. It says what the file is, never how to build it, and it never
 * holds a cell value.
 *
 * Rules every reader of a Plan can rely on, checked by `planProblems`:
 * - Every id is unique within its list.
 * - Every dataset id refers to a dataset of the canvas.
 * - Every match joins two different datasets.
 * - Match numbers are unique, and no two matches join the same pair of columns.
 * - Every dataset an output column or an `in_dataset` row rule's column uses
 *   is reachable from the main dataset through confirmed matches, where each
 *   match is walked from the side already reached to the other side. A
 *   confirmed match between two datasets the main one cannot reach is not
 *   checked: it is ignored, as PLAN.md says.
 * - Output column names are unique, case-insensitively.
 */

export const PLAN_VERSION = 1;

/** Matches and output columns take their colour from this many slots, in turn. */
export const MATCH_COLOR_COUNT = 8;

export const MATCH_KINDS = ["exact", "normalized_id"] as const;
export type MatchKind = (typeof MATCH_KINDS)[number];

export const PART_STATUSES = ["proposed", "confirmed"] as const;
export type PartStatus = (typeof PART_STATUSES)[number];

export const AUTHORS = ["user", "ai"] as const;
export type Author = (typeof AUTHORS)[number];

export const OUTPUT_FORMATS = ["csv", "xlsx", "dta"] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

const id = z.string().min(1).max(64);
const columnName = z.string().max(500);
const note = z.string().max(2000);
const formula = z.string().min(1).max(4000);

/** Who made a part of the plan, and whether the user has accepted it. */
const part = {
  id,
  status: z.enum(PART_STATUSES),
  createdBy: z.enum(AUTHORS),
};

export const columnRefSchema = z.object({
  datasetId: id,
  column: columnName,
});
export type ColumnRef = z.infer<typeof columnRefSchema>;

/**
 * How a key is cleaned before it is compared. Applied to both sides of a
 * normalized ID match, in this order: trim, strip, case, pad.
 */
export const normalizeSchema = z.object({
  trim: z.boolean(),
  /** Remove everything that is not a letter or a digit. */
  stripPunctuation: z.boolean(),
  case: z.enum(["upper", "lower", "keep"]),
  /** Left-pad with zeros to this many characters, or null to leave as is. */
  padZerosTo: z.number().int().min(1).max(64).nullable(),
});
export type Normalize = z.infer<typeof normalizeSchema>;

export const matchSchema = z.object({
  ...part,
  /** Shown on the line and on every output column that came through it. Starts at 1. */
  number: z.number().int().min(1).max(999),
  /** Index into the match palette, 0 to MATCH_COLOR_COUNT - 1. */
  color: z
    .number()
    .int()
    .min(0)
    .max(MATCH_COLOR_COUNT - 1),
  left: columnRefSchema,
  right: columnRefSchema,
  kind: z.enum(MATCH_KINDS),
  /** Only for normalized_id. Null for exact. */
  normalize: normalizeSchema.nullable(),
  /**
   * Only for normalized_id: a second pair of columns that must also agree
   * after the same cleaning, so two different things that share a key are
   * not joined. Null for none.
   */
  confirmWith: z.object({ left: columnRefSchema, right: columnRefSchema }).nullable(),
  /** The user's words about what makes this match tricky. Shown, never executed. */
  note,
  /** Rows of the side nearer the main dataset that find no partner: kept with blanks, or dropped. */
  unmatched: z.enum(["keep", "drop"]),
  /**
   * When one row finds several partners: keep a row for each, keep the first
   * in file order, or stop the run with an error that names the near dataset
   * and the row number of the first such row. The key is a cell value, so it
   * is written only to the run's log on the user's machine.
   */
  multiple: z.enum(["all", "first", "refuse"]),
});
export type Match = z.infer<typeof matchSchema>;

export const outputColumnSourceSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("column"),
    from: columnRefSchema,
    /** The match the column was brought across, or null when it is from the main dataset. */
    viaMatch: id.nullable(),
  }),
  z.object({
    kind: z.literal("formula"),
    expression: formula,
  }),
]);
export type OutputColumnSource = z.infer<typeof outputColumnSourceSchema>;

export const outputColumnSchema = z.object({
  ...part,
  /** The header in the output file. */
  name: z.string().min(1).max(200),
  source: outputColumnSourceSchema,
});
export type OutputColumn = z.infer<typeof outputColumnSchema>;

export const rowRuleSchema = z.discriminatedUnion("kind", [
  z.object({
    ...part,
    kind: z.literal("where"),
    /** A formula that is true for the rows to keep. */
    expression: formula,
  }),
  z.object({
    ...part,
    kind: z.literal("in_dataset"),
    /** A column of the output's rows (any reachable column). */
    column: columnRefSchema,
    /** Keep the row when its value appears in this column of another dataset. */
    listedIn: columnRefSchema,
    /** True keeps rows that do NOT appear instead. */
    negate: z.boolean(),
  }),
]);
export type RowRule = z.infer<typeof rowRuleSchema>;

export const sortSchema = z.object({
  /** An output column name. */
  column: z.string().min(1).max(200),
  direction: z.enum(["asc", "desc"]),
});

/** What the output file is called, without its extension. */
export const fileNameSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[^/\\:*?"<>|]+$/, 'A file name cannot contain / \\ : * ? " < > |')
  .refine((value) => !value.includes("\u0000"), "A file name cannot contain a NUL character.");

/**
 * A new name and format for the file that someone else, such as the chat,
 * proposed. It changes nothing until the user accepts it, which writes it
 * into `fileName` and `format` and removes the proposal.
 */
export const fileProposalSchema = z.object({
  status: z.literal("proposed"),
  createdBy: z.enum(AUTHORS),
  fileName: fileNameSchema,
  format: z.enum(OUTPUT_FORMATS),
});
export type FileProposal = z.infer<typeof fileProposalSchema>;

/**
 * A main dataset someone else, such as the chat, proposed while none was
 * chosen. It changes nothing until the user accepts it, which writes it into
 * `mainDatasetId` and removes the proposal.
 */
export const mainDatasetProposalSchema = z.object({
  status: z.literal("proposed"),
  createdBy: z.enum(AUTHORS),
  datasetId: id,
});
export type MainDatasetProposal = z.infer<typeof mainDatasetProposalSchema>;

/**
 * What one row is, in words someone else, such as the chat, proposed while
 * the user had said nothing. Accepting it writes it into `rowUnit`.
 */
export const rowUnitProposalSchema = z.object({
  status: z.literal("proposed"),
  createdBy: z.enum(AUTHORS),
  rowUnit: z.string().min(1).max(200),
});
export type RowUnitProposal = z.infer<typeof rowUnitProposalSchema>;

export const outputSchema = z.object({
  /** The dataset whose rows the output starts from. Null until chosen. */
  mainDatasetId: id.nullable(),
  /** In the user's words, what one row of the output is. */
  rowUnit: z.string().max(200),
  columns: z.array(outputColumnSchema).max(2000),
  rows: z.array(rowRuleSchema).max(100),
  /** Remove rows that are the same in every output column. */
  removeDuplicates: z.boolean(),
  order: z.array(sortSchema).max(20),
  fileName: fileNameSchema,
  format: z.enum(OUTPUT_FORMATS),
  /** A proposed new name and format for the file, waiting to be accepted. Absent when none is. */
  proposedFile: fileProposalSchema.optional(),
  /** A proposed main dataset, waiting to be accepted. Absent when none is. */
  proposedMainDataset: mainDatasetProposalSchema.optional(),
  /** A proposed row unit, waiting to be accepted. Absent when none is. */
  proposedRowUnit: rowUnitProposalSchema.optional(),
});
export type PlanOutput = z.infer<typeof outputSchema>;

export const planSchema = z.object({
  version: z.literal(PLAN_VERSION),
  matches: z.array(matchSchema).max(200),
  output: outputSchema,
});
export type Plan = z.infer<typeof planSchema>;

/**
 * The Plan as JSON Schema, for tools that do not read Zod. The copy in
 * plan.schema.json is written from this by `pnpm --filter @crosswalk/contract schema`.
 */
export function planJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(planSchema.meta({ title: "Crosswalk Plan" }));
}

export function emptyPlan(): Plan {
  return {
    version: PLAN_VERSION,
    matches: [],
    output: {
      mainDatasetId: null,
      rowUnit: "",
      columns: [],
      rows: [],
      removeDuplicates: false,
      order: [],
      fileName: "output",
      format: "csv",
    },
  };
}

/** The plan as the canvas's command saved it: a revision guards against overwriting someone else's change. */
export interface StoredPlan {
  plan: Plan;
  revision: number;
  updatedAt: string;
}

export const putPlanBodySchema = z.object({
  plan: planSchema,
  /** The revision the change was made on. A stale revision is refused with 409. */
  revision: z.number().int().min(0),
});

/**
 * How many parts are still waiting to be accepted or rejected: proposed
 * matches, output columns, and row rules, and a proposed file name, main
 * dataset, or row unit. A plan with any cannot run.
 */
export function proposedCount(plan: Plan): number {
  const { output } = plan;
  const parts = [...plan.matches, ...output.columns, ...output.rows];
  const settings = [output.proposedFile, output.proposedMainDataset, output.proposedRowUnit];
  return (
    parts.filter((part) => part.status === "proposed").length +
    settings.filter((proposal) => proposal !== undefined).length
  );
}

/**
 * How many parts `after` has waiting to be accepted that `before` did not:
 * proposed matches, output columns, and row rules with new ids, and a
 * proposed file name, main dataset, or row unit that is new. What the chat
 * proposed and then withdrew is not counted.
 */
export function newProposals(before: Plan, after: Plan): number {
  const known = new Set(
    [...before.matches, ...before.output.columns, ...before.output.rows].map((part) => part.id),
  );
  const parts = [...after.matches, ...after.output.columns, ...after.output.rows].filter(
    (part) => part.status === "proposed" && !known.has(part.id),
  );
  const settings = (["proposedFile", "proposedMainDataset", "proposedRowUnit"] as const).filter(
    (key) =>
      after.output[key] !== undefined &&
      JSON.stringify(after.output[key]) !== JSON.stringify(before.output[key] ?? null),
  );
  return parts.length + settings.length;
}

/** What a plan's datasets look like, for checking references. */
export interface PlanDataset {
  id: string;
  columns: string[];
}

/**
 * Everything wrong with a plan, in plain words. An empty list means the plan
 * can be compiled. A plan with problems can still be stored and drawn; it
 * cannot be run.
 */
export function planProblems(plan: Plan, datasets: PlanDataset[]): string[] {
  const problems: string[] = [];
  const byId = new Map(datasets.map((dataset) => [dataset.id, dataset]));

  const checkRef = (ref: ColumnRef, where: string) => {
    const dataset = byId.get(ref.datasetId);
    if (dataset === undefined) {
      problems.push(`${where} uses a dataset that is no longer on the canvas.`);
    } else if (!dataset.columns.includes(ref.column)) {
      problems.push(`${where} uses the column "${ref.column}", which its dataset no longer has.`);
    }
  };

  const unique = (ids: string[], what: string) => {
    if (new Set(ids).size !== ids.length) {
      problems.push(`Two ${what} have the same id.`);
    }
  };
  unique(
    plan.matches.map((match) => match.id),
    "matches",
  );
  unique(
    plan.output.columns.map((column) => column.id),
    "output columns",
  );
  unique(
    plan.output.rows.map((rule) => rule.id),
    "row rules",
  );
  // Joins are ordered by number and reports name each match by it, so a tie has no one meaning.
  const numbers = plan.matches.map((match) => match.number);
  if (new Set(numbers).size !== numbers.length) {
    problems.push("Two matches have the same number.");
  }
  // Each match that repeats an earlier one's columns is named once, beside the first of them.
  plan.matches.forEach((match, index) => {
    const first = plan.matches.slice(0, index).find((earlier) => sameColumns(earlier, match));
    if (first !== undefined) {
      problems.push(`Match ${first.number} and match ${match.number} join the same two columns.`);
    }
  });

  const confirmedMatches = plan.matches.filter((match) => match.status === "confirmed");
  for (const match of plan.matches) {
    const label = `Match ${match.number}`;
    checkRef(match.left, label);
    checkRef(match.right, label);
    if (match.left.datasetId === match.right.datasetId) {
      problems.push(`${label} joins a dataset to itself.`);
    }
    if (match.kind === "exact" && (match.normalize !== null || match.confirmWith !== null)) {
      problems.push(`${label} is exact, so it cannot clean keys or confirm with other columns.`);
    }
    if (match.kind === "normalized_id" && match.normalize === null) {
      problems.push(`${label} needs to say how its keys are cleaned.`);
    }
    if (match.confirmWith !== null) {
      checkRef(match.confirmWith.left, `${label}'s confirming columns`);
      checkRef(match.confirmWith.right, `${label}'s confirming columns`);
      if (
        match.confirmWith.left.datasetId !== match.left.datasetId ||
        match.confirmWith.right.datasetId !== match.right.datasetId
      ) {
        problems.push(`${label} confirms with columns that are not on the two datasets it joins.`);
      }
    }
  }

  const main = plan.output.mainDatasetId;
  if (main === null) {
    problems.push("Choose the main dataset: the one whose rows the output starts from.");
  } else if (!byId.has(main)) {
    problems.push("The main dataset is no longer on the canvas.");
  }

  const reachable = reachableDatasets(main, confirmedMatches);
  const checkReachable = (datasetId: string, where: string) => {
    if (main !== null && byId.has(datasetId) && !reachable.has(datasetId)) {
      problems.push(`${where} needs a confirmed match that connects its dataset to the main one.`);
    }
  };

  const names = new Set<string>();
  for (const column of plan.output.columns) {
    const key = column.name.trim().toLowerCase();
    if (names.has(key)) {
      problems.push(`Two output columns are called "${column.name}".`);
    }
    names.add(key);
    if (column.source.kind === "column") {
      checkRef(column.source.from, `Output column "${column.name}"`);
      checkReachable(column.source.from.datasetId, `Output column "${column.name}"`);
      const via = column.source.viaMatch;
      if (via !== null && !plan.matches.some((match) => match.id === via)) {
        problems.push(`Output column "${column.name}" came through a match that was removed.`);
      }
    }
  }
  if (plan.output.columns.length === 0) {
    problems.push("Add at least one column to the output.");
  }

  for (const rule of plan.output.rows) {
    if (rule.kind === "in_dataset") {
      checkRef(rule.column, "A row rule");
      checkRef(rule.listedIn, "A row rule");
      checkReachable(rule.column.datasetId, "A row rule");
    }
  }

  for (const sort of plan.output.order) {
    if (!names.has(sort.column.trim().toLowerCase())) {
      problems.push(`The output is sorted by "${sort.column}", which is not an output column.`);
    }
  }

  return problems;
}

function sameRef(a: ColumnRef, b: ColumnRef): boolean {
  return a.datasetId === b.datasetId && a.column === b.column;
}

/** Whether two matches join the same pair of columns, in either direction. */
export function sameColumns(a: Pick<Match, "left" | "right">, b: Pick<Match, "left" | "right">) {
  return (
    (sameRef(a.left, b.left) && sameRef(a.right, b.right)) ||
    (sameRef(a.left, b.right) && sameRef(a.right, b.left))
  );
}

/** The datasets reachable from the main one through the given matches. */
export function reachableDatasets(mainId: string | null, matches: Match[]): Set<string> {
  const reached = new Set<string>();
  if (mainId === null) {
    return reached;
  }
  reached.add(mainId);
  let grew = true;
  while (grew) {
    grew = false;
    for (const match of matches) {
      const left = reached.has(match.left.datasetId);
      const right = reached.has(match.right.datasetId);
      if (left !== right) {
        reached.add(left ? match.right.datasetId : match.left.datasetId);
        grew = true;
      }
    }
  }
  return reached;
}

/** The next free match number and colour. */
export function nextMatchSlot(plan: Plan): { number: number; color: number } {
  const number = plan.matches.reduce((highest, match) => Math.max(highest, match.number), 0) + 1;
  return { number, color: (number - 1) % MATCH_COLOR_COUNT };
}

/**
 * The join order PLAN.md defines: for each dataset reached from the main one,
 * the id of the match it is joined through. Pass the matches that take part,
 * for example only confirmed ones for a run.
 */
export function joinedVia(mainId: string | null, matches: Match[]): Map<string, string> {
  const via = new Map<string, string>();
  if (mainId === null) {
    return via;
  }
  const reached = new Set([mainId]);
  const pending = [...matches].sort((a, b) => a.number - b.number);
  for (;;) {
    const next = pending.find(
      (match) => reached.has(match.left.datasetId) !== reached.has(match.right.datasetId),
    );
    if (next === undefined) {
      return via;
    }
    const far = reached.has(next.left.datasetId) ? next.right.datasetId : next.left.datasetId;
    reached.add(far);
    via.set(far, next.id);
    pending.splice(pending.indexOf(next), 1);
  }
}
