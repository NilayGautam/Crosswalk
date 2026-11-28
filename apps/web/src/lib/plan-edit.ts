import {
  type Author,
  bracketed,
  type ColumnRef,
  joinedVia,
  type Match,
  type Normalize,
  nextMatchSlot,
  type OutputColumn,
  type PartStatus,
  type Plan,
  type PlanOutput,
  type RowRule,
  replaceColumnReferences,
  sameColumns,
} from "@crosswalk/contract";

/**
 * Every change the canvas can make to a plan, as a function from one plan to
 * the next. Each leaves its input untouched. The canvas makes confirmed parts
 * by the user; a caller such as the chat passes a proposed origin instead.
 */

export interface Origin {
  status: PartStatus;
  createdBy: Author;
}

export const BY_USER: Origin = { status: "confirmed", createdBy: "user" };

export type PartKind = "match" | "column" | "row";

export const DEFAULT_NORMALIZE: Normalize = {
  trim: true,
  stripPunctuation: true,
  case: "upper",
  padZerosTo: null,
};

function newId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

/**
 * The match a column of this dataset is brought across: the confirmed join
 * when there is one, else the join that proposed matches would make, else
 * null, which is right for the main dataset and flagged by planProblems for
 * any other. While no main dataset is chosen, a proposed one stands in.
 */
export function routeTo(plan: Plan, datasetId: string): string | null {
  const { mainDatasetId, proposedMainDataset } = plan.output;
  const main = mainDatasetId ?? proposedMainDataset?.datasetId ?? null;
  if (datasetId === main) {
    return null;
  }
  const confirmed = plan.matches.filter((match) => match.status === "confirmed");
  return (
    joinedVia(main, confirmed).get(datasetId) ??
    joinedVia(main, plan.matches).get(datasetId) ??
    null
  );
}

/** Points every column brought from a dataset at the match it now comes through. */
export function reroute(plan: Plan): Plan {
  let changed = false;
  const columns = plan.output.columns.map((column) => {
    if (column.source.kind !== "column") {
      return column;
    }
    const viaMatch = routeTo(plan, column.source.from.datasetId);
    if (viaMatch === column.source.viaMatch) {
      return column;
    }
    changed = true;
    return { ...column, source: { ...column.source, viaMatch } };
  });
  return changed ? { ...plan, output: { ...plan.output, columns } } : plan;
}

function withOutput(plan: Plan, output: Partial<PlanOutput>): Plan {
  return { ...plan, output: { ...plan.output, ...output } };
}

/**
 * Adds a match between two columns of different datasets, exact by default,
 * with the next free number and colour. Joining the same two columns again
 * gives back the match they already have.
 */
export function addMatch(
  plan: Plan,
  left: ColumnRef,
  right: ColumnRef,
  origin: Origin = BY_USER,
): { plan: Plan; id: string | null } {
  if (left.datasetId === right.datasetId) {
    return { plan, id: null };
  }
  const existing = plan.matches.find((match) => sameColumns(match, { left, right }));
  if (existing !== undefined) {
    return { plan, id: existing.id };
  }
  const match: Match = {
    id: newId("match"),
    ...origin,
    ...nextMatchSlot(plan),
    left,
    right,
    kind: "exact",
    normalize: null,
    confirmWith: null,
    note: "",
    unmatched: "keep",
    multiple: "all",
  };
  return { plan: reroute({ ...plan, matches: [...plan.matches, match] }), id: match.id };
}

export type MatchSettings = Partial<
  Pick<Match, "kind" | "normalize" | "confirmWith" | "note" | "unmatched" | "multiple">
>;

/** Changes a match's settings. An exact match never keeps cleaning or confirming columns. */
export function updateMatch(plan: Plan, id: string, settings: MatchSettings): Plan {
  return {
    ...plan,
    matches: plan.matches.map((match) => {
      if (match.id !== id) {
        return match;
      }
      const next = { ...match, ...settings };
      if (next.kind === "exact") {
        next.normalize = null;
        next.confirmWith = null;
      } else if (next.normalize === null) {
        next.normalize = DEFAULT_NORMALIZE;
      }
      return next;
    }),
  };
}

/**
 * Removes a match. Columns that came through it are pointed at the route
 * that is left, and planProblems names any dataset left unconnected.
 */
export function removeMatch(plan: Plan, id: string): Plan {
  return reroute({ ...plan, matches: plan.matches.filter((match) => match.id !== id) });
}

/**
 * Chooses the dataset whose rows the output starts from. A proposed main
 * dataset is settled by the choice, whichever dataset it is.
 */
export function setMainDataset(plan: Plan, datasetId: string | null): Plan {
  const { proposedMainDataset: _settled, ...output } = plan.output;
  return reroute({ ...plan, output: { ...output, mainDatasetId: datasetId } });
}

function uniqueName(plan: Plan, wanted: string, alternative: string | null): string {
  const taken = new Set(plan.output.columns.map((column) => column.name.trim().toLowerCase()));
  const free = (name: string) => !taken.has(name.trim().toLowerCase());
  const base = wanted.trim() === "" ? "unnamed" : wanted.slice(0, 180);
  if (free(base)) {
    return base;
  }
  if (alternative !== null && free(`${base} (${alternative})`.slice(0, 200))) {
    return `${base} (${alternative})`.slice(0, 200);
  }
  for (let n = 2; ; n += 1) {
    if (free(`${base} ${n}`)) {
      return `${base} ${n}`;
    }
  }
}

/**
 * Adds a dataset's column to the end of the output, brought across the match
 * that reaches its dataset. A plan with no main dataset yet starts from this
 * column's dataset.
 */
export function addSourceColumn(
  plan: Plan,
  from: ColumnRef,
  datasetName: string,
  origin: Origin = BY_USER,
): { plan: Plan; id: string } {
  const started = plan.output.mainDatasetId === null ? setMainDataset(plan, from.datasetId) : plan;
  const column: OutputColumn = {
    id: newId("column"),
    ...origin,
    name: uniqueName(started, from.column, datasetName),
    source: { kind: "column", from, viaMatch: routeTo(started, from.datasetId) },
  };
  return {
    plan: withOutput(started, { columns: [...started.output.columns, column] }),
    id: column.id,
  };
}

/** Adds a column computed by a formula to the end of the output. */
export function addFormulaColumn(
  plan: Plan,
  name: string,
  expression: string,
  origin: Origin = BY_USER,
): { plan: Plan; id: string } {
  const column: OutputColumn = {
    id: newId("column"),
    ...origin,
    name: uniqueName(plan, name, null),
    source: { kind: "formula", expression },
  };
  return { plan: withOutput(plan, { columns: [...plan.output.columns, column] }), id: column.id };
}

/** Every other formula column with its uses of the output column `name` written as `replacement`. */
function withReferences(
  columns: OutputColumn[],
  id: string,
  name: string,
  replacement: string,
): OutputColumn[] {
  return columns.map((item) => {
    if (item.id === id || item.source.kind !== "formula") {
      return item;
    }
    const expression = replaceColumnReferences(item.source.expression, name, replacement);
    return expression === item.source.expression
      ? item
      : { ...item, source: { ...item.source, expression } };
  });
}

/** Whether an output column other than `exceptId` already has the name, ignoring case and spaces around it. */
export function nameTaken(
  columns: readonly OutputColumn[],
  name: string,
  exceptId?: string,
): boolean {
  const wanted = name.trim().toLowerCase();
  return columns.some((item) => item.id !== exceptId && item.name.trim().toLowerCase() === wanted);
}

/** Renames an output column, and the sort and formulas that use it. A name another column has is refused. */
export function renameColumn(plan: Plan, id: string, name: string): Plan {
  const column = plan.output.columns.find((item) => item.id === id);
  if (column === undefined || name.trim() === "" || nameTaken(plan.output.columns, name, id)) {
    return plan;
  }
  const old = column.name.trim().toLowerCase();
  const columns = plan.output.columns.map((item) => (item.id === id ? { ...item, name } : item));
  return withOutput(plan, {
    columns: withReferences(columns, id, column.name, bracketed(name)),
    order: plan.output.order.map((sort) =>
      sort.column.trim().toLowerCase() === old ? { ...sort, column: name } : sort,
    ),
  });
}

/** Moves an output column up (-1) or down (+1) the list. */
export function moveColumn(plan: Plan, id: string, delta: -1 | 1): Plan {
  const columns = [...plan.output.columns];
  const from = columns.findIndex((item) => item.id === id);
  const to = from + delta;
  const moving = columns[from];
  if (moving === undefined || to < 0 || to >= columns.length) {
    return plan;
  }
  columns.splice(from, 1);
  columns.splice(to, 0, moving);
  return withOutput(plan, { columns });
}

/**
 * What a formula can write in place of an output column to mean the same
 * value: its source column, or its formula in brackets. Null for a column of
 * a dataset no longer on the canvas.
 */
function inlined(column: OutputColumn, datasets: { id: string; name: string }[]): string | null {
  const { source } = column;
  if (source.kind === "formula") {
    return `(${source.expression})`;
  }
  const dataset = datasets.find((item) => item.id === source.from.datasetId);
  return dataset === undefined
    ? null
    : `${bracketed(dataset.name)}.${bracketed(source.from.column)}`;
}

/**
 * Removes an output column, and any sort by it. A formula that used it is
 * given what the column held, its source column or its formula, so it still
 * means what it did.
 */
export function removeColumn(
  plan: Plan,
  id: string,
  datasets: { id: string; name: string }[],
): Plan {
  const column = plan.output.columns.find((item) => item.id === id);
  if (column === undefined) {
    return plan;
  }
  const dropped = dropColumn(plan, column);
  const replacement = inlined(column, datasets);
  return replacement === null
    ? dropped
    : withOutput(dropped, {
        columns: withReferences(dropped.output.columns, id, column.name, replacement),
      });
}

/** The plan without the column and any sort by it. */
function dropColumn(plan: Plan, column: OutputColumn): Plan {
  const name = column.name.trim().toLowerCase();
  return withOutput(plan, {
    columns: plan.output.columns.filter((item) => item.id !== column.id),
    order: plan.output.order.filter((sort) => sort.column.trim().toLowerCase() !== name),
  });
}

export type NewRowRule =
  | { kind: "where"; expression: string }
  | { kind: "in_dataset"; column: ColumnRef; listedIn: ColumnRef; negate: boolean };

/** Adds a rule for which rows are kept, after the ones already there. */
export function addRowRule(
  plan: Plan,
  rule: NewRowRule,
  origin: Origin = BY_USER,
): { plan: Plan; id: string } {
  const made: RowRule = { id: newId("rule"), ...origin, ...rule };
  return { plan: withOutput(plan, { rows: [...plan.output.rows, made] }), id: made.id };
}

export function removeRowRule(plan: Plan, id: string): Plan {
  return withOutput(plan, { rows: plan.output.rows.filter((rule) => rule.id !== id) });
}

/**
 * Changes what the file is called, what one row is, and whether duplicates
 * go. Saying what one row is settles a proposed row unit.
 */
export function setOutput(
  plan: Plan,
  settings: Partial<Pick<PlanOutput, "fileName" | "format" | "rowUnit" | "removeDuplicates">>,
): Plan {
  if (settings.rowUnit === undefined) {
    return withOutput(plan, settings);
  }
  const { proposedRowUnit: _settled, ...output } = plan.output;
  return { ...plan, output: { ...output, ...settings } };
}

export function setOrder(plan: Plan, order: PlanOutput["order"]): Plan {
  return withOutput(plan, { order });
}

/** Accepts a proposed part, which makes it part of what runs. */
export function acceptPart(plan: Plan, kind: PartKind, id: string): Plan {
  const confirm = <T extends { id: string; status: PartStatus }>(items: T[]): T[] =>
    items.map((item) => (item.id === id ? { ...item, status: "confirmed" } : item));
  if (kind === "match") {
    return reroute({ ...plan, matches: confirm(plan.matches) });
  }
  if (kind === "column") {
    return withOutput(plan, { columns: confirm(plan.output.columns) });
  }
  return withOutput(plan, { rows: confirm(plan.output.rows) });
}

/** Rejects a proposed part, which removes it. */
export function rejectPart(plan: Plan, kind: PartKind, id: string): Plan {
  if (kind === "match") {
    return removeMatch(plan, id);
  }
  if (kind === "column") {
    // A rejected column was never wanted, so a formula that used it is left for planProblems to name.
    const column = plan.output.columns.find((item) => item.id === id);
    return column === undefined ? plan : dropColumn(plan, column);
  }
  return removeRowRule(plan, id);
}

/** The output without its proposed file name, as it is once the proposal is settled. */
function settled(output: PlanOutput): PlanOutput {
  const { proposedFile: _settled, ...rest } = output;
  return rest;
}

/** Accepts the proposed file name and format, which then name the file. */
export function acceptFile(plan: Plan): Plan {
  const proposal = plan.output.proposedFile;
  if (proposal === undefined) {
    return plan;
  }
  return {
    ...plan,
    output: { ...settled(plan.output), fileName: proposal.fileName, format: proposal.format },
  };
}

/** Rejects the proposed file name and format, which leaves the file as it was. */
export function rejectFile(plan: Plan): Plan {
  return plan.output.proposedFile === undefined ? plan : { ...plan, output: settled(plan.output) };
}

/** Starts the output from the proposed main dataset. */
export function acceptMainDataset(plan: Plan): Plan {
  const proposal = plan.output.proposedMainDataset;
  return proposal === undefined ? plan : setMainDataset(plan, proposal.datasetId);
}

/** Rejects the proposed main dataset, which leaves none chosen. */
export function rejectMainDataset(plan: Plan): Plan {
  if (plan.output.proposedMainDataset === undefined) {
    return plan;
  }
  const { proposedMainDataset: _rejected, ...output } = plan.output;
  return reroute({ ...plan, output });
}

/** Says what one row is in the proposed words. */
export function acceptRowUnit(plan: Plan): Plan {
  const proposal = plan.output.proposedRowUnit;
  return proposal === undefined ? plan : setOutput(plan, { rowUnit: proposal.rowUnit });
}

/** Rejects the proposed row unit, which leaves what one row is unsaid. */
export function rejectRowUnit(plan: Plan): Plan {
  if (plan.output.proposedRowUnit === undefined) {
    return plan;
  }
  const { proposedRowUnit: _rejected, ...output } = plan.output;
  return { ...plan, output };
}
