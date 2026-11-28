import { randomUUID } from "node:crypto";
import {
  type ColumnRef,
  fileNameSchema,
  joinedVia,
  type Match,
  nextMatchSlot,
  type OutputColumn,
  type Plan,
  type RowRule,
  sameColumns,
} from "@crosswalk/contract";

/** What the chat knows about one dataset: never a cell value. */
export interface ChatDataset {
  id: string;
  name: string;
  path: string;
  rowCount: number;
  confidential: boolean;
  columns: { name: string; type: string; shape: string; nullRate: number; uniqueRate: number }[];
}

/**
 * The problems of a formula the chat wants to add, in plain words. A row rule
 * sees only dataset columns; a new output column is added last, so it sees
 * every output column already in the plan.
 */
export type FormulaChecker = (
  expression: string,
  plan: Plan,
  use: "row rule" | "output column",
) => string[];

/** Thrown for a request the editor refuses. The message goes back to the model as the tool result. */
export class EditRefused extends Error {}

/**
 * Applies the chat's edits to a working copy of a plan. Every part it adds is
 * `proposed` and made by the AI, so the canvas draws it dashed until the user
 * accepts it, and so is a main dataset, a row unit, or a file name it names.
 * It never changes or removes a part the user confirmed.
 */
export class PlanEditor {
  readonly plan: Plan;
  private readonly byId: Map<string, ChatDataset>;
  private edits = 0;

  constructor(
    plan: Plan,
    readonly datasets: ChatDataset[],
    private readonly checkFormula: FormulaChecker,
  ) {
    this.plan = structuredClone(plan);
    this.byId = new Map(datasets.map((dataset) => [dataset.id, dataset]));
  }

  get changed(): boolean {
    return this.edits > 0;
  }

  private ref(datasetId: string, column: string): ColumnRef {
    const dataset = this.byId.get(datasetId);
    if (dataset === undefined) {
      throw new EditRefused(
        `There is no dataset with the id ${datasetId}. Use an id from the canvas.`,
      );
    }
    if (!dataset.columns.some((item) => item.name === column)) {
      throw new EditRefused(
        `${dataset.name} has no column named "${column}". Column names must be copied exactly.`,
      );
    }
    return { datasetId, column };
  }

  private label(ref: ColumnRef): string {
    return `${this.byId.get(ref.datasetId)?.name ?? ref.datasetId} / ${ref.column}`;
  }

  /**
   * Proposes the dataset the output starts from, while the user has chosen
   * none. Nothing starts from it until they accept; a later proposal replaces
   * this one.
   */
  setMainDataset(datasetId: string): string {
    const dataset = this.byId.get(datasetId);
    if (dataset === undefined) {
      throw new EditRefused(`There is no dataset with the id ${datasetId}.`);
    }
    if (this.plan.output.mainDatasetId !== null) {
      throw new EditRefused(
        "The user already chose a main dataset. Ask them before changing it; you cannot change it yourself.",
      );
    }
    this.plan.output.proposedMainDataset = { status: "proposed", createdBy: "ai", datasetId };
    this.edits += 1;
    return `Proposed starting the output from every row of ${dataset.name}. Nothing starts from it until the researcher accepts.`;
  }

  /** Proposes what one row is, while the user has not said. A later proposal replaces this one. */
  setRowUnit(text: string): string {
    if (this.plan.output.rowUnit.trim() !== "") {
      throw new EditRefused("The user already said what one row is. Ask before changing it.");
    }
    const rowUnit = text.trim().slice(0, 200);
    if (rowUnit === "") {
      throw new EditRefused("Say in a few words what one row of the output is.");
    }
    this.plan.output.proposedRowUnit = { status: "proposed", createdBy: "ai", rowUnit };
    this.edits += 1;
    return `Proposed "${rowUnit}" as what one row of the output is. It is not set until the researcher accepts.`;
  }

  /**
   * Proposes a name and format for the file. The file keeps the ones the user
   * chose until they accept the proposal; a later proposal replaces this one.
   */
  setFile(fileName: string, format: Plan["output"]["format"]): string {
    const checked = fileNameSchema.safeParse(fileName);
    if (!checked.success) {
      throw new EditRefused(checked.error.issues[0]?.message ?? "That is not a valid file name.");
    }
    const { output } = this.plan;
    if (output.fileName === fileName && output.format === format) {
      throw new EditRefused(`The output is already written as ${fileName}.${format}.`);
    }
    output.proposedFile = { status: "proposed", createdBy: "ai", fileName, format };
    this.edits += 1;
    return `Proposed writing the output as ${fileName}.${format}. It stays ${output.fileName}.${output.format} until the researcher accepts.`;
  }

  addMatch(input: {
    left: ColumnRef;
    right: ColumnRef;
    kind: Match["kind"];
    normalize: Match["normalize"];
    confirmWith: Match["confirmWith"];
    note: string;
    unmatched: Match["unmatched"];
    multiple: Match["multiple"];
  }): string {
    const left = this.ref(input.left.datasetId, input.left.column);
    const right = this.ref(input.right.datasetId, input.right.column);
    if (left.datasetId === right.datasetId) {
      throw new EditRefused("A match joins two different datasets.");
    }
    if (input.kind === "exact" && (input.normalize !== null || input.confirmWith !== null)) {
      throw new EditRefused(
        "An exact match cannot clean keys or confirm with other columns. Use normalized_id.",
      );
    }
    if (input.kind === "normalized_id" && input.normalize === null) {
      throw new EditRefused("A normalized_id match must say how keys are cleaned.");
    }
    const confirmWith =
      input.confirmWith === null
        ? null
        : {
            left: this.ref(input.confirmWith.left.datasetId, input.confirmWith.left.column),
            right: this.ref(input.confirmWith.right.datasetId, input.confirmWith.right.column),
          };
    if (
      confirmWith !== null &&
      (confirmWith.left.datasetId !== left.datasetId ||
        confirmWith.right.datasetId !== right.datasetId)
    ) {
      throw new EditRefused(
        "The confirming columns must be on the two datasets the match joins: confirmWith.left on the left key's dataset and confirmWith.right on the right key's.",
      );
    }
    const duplicate = this.plan.matches.find((match) => sameColumns(match, { left, right }));
    if (duplicate !== undefined) {
      throw new EditRefused(`Match ${duplicate.number} already links these two columns.`);
    }
    const slot = nextMatchSlot(this.plan);
    this.plan.matches.push({
      id: randomUUID(),
      status: "proposed",
      createdBy: "ai",
      number: slot.number,
      color: slot.color,
      left,
      right,
      kind: input.kind,
      normalize: input.normalize,
      confirmWith,
      note: input.note.slice(0, 2000),
      unmatched: input.unmatched,
      multiple: input.multiple,
    });
    this.edits += 1;
    return `Proposed match ${slot.number}: ${this.label(left)} with ${this.label(right)}.`;
  }

  addOutputColumn(input: { name: string; from: ColumnRef | null; formula: string | null }): string {
    const name = input.name.trim();
    if (name === "" || name.length > 200) {
      throw new EditRefused("An output column needs a name of 1 to 200 characters.");
    }
    if (
      this.plan.output.columns.some(
        (column) => column.name.trim().toLowerCase() === name.toLowerCase(),
      )
    ) {
      throw new EditRefused(`The output already has a column called "${name}".`);
    }
    if ((input.from === null) === (input.formula === null)) {
      throw new EditRefused("Give either a source column or a formula, not both.");
    }
    let column: OutputColumn;
    if (input.from !== null) {
      const from = this.ref(input.from.datasetId, input.from.column);
      column = {
        id: randomUUID(),
        status: "proposed",
        createdBy: "ai",
        name,
        source: { kind: "column", from, viaMatch: this.viaMatch(from.datasetId) },
      };
    } else {
      const problems = this.checkFormula(input.formula ?? "", this.plan, "output column");
      if (problems.length > 0) {
        throw new EditRefused(`The formula has problems: ${problems.join(" ")}`);
      }
      column = {
        id: randomUUID(),
        status: "proposed",
        createdBy: "ai",
        name,
        source: { kind: "formula", expression: input.formula ?? "" },
      };
    }
    this.plan.output.columns.push(column);
    this.edits += 1;
    return `Proposed output column "${name}".`;
  }

  addRowRule(input: {
    formula: string | null;
    column: ColumnRef | null;
    listedIn: ColumnRef | null;
    negate: boolean;
  }): string {
    let rule: RowRule;
    if (input.formula !== null) {
      const problems = this.checkFormula(input.formula, this.plan, "row rule");
      if (problems.length > 0) {
        throw new EditRefused(`The formula has problems: ${problems.join(" ")}`);
      }
      rule = {
        id: randomUUID(),
        status: "proposed",
        createdBy: "ai",
        kind: "where",
        expression: input.formula,
      };
    } else if (input.column !== null && input.listedIn !== null) {
      rule = {
        id: randomUUID(),
        status: "proposed",
        createdBy: "ai",
        kind: "in_dataset",
        column: this.ref(input.column.datasetId, input.column.column),
        listedIn: this.ref(input.listedIn.datasetId, input.listedIn.column),
        negate: input.negate,
      };
    } else {
      throw new EditRefused(
        "A row rule is either a formula, or a column with the column it must be listed in.",
      );
    }
    this.plan.output.rows.push(rule);
    this.edits += 1;
    return "Proposed a row rule.";
  }

  /** Removes a part the AI proposed and the user has not accepted yet. */
  withdraw(partId: string): string {
    const lists = [this.plan.matches, this.plan.output.columns, this.plan.output.rows] as const;
    for (const list of lists) {
      const index = list.findIndex((item) => item.id === partId);
      if (index >= 0) {
        if (list[index]?.status !== "proposed") {
          throw new EditRefused(
            "That part is confirmed. Only the user can remove it; tell them how.",
          );
        }
        list.splice(index, 1);
        this.edits += 1;
        return "Withdrawn.";
      }
    }
    throw new EditRefused("There is no part with that id.");
  }

  /**
   * The match a column of this dataset is brought across, in the join order
   * PLAN.md defines, from the main dataset or, while none is chosen, the
   * proposed one.
   */
  private viaMatch(datasetId: string): string | null {
    const { mainDatasetId, proposedMainDataset } = this.plan.output;
    const main = mainDatasetId ?? proposedMainDataset?.datasetId ?? null;
    return joinedVia(main, this.plan.matches).get(datasetId) ?? null;
  }

  /** The canvas as the model sees it: datasets with their columns, and the plan. */
  describe(): string {
    return JSON.stringify(
      {
        datasets: this.datasets.map((dataset) => ({
          id: dataset.id,
          name: dataset.name,
          path: dataset.path,
          rows: dataset.rowCount,
          columns: dataset.columns.map((column) => ({
            name: column.name,
            type: column.type,
            looks_like: column.shape,
            empty: Math.round(column.nullRate * 100) / 100,
            unique: Math.round(column.uniqueRate * 100) / 100,
          })),
        })),
        plan: this.plan,
      },
      null,
      1,
    );
  }
}
