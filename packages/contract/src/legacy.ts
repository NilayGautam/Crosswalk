import { z } from "zod";
import { freeName, liveColumns, PlanReader, resolveColumn } from "./cards";
import { bracketed, rewriteReferences } from "./formula";
import {
  AUTHORS,
  type Card,
  type OutputColumn as FileColumn,
  type Link,
  MATCH_COLOR_COUNT,
  OUTPUT_FORMATS,
  type OutputFile,
  PART_STATUSES,
  PLAN_VERSION,
  type Plan,
  type Step,
} from "./plan";

/**
 * The Plan as it was saved before Canvas tools: one output file fed by a
 * main dataset, matches, output columns, and row rules. A canvas saved with
 * it is converted once, by `upgradePlan`, when it is opened.
 */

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

const columnRefSchema = z.object({
  datasetId: id,
  column: columnName,
});

/**
 * How a key is cleaned before it is compared. Applied to both sides of a
 * normalized ID match, in this order: trim, strip, case, pad.
 */
const normalizeSchema = z.object({
  trim: z.boolean(),
  /** Remove everything that is not a letter or a digit. */
  stripPunctuation: z.boolean(),
  case: z.enum(["upper", "lower", "keep"]),
  /** Left-pad with zeros to this many characters, or null to leave as is. */
  padZerosTo: z.number().int().min(1).max(64).nullable(),
});

const matchSchema = z.object({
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
  kind: z.enum(["exact", "normalized_id"]),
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

const outputColumnSourceSchema = z.discriminatedUnion("kind", [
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

const outputColumnSchema = z.object({
  ...part,
  /** The header in the output file. */
  name: z.string().min(1).max(200),
  source: outputColumnSourceSchema,
});

const rowRuleSchema = z.discriminatedUnion("kind", [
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

const sortSchema = z.object({
  /** An output column name. */
  column: z.string().min(1).max(200),
  direction: z.enum(["asc", "desc"]),
});

/** What the output file is called, without its extension. */
const fileNameSchema = z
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
const fileProposalSchema = z.object({
  status: z.literal("proposed"),
  createdBy: z.enum(AUTHORS),
  fileName: fileNameSchema,
  format: z.enum(OUTPUT_FORMATS),
});

/**
 * A main dataset someone else, such as the chat, proposed while none was
 * chosen. It changes nothing until the user accepts it, which writes it into
 * `mainDatasetId` and removes the proposal.
 */
const mainDatasetProposalSchema = z.object({
  status: z.literal("proposed"),
  createdBy: z.enum(AUTHORS),
  datasetId: id,
});

/**
 * What one row is, in words someone else, such as the chat, proposed while
 * the user had said nothing. Accepting it writes it into `rowUnit`.
 */
const rowUnitProposalSchema = z.object({
  status: z.literal("proposed"),
  createdBy: z.enum(AUTHORS),
  rowUnit: z.string().min(1).max(200),
});

const outputSchema = z.object({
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

export const planV1Schema = z.object({
  version: z.literal(1),
  matches: z.array(matchSchema).max(200),
  output: outputSchema,
});
export type PlanV1 = z.infer<typeof planV1Schema>;
type Match = z.infer<typeof matchSchema>;

/**
 * The join order PLAN.md defines: for each dataset reached from the main one,
 * the id of the match it is joined through. Pass the matches that take part,
 * for example only confirmed ones for a run.
 */
function joinedVia(mainId: string | null, matches: Match[]): Map<string, string> {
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

/** Begins the id of a column no match brought to the main card, so no column of the card answers to it. */
const UNREACHED = "unreached:";

/** What the conversion needs to know about a dataset of the canvas. */
export interface LegacyDataset {
  id: string;
  name: string;
  columns: string[];
}

/**
 * A Plan saved before Canvas tools, in the shape of the Plan now.
 *
 * - Every match becomes a link, with its number, colour, kind, cleaning, and note.
 * - The main dataset becomes the card the one output file is made from.
 * - Each dataset joined to it, directly or through another, becomes a Bring
 *   over on the card it was joined to, paired through the link, and its
 *   columns that the output uses come over with it. A join that changed the
 *   rows, keeping every partner or dropping the rows with none, is kept
 *   even when no column of the dataset is used.
 * - A join that refused several partners has no such choice now: its Bring
 *   over takes the first partner and is left proposed, so the user decides.
 * - Rows with no partner that were dropped become a Keep step of the rows
 *   found in the far card, proposed unless the match was exact.
 * - Row rules become Keep steps, formula columns become Formula steps, and
 *   removing duplicates becomes a Dedupe step on the file's columns.
 * - A join reached through another dataset that kept every partner or dropped
 *   rows also changed the rows of the datasets between it and the main one,
 *   so the Bring overs on that path take every partner and are left proposed.
 * - A match between two datasets already joined was a check that dropped the
 *   rows where its columns disagree; it becomes a proposed Keep step.
 * - A column brought over never replaces one of the card's own, so nothing
 *   the old Plan read is lost: it is named with " (brought over)" instead.
 *
 * The result is built only from the old Plan and the canvas's datasets.
 */
export function upgradePlan(old: PlanV1, datasets: readonly LegacyDataset[]): Plan {
  const byId = new Map(datasets.map((dataset) => [dataset.id, dataset]));
  const links: Link[] = old.matches.map((match) => ({
    id: match.id,
    status: match.status,
    createdBy: match.createdBy,
    number: match.number,
    color: match.color,
    left: { cardId: match.left.datasetId, columnId: match.left.column },
    right: { cardId: match.right.datasetId, columnId: match.right.column },
    rule: {
      kind: match.kind,
      normalize: match.normalize,
      confirmWith:
        match.confirmWith === null
          ? null
          : { left: match.confirmWith.left.column, right: match.confirmWith.right.column },
      nameMatch: null,
      window: null,
    },
    note: match.note,
  }));
  const plan: Plan = { version: PLAN_VERSION, cards: [], links, outputs: [], marks: [] };
  const { output } = old;
  const main = output.mainDatasetId;
  const untouched = output.columns.length === 0 && output.rows.length === 0;
  if (main === null || !byId.has(main)) {
    if (!untouched) {
      plan.outputs.push({
        id: "v1-file",
        status: "confirmed",
        createdBy: "user",
        fileName: output.fileName,
        format: output.format,
        cardId: null,
        columns: [],
        order: [],
        ...(output.proposedFile === undefined ? {} : { proposedFile: output.proposedFile }),
      });
    }
    return plan;
  }

  const via = joinedVia(main, old.matches);
  const matchById = new Map(old.matches.map((match) => [match.id, match]));
  const parent = (datasetId: string): { near: string; match: Match } | null => {
    const match = matchById.get(via.get(datasetId) ?? "");
    if (match === undefined) {
      return null;
    }
    const near = match.left.datasetId === datasetId ? match.right.datasetId : match.left.datasetId;
    return { near, match };
  };

  const cards = new Map<string, Step[]>();
  const stepsOf = (cardId: string): Step[] => {
    const known = cards.get(cardId);
    if (known !== undefined) {
      return known;
    }
    const made: Step[] = [];
    cards.set(cardId, made);
    return made;
  };
  const brings = new Map<string, Extract<Step, { tool: "bring_over" }>>();
  let counter = 0;
  const nextId = (what: string) => {
    counter += 1;
    return `v1-${what}-${counter}`;
  };

  const bringStep = (far: string): Extract<Step, { tool: "bring_over" }> | null => {
    const known = brings.get(far);
    if (known !== undefined) {
      return known;
    }
    const up = parent(far);
    if (up === null) {
      return null;
    }
    const { near, match } = up;
    const keepsAll = match.multiple === "all";
    const step: Extract<Step, { tool: "bring_over" }> = {
      id: nextId("bring"),
      status:
        match.status === "confirmed" && match.multiple !== "refuse" ? "confirmed" : "proposed",
      createdBy: match.createdBy,
      tool: "bring_over",
      far,
      columns: [],
      pairing: { kind: "link", linkId: match.id },
      multiple: keepsAll ? "all" : "first",
      number: match.number,
      color: match.color,
      restored: [],
    };
    brings.set(far, step);
    // The near card's own joins come first, so what it brings is there when it is brought on.
    bringStep(near);
    stepsOf(near).push(step);
    if (match.unmatched === "drop") {
      const nearKey = match.left.datasetId === near ? match.left : match.right;
      const farKey = match.left.datasetId === near ? match.right : match.left;
      stepsOf(near).push({
        id: nextId("keep"),
        status: match.status === "confirmed" && match.kind === "exact" ? "confirmed" : "proposed",
        createdBy: match.createdBy,
        tool: "keep",
        rule: {
          kind: "in_card",
          column: nearKey.column,
          other: { cardId: farKey.datasetId, columnId: farKey.column },
          negate: false,
        },
      });
    }
    return step;
  };

  /** The id the column of a dataset has once it is brought onto the main card. */
  const lift = (datasetId: string, columnId: string): string => {
    if (datasetId === main) {
      return columnId;
    }
    const step = bringStep(datasetId);
    const up = parent(datasetId);
    if (step === null || up === null) {
      // No match reaches this dataset, so nothing of it is on the main card: an id no column has.
      return `${UNREACHED}${datasetId}:${columnId}`;
    }
    let index = step.columns.indexOf(columnId);
    if (index < 0) {
      step.columns.push(columnId);
      index = step.columns.length - 1;
    }
    return lift(up.near, `${step.id}:${index}`);
  };

  // Every join that changed the rows is kept, even with no column of it used.
  for (const [far, matchId] of via) {
    const match = matchById.get(matchId);
    if (match !== undefined && (match.multiple === "all" || match.unmatched === "drop")) {
      bringStep(far);
    }
  }
  // A join reached through another dataset changed the rows of every dataset on the way to the main one,
  // which a Bring over of first partner on those cannot say. Each takes every partner and is left to the user.
  for (const [far, matchId] of via) {
    const match = matchById.get(matchId);
    if (match === undefined || (match.multiple !== "all" && match.unmatched !== "drop")) {
      continue;
    }
    for (let near = parent(far)?.near; near !== undefined && near !== main; ) {
      const step = brings.get(near);
      if (step === undefined) {
        break;
      }
      step.status = "proposed";
      if (match.multiple === "all") {
        step.multiple = "all";
      }
      near = parent(near)?.near;
    }
  }
  // A match whose two sides were already joined was a check in v1: rows where its columns disagree were dropped.
  const joined = new Set([main, ...via.keys()]);
  const used = new Set(via.values());
  const checks = old.matches
    .filter(
      (match) =>
        !used.has(match.id) &&
        joined.has(match.left.datasetId) &&
        joined.has(match.right.datasetId),
    )
    .map((match) => ({
      match,
      left: lift(match.left.datasetId, match.left.column),
      right: lift(match.right.datasetId, match.right.column),
    }));
  const sourceId = (ref: { datasetId: string; column: string }) => lift(ref.datasetId, ref.column);
  const columnIds = output.columns.map((column) =>
    column.source.kind === "column" ? sourceId(column.source.from) : null,
  );
  const ruleColumns = output.rows.map((rule) =>
    rule.kind === "in_dataset" ? sourceId(rule.column) : null,
  );
  const formulaSources = new Map<string, string>();
  const collectSources = (expression: string) => {
    rewriteReferences(expression, (card, column) => {
      const dataset = datasets.find((item) => item.name === card);
      if (dataset !== undefined) {
        formulaSources.set(`${card}\u0000${column}`, lift(dataset.id, column));
      }
      return null;
    });
  };
  for (const rule of output.rows) {
    if (rule.kind === "where") {
      collectSources(rule.expression);
    }
  }
  for (const column of output.columns) {
    if (column.source.kind === "formula") {
      collectSources(column.source.expression);
    }
  }
  // A Bring over with nothing to bring still brings its key, so it can change the rows.
  for (const [far, step] of brings) {
    if (step.columns.length === 0) {
      const up = parent(far);
      const key = up?.match.left.datasetId === far ? up.match.left : up?.match.right;
      step.columns.push(key?.column ?? "");
    }
  }
  // Nothing brought over replaces a column the card had.
  for (const [cardId, steps] of cards) {
    const own = byId.get(cardId)?.columns ?? [];
    const made: string[] = [];
    for (const step of steps) {
      if (step.tool === "bring_over") {
        step.restored = [...own, ...made];
        made.push(...step.columns.map((_, index) => `${step.id}:${index}`));
      }
    }
  }
  const writeCards = () => {
    plan.cards = [...cards].map(
      ([cardId, steps]): Card => ({
        id: cardId,
        status: "confirmed",
        createdBy: "user",
        name: null,
        origin: { kind: "dataset", datasetId: cardId },
        steps,
      }),
    );
  };
  writeCards();

  const reader = () => new PlanReader(plan, [...datasets]);
  const nameOn = (columnId: string) =>
    resolveColumn(reader().final(main), columnId)?.name ?? columnId;
  const mainSteps = stepsOf(main);
  writeCards();
  const rewrite = (expression: string, outputNames: Map<string, string>) =>
    rewriteReferences(expression, (card, column) => {
      if (card === null) {
        const name = outputNames.get(column.trim().toLowerCase());
        return name === undefined ? null : bracketed(name);
      }
      const found = formulaSources.get(`${card}\u0000${column}`);
      return found === undefined ? null : bracketed(nameOn(found));
    });

  for (const { match, left, right } of checks) {
    mainSteps.push({
      id: nextId("keep"),
      status: "proposed",
      createdBy: match.createdBy,
      tool: "keep",
      rule: {
        kind: "where",
        expression: `${bracketed(nameOn(left))} = ${bracketed(nameOn(right))}`,
      },
    });
  }
  output.rows.forEach((rule, index) => {
    const base = { id: nextId("keep"), status: rule.status, createdBy: rule.createdBy } as const;
    if (rule.kind === "where") {
      mainSteps.push({
        ...base,
        tool: "keep",
        rule: { kind: "where", expression: rewrite(rule.expression, new Map()) },
      });
    } else {
      mainSteps.push({
        ...base,
        tool: "keep",
        rule: {
          kind: "in_card",
          column: ruleColumns[index] ?? rule.column.column,
          other: { cardId: rule.listedIn.datasetId, columnId: rule.listedIn.column },
          negate: rule.negate,
        },
      });
    }
  });
  writeCards();

  const outputNames = new Map<string, string>();
  const files: FileColumn[] = [];
  output.columns.forEach((column, index) => {
    let columnId = columnIds[index] ?? null;
    let cardName: string;
    if (column.source.kind === "formula") {
      const live = liveColumns(reader().final(main)).map((item) => item.name);
      cardName = freeName(live, column.name);
      const step: Step = {
        id: nextId("formula"),
        status: column.status,
        createdBy: column.createdBy,
        tool: "formula",
        name: cardName,
        expression: rewrite(column.source.expression, outputNames),
      };
      mainSteps.push(step);
      writeCards();
      columnId = step.id;
    } else {
      cardName = nameOn(columnId ?? "");
    }
    outputNames.set(column.name.trim().toLowerCase(), cardName);
    files.push({
      id: column.id,
      status: column.status,
      createdBy: column.createdBy,
      columnId: columnId ?? "",
      name: cardName === column.name ? null : column.name,
    });
  });
  if (output.removeDuplicates && files.length > 0) {
    mainSteps.push({
      id: nextId("dedupe"),
      status: "confirmed",
      createdBy: "user",
      tool: "dedupe",
      columns: files.map((column) => column.columnId),
    });
  }
  writeCards();
  const file: OutputFile = {
    id: "v1-file",
    status: "confirmed",
    createdBy: "user",
    fileName: output.fileName,
    format: output.format,
    cardId: main,
    columns: files,
    order: output.order.flatMap((sort) => {
      const found = output.columns.findIndex(
        (column) => column.name.trim().toLowerCase() === sort.column.trim().toLowerCase(),
      );
      const columnId = files[found]?.columnId;
      return columnId === undefined ? [] : [{ columnId, direction: sort.direction }];
    }),
    ...(output.proposedFile === undefined ? {} : { proposedFile: output.proposedFile }),
  };
  plan.outputs.push(file);
  plan.cards = plan.cards.filter((card) => card.steps.length > 0);
  return plan;
}

/** Whether a stored Plan has the shape saved before Canvas tools. */
export function isLegacyPlan(value: unknown): boolean {
  return (
    typeof value === "object" && value !== null && (value as { version?: unknown }).version === 1
  );
}
