import {
  type ColumnRef,
  joinedVia,
  type Match,
  type Normalize,
  type Plan,
} from "@crosswalk/contract";

/** What the reading needs to know about a dataset: the name the canvas shows. */
export interface NamedDataset {
  id: string;
  name: string;
}

const FORMATS = { csv: "a CSV file", xlsx: "an Excel workbook", dta: "a Stata file" } as const;

function list(items: string[]): string {
  if (items.length <= 2) {
    return items.join(" and ");
  }
  return `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
}

function cleaning(normalize: Normalize): string {
  const steps: string[] = [];
  if (normalize.trim) {
    steps.push("trimming spaces");
  }
  if (normalize.stripPunctuation) {
    steps.push("removing everything but letters and digits");
  }
  if (normalize.case !== "keep") {
    steps.push(`changing to ${normalize.case} case`);
  }
  if (normalize.padZerosTo !== null) {
    steps.push(`padding with zeros to ${normalize.padZerosTo} characters`);
  }
  return steps.length === 0 ? "as written" : `after ${list(steps)}`;
}

/**
 * The plan read back as plain sentences, in the order the file is made:
 * the rows it starts from, each join, the rules for rows, the columns, and
 * how the file is written.
 */
export function readPlan(plan: Plan, datasets: NamedDataset[]): string[] {
  const names = new Map(datasets.map((dataset) => [dataset.id, dataset.name]));
  const nameOf = (id: string) => names.get(id) ?? "a dataset that is no longer on the canvas";
  const col = (ref: ColumnRef) => `${nameOf(ref.datasetId)}'s ${ref.column || "(no name)"}`;
  const pending = (part: { status: string }) =>
    part.status === "proposed" ? " This is proposed and not yet accepted." : "";
  const sentences: string[] = [];
  const main = plan.output.mainDatasetId;

  if (main === null) {
    sentences.push("No main dataset is chosen yet, so the file has no rows to start from.");
  } else {
    sentences.push(`Start from every row of ${nameOf(main)}.`);
  }
  const proposedMain = plan.output.proposedMainDataset;
  if (proposedMain !== undefined) {
    sentences.push(
      `Starting from every row of ${nameOf(proposedMain.datasetId)} (recommended) is proposed and not yet accepted.`,
    );
  }
  if (plan.output.rowUnit.trim() !== "") {
    sentences.push(`One row of the file is ${plan.output.rowUnit.trim()}.`);
  }
  const proposedRowUnit = plan.output.proposedRowUnit;
  if (proposedRowUnit !== undefined) {
    sentences.push(
      `One row of the file being ${proposedRowUnit.rowUnit} (recommended) is proposed and not yet accepted.`,
    );
  }

  const joins = joinedVia(main, plan.matches);
  const ordered = [...plan.matches].sort((a, b) => a.number - b.number);
  const joinedBy = new Map([...joins].map(([dataset, match]) => [match, dataset]));
  for (const match of ordered) {
    sentences.push(
      readMatch(match, joinedBy.get(match.id), main, joins, col, nameOf) + pending(match),
    );
  }

  plan.output.rows.forEach((rule) => {
    if (rule.kind === "where") {
      sentences.push(`Keep only the rows where ${rule.expression}.${pending(rule)}`);
    } else {
      sentences.push(
        `Keep only the rows whose ${col(rule.column)} is ${rule.negate ? "not " : ""}listed in ${col(rule.listedIn)}.${pending(rule)}`,
      );
    }
  });

  const columns = plan.output.columns.map((column) => {
    const source = column.source;
    const proposed = column.status === "proposed" ? ", proposed and not yet accepted" : "";
    if (source.kind === "formula") {
      return `${column.name} (the formula ${source.expression}${proposed})`;
    }
    const match = plan.matches.find((item) => item.id === source.viaMatch);
    const from = `${source.from.column || "(no name)"} of ${nameOf(source.from.datasetId)}`;
    return `${column.name} (${from}${match === undefined ? "" : `, through match ${match.number}`}${proposed})`;
  });
  sentences.push(
    columns.length === 0
      ? "The file has no columns yet."
      : `The file has ${columns.length === 1 ? "1 column" : `${columns.length} columns`}: ${list(columns)}.`,
  );
  if (plan.output.removeDuplicates) {
    sentences.push("Rows that are the same in every column are kept once.");
  }
  if (plan.output.order.length > 0) {
    const order = plan.output.order.map(
      (sort) => `${sort.column}, ${sort.direction === "asc" ? "smallest first" : "largest first"}`,
    );
    sentences.push(`Sort the rows by ${order.join(", then by ")}.`);
  }
  sentences.push(
    `Write ${plan.output.fileName}.${plan.output.format} as ${FORMATS[plan.output.format]}.`,
  );
  const proposal = plan.output.proposedFile;
  if (proposal !== undefined) {
    sentences.push(
      `Writing ${proposal.fileName}.${proposal.format} as ${FORMATS[proposal.format]} instead is proposed and not yet accepted.`,
    );
  }
  return sentences;
}

function readMatch(
  match: Match,
  far: string | undefined,
  main: string | null,
  joins: Map<string, string>,
  col: (ref: ColumnRef) => string,
  nameOf: (id: string) => string,
): string {
  const reached = (id: string) => id === main || joins.has(id);
  const label = `(match ${match.number})`;
  const flip = far === match.left.datasetId;
  const near = flip ? match.right : match.left;
  const other = flip ? match.left : match.right;
  const agree =
    match.normalize === null
      ? `${col(near)} equals ${col(other)}`
      : `${col(near)} equals ${col(other)} ${cleaning(match.normalize)}`;
  const confirm =
    match.confirmWith === null
      ? ""
      : ` and ${col(match.confirmWith.left)} agrees with ${col(match.confirmWith.right)}`;
  if (far === undefined) {
    if (reached(match.left.datasetId) && reached(match.right.datasetId)) {
      return `Keep only the rows where ${agree}${confirm} ${label}.`;
    }
    return `Match ${match.number} joins ${col(match.left)} and ${col(match.right)}, but neither side is connected to the main dataset yet.`;
  }
  const unmatched =
    match.unmatched === "keep" ? "keep rows with no match, with blanks" : "drop rows with no match";
  const multiple =
    match.multiple === "all"
      ? "a row with several matches becomes one row for each"
      : match.multiple === "first"
        ? "a row with several matches keeps only the first"
        : "the run stops if a row has several matches";
  return `Bring in ${nameOf(far)} where ${agree}${confirm} ${label}; ${unmatched}, and ${multiple}.`;
}
