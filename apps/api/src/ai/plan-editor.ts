import { randomUUID } from "node:crypto";
import {
  type BringSettings,
  type Card,
  type CardColumnRef,
  type CardState,
  CLASSIFY_PROMPT_VERSION,
  type CleanOps,
  type DerivedOrigin,
  EXTRACT_PROMPT_VERSION,
  fileNameSchema,
  type KeepDecisions,
  type KeepRule,
  liveColumns,
  type MatchRule,
  nextMatchSlot,
  type OutputFormat,
  orientedPairing,
  type Pairing,
  type Plan,
  type PlanDataset,
  PlanReader,
  planProblems,
  resolveColumn,
  ruleProblems,
  type SeveralPartners,
  STEP_LABELS,
  type Step,
  type SummaryKind,
  sameColumns,
  startsOf,
  type ValueType,
  withNewLexical,
} from "@crosswalk/contract";
import {
  type JoinCheckFor,
  joinCheckFor,
  type MatchEvidence,
  suggestCleaning,
} from "@crosswalk/contract/folder";

/** What the chat knows about one dataset: never a cell value. */
export interface ChatDataset {
  id: string;
  name: string;
  path: string;
  rowCount: number;
  confidential: boolean;
  columns: { name: string; type: string; shape: string; nullRate: number; uniqueRate: number }[];
}

/** A card as a formula on it sees it: its name and its columns that are not going away. */
export interface FormulaCard {
  name: string;
  columns: { name: string; shape: string | null }[];
}

/** The problems of a formula the chat wants to add to a card, in plain words. */
export type FormulaChecker = (expression: string, card: FormulaCard) => string[];

/** Thrown for a request the editor refuses. The message goes back to the model as the tool result. */
export class EditRefused extends Error {}

/** A step the chat asks for, before it is given an id and marked proposed. */
export type StepRequest =
  | { tool: "clean"; column: string; ops: CleanOps }
  | { tool: "formula"; name: string; expression: string }
  | {
      tool: "bring_over";
      far: string;
      columns: string[];
      pairing: Pairing;
      multiple: SeveralPartners;
      /** Only when every partner is kept: grow the card in place, or make a new card. */
      allRows: "in_place" | "new_card" | null;
    }
  | { tool: "keep"; rule: KeepRule }
  | { tool: "dedupe"; columns: string[] }
  | {
      tool: "sample";
      size: { kind: "rows"; rows: number } | { kind: "share"; share: number };
      seed: number;
    }
  | {
      tool: "classify";
      name: string;
      columns: string[];
      categories: string[];
      allowUnsure: boolean;
      allowOther: boolean;
      note: string;
      keepDecisions: KeepDecisions;
    }
  | {
      tool: "extract";
      name: string;
      columns: string[];
      field: string;
      valueType: ValueType;
      note: string;
      keepDecisions: KeepDecisions;
    };

/** A derived card the chat asks for, made from the source cards as they stand now. */
export type DerivedRequest =
  | { tool: "split"; from: string; column: string; alongWith: string[]; separator: string | null }
  | {
      tool: "count";
      from: string;
      groupBy: string[];
      summaries: { kind: SummaryKind; column: string | null; name: string }[];
    }
  | {
      tool: "spread";
      from: string;
      start: string;
      end: string;
      pattern: string;
      openEndYear: number;
    }
  | { tool: "stack"; from: string[] };

/** Problems every plan with a file still being filled has, which a proposal may leave. */
function expected(problem: string): boolean {
  return (
    problem.endsWith("has no columns yet.") ||
    problem === "Make an output file: nothing would be written."
  );
}

const PROPOSED = { status: "proposed", createdBy: "ai" } as const;

/**
 * Applies the chat's edits to a working copy of a plan. Every part it adds is
 * `proposed` and made by the AI, so the canvas draws it dashed until the user
 * accepts it, and so is a file name it names. It never changes or removes a
 * part the user confirmed, and it refuses any edit that would add a problem
 * to the plan, saying what it is.
 */
export class PlanEditor {
  private current: Plan;
  private readonly planDatasets: PlanDataset[];
  private readonly byId: Map<string, ChatDataset>;
  private edits = 0;

  constructor(
    plan: Plan,
    readonly datasets: ChatDataset[],
    private readonly checkFormula: FormulaChecker,
    /** The latest match evidence measured in the live session, counts only. */
    private readonly evidence: readonly MatchEvidence[] = [],
  ) {
    this.current = structuredClone(plan);
    this.byId = new Map(datasets.map((dataset) => [dataset.id, dataset]));
    this.planDatasets = datasets.map((dataset) => ({
      id: dataset.id,
      name: dataset.name,
      columns: dataset.columns.map((column) => column.name),
      confidential: dataset.confidential,
    }));
  }

  get plan(): Plan {
    return this.current;
  }

  get changed(): boolean {
    return this.edits > 0;
  }

  private reader(): PlanReader {
    return new PlanReader(this.current, this.planDatasets);
  }

  /** Makes a change, and takes it back when it adds a problem to the plan. */
  private commit(change: () => void, done: string): string {
    const before = new Set(planProblems(this.current, this.planDatasets));
    const kept = structuredClone(this.current);
    change();
    const fresh = planProblems(this.current, this.planDatasets).filter(
      (problem) => !before.has(problem) && !expected(problem),
    );
    if (fresh.length > 0) {
      this.current = kept;
      throw new EditRefused(`That would leave the plan with problems: ${fresh.join(" ")}`);
    }
    this.edits += 1;
    return done;
  }

  private cardName(cardId: string): string {
    const reader = this.reader();
    if (reader.card(cardId) === undefined) {
      throw new EditRefused(
        `There is no card with the id ${cardId}. Use a card id from the canvas JSON.`,
      );
    }
    return reader.name(cardId);
  }

  private state(cardId: string): CardState {
    this.cardName(cardId);
    return this.reader().final(cardId);
  }

  /** Checks a column of a card as it stands now, and gives its id as the card now names it. */
  private column(cardId: string, columnId: string, state = this.state(cardId)): string {
    const found = resolveColumn(state, columnId);
    if (found === undefined) {
      throw new EditRefused(
        `${this.reader().name(cardId)} has no column with the id "${columnId}". Copy column ids exactly from the canvas JSON.`,
      );
    }
    return found.id;
  }

  /** A column's name as its card now has it, for a column already checked. */
  private columnName(cardId: string, columnId: string): string {
    return resolveColumn(this.state(cardId), columnId)?.name ?? columnId;
  }

  /** The Plan's entry for a card, made for a dataset's card that has none yet. */
  private entry(cardId: string): Card {
    const listed = this.current.cards.find((card) => card.id === cardId);
    if (listed !== undefined) {
      return listed;
    }
    const info = this.reader().card(cardId);
    if (info === undefined) {
      throw new EditRefused(`There is no card with the id ${cardId}.`);
    }
    const made = structuredClone(info.card);
    this.current.cards.push(made);
    return made;
  }

  /** What a formula on a card sees, with each column's profile when it has one. */
  private formulaCard(cardId: string): FormulaCard {
    const shapes = this.shapes(cardId);
    return {
      name: this.cardName(cardId),
      columns: liveColumns(this.state(cardId)).map((column) => ({
        name: column.name,
        shape: shapes.get(column.id) ?? null,
      })),
    };
  }

  private checked(expression: string, cardId: string): string {
    const problems = this.checkFormula(expression, this.formulaCard(cardId));
    if (problems.length > 0) {
      throw new EditRefused(`The formula has problems: ${problems.join(" ")}`);
    }
    return expression;
  }

  /** The dataset a card's rows come from, following the first source of derived cards. */
  private rootDataset(cardId: string): ChatDataset | undefined {
    const reader = this.reader();
    const seen = new Set<string>();
    let id: string | undefined = cardId;
    while (id !== undefined && !seen.has(id)) {
      seen.add(id);
      const origin: Card["origin"] | undefined = reader.card(id)?.card.origin;
      if (origin === undefined) {
        return undefined;
      }
      if (origin.kind === "dataset") {
        return this.byId.get(origin.datasetId);
      }
      id = startsOf(origin)[0]?.cardId;
    }
    return undefined;
  }

  private shapes(cardId: string): Map<string, string> {
    const dataset = this.rootDataset(cardId);
    return new Map((dataset?.columns ?? []).map((column) => [column.name, column.shape]));
  }

  /** The join check for pairing a near card's rows with a far card's, on the plan as it is now. */
  joinCheckFor(near: string, far: string, pairing: Pairing): JoinCheckFor | null {
    return joinCheckFor(
      this.reader(),
      near,
      far,
      pairing,
      (datasetId) => this.byId.get(datasetId)?.columns,
    );
  }

  private lastStep(cardId: string): string | null {
    const info = this.reader().card(cardId);
    return info?.card.steps.at(-1)?.id ?? null;
  }

  addLink(input: {
    left: CardColumnRef;
    right: CardColumnRef;
    rule: MatchRule;
    note: string;
  }): string {
    const left = {
      cardId: input.left.cardId,
      columnId: this.column(input.left.cardId, input.left.columnId),
    };
    const right = {
      cardId: input.right.cardId,
      columnId: this.column(input.right.cardId, input.right.columnId),
    };
    if (left.cardId === right.cardId) {
      throw new EditRefused("A link joins columns of two different cards.");
    }
    const rule = withNewLexical(input.rule, [
      this.columnName(left.cardId, left.columnId),
      this.columnName(right.cardId, right.columnId),
    ]);
    const problems = ruleProblems(rule, "The link");
    if (problems.length > 0) {
      throw new EditRefused(problems.join(" "));
    }
    const duplicate = this.current.links.find((link) => sameColumns(link, { left, right }));
    if (duplicate !== undefined) {
      throw new EditRefused(`Link ${duplicate.number} already joins these two columns.`);
    }
    const slot = nextMatchSlot(this.current);
    const id = randomUUID();
    return this.commit(
      () => {
        this.current.links.push({
          id,
          ...PROPOSED,
          ...slot,
          left,
          right,
          rule,
          note: input.note.slice(0, 2000),
        });
      },
      `Proposed link ${slot.number} (id ${id}) between ${this.cardName(left.cardId)} and ${this.cardName(right.cardId)}.`,
    );
  }

  addStep(cardId: string, request: StepRequest): string {
    const name = this.cardName(cardId);
    const id = randomUUID();
    switch (request.tool) {
      case "classify":
      case "extract": {
        const columns = [...new Set(request.columns.map((column) => this.column(cardId, column)))];
        if (columns.length === 0) {
          throw new EditRefused(`Say which columns ${STEP_LABELS[request.tool]} reads.`);
        }
        const shared = {
          id,
          ...PROPOSED,
          name: request.name.trim(),
          columns,
          note: request.note.slice(0, 2000),
          keepDecisions: request.keepDecisions,
        };
        const step: Step =
          request.tool === "classify"
            ? {
                ...shared,
                tool: "classify",
                categories: request.categories.map((category) => category.trim()),
                allowUnsure: request.allowUnsure,
                allowOther: request.allowOther,
                promptVersion: CLASSIFY_PROMPT_VERSION,
              }
            : {
                ...shared,
                tool: "extract",
                field: request.field.trim(),
                valueType: request.valueType,
                promptVersion: EXTRACT_PROMPT_VERSION,
              };
        return this.commit(
          () => {
            this.entry(cardId).steps.push(step);
          },
          `Proposed ${request.tool === "classify" ? "a Classify" : "an Extract"} step (id ${id}) on ${name}, making "${shared.name}". The researcher chooses its model and agrees to what it sends on the estimate screen.`,
        );
      }
      case "clean": {
        const column = this.column(cardId, request.column);
        return this.commit(() => {
          this.entry(cardId).steps.push({
            id,
            ...PROPOSED,
            tool: "clean",
            column,
            ops: request.ops,
            restored: [],
          });
        }, `Proposed a Clean step (id ${id}) on ${name}.`);
      }
      case "formula": {
        const expression = this.checked(request.expression, cardId);
        return this.commit(() => {
          this.entry(cardId).steps.push({
            id,
            ...PROPOSED,
            tool: "formula",
            name: request.name.trim(),
            expression,
          });
        }, `Proposed a Formula step (id ${id}) on ${name}, making "${request.name.trim()}".`);
      }
      case "keep": {
        const rule: KeepRule =
          request.rule.kind === "where"
            ? { kind: "where", expression: this.checked(request.rule.expression, cardId) }
            : {
                ...request.rule,
                column: this.column(cardId, request.rule.column),
                other: {
                  cardId: request.rule.other.cardId,
                  columnId: this.column(request.rule.other.cardId, request.rule.other.columnId),
                },
              };
        return this.commit(() => {
          this.entry(cardId).steps.push({ id, ...PROPOSED, tool: "keep", rule });
        }, `Proposed a Keep step (id ${id}) on ${name}.`);
      }
      case "dedupe": {
        const columns = request.columns.map((column) => this.column(cardId, column));
        if (columns.length === 0) {
          throw new EditRefused("Dedupe needs at least one column.");
        }
        return this.commit(() => {
          this.entry(cardId).steps.push({ id, ...PROPOSED, tool: "dedupe", columns });
        }, `Proposed a Dedupe step (id ${id}) on ${name}.`);
      }
      case "sample":
        return this.commit(() => {
          this.entry(cardId).steps.push({
            id,
            ...PROPOSED,
            tool: "sample",
            size: request.size,
            seed: request.seed,
          });
        }, `Proposed a Sample step (id ${id}) on ${name}, with the seed ${request.seed}.`);
      case "bring_over":
        return this.bringOver(cardId, request, id);
    }
  }

  private bringOver(
    cardId: string,
    request: Extract<StepRequest, { tool: "bring_over" }>,
    id: string,
  ): string {
    const name = this.cardName(cardId);
    const farName = this.cardName(request.far);
    if (request.far === cardId) {
      throw new EditRefused("A Bring over brings columns from another card.");
    }
    const columns = request.columns.map((column) => this.column(request.far, column));
    if (columns.length === 0) {
      throw new EditRefused("Say which columns to bring over.");
    }
    let slot = nextMatchSlot(this.current);
    let pairing = request.pairing;
    if (request.pairing.kind === "link") {
      const linkId = request.pairing.linkId;
      const link = this.current.links.find((item) => item.id === linkId);
      if (orientedPairing(this.current, request.pairing, cardId, request.far) === null || !link) {
        throw new EditRefused(
          `There is no link with the id ${linkId} between ${name} and ${farName}.`,
        );
      }
      slot = { number: link.number, color: link.color };
    } else {
      const near = this.column(cardId, request.pairing.left);
      const far = this.column(request.far, request.pairing.right);
      pairing = {
        ...request.pairing,
        rule: withNewLexical(request.pairing.rule, [
          this.columnName(cardId, near),
          this.columnName(request.far, far),
        ]),
      };
      const problems = ruleProblems(pairing.rule, "The Bring over");
      if (problems.length > 0) {
        throw new EditRefused(problems.join(" "));
      }
    }
    const settings: BringSettings = {
      far: request.far,
      columns,
      pairing,
      multiple: request.multiple,
      ...slot,
    };
    if (request.multiple === "all" && request.allRows === null) {
      throw new EditRefused(
        "Keeping every partner changes what one row is, so say whether to grow the card in place (in_place) or make a new card (new_card). Ask the researcher if they did not say.",
      );
    }
    if (request.multiple === "all" && request.allRows === "new_card") {
      const afterStep = this.lastStep(cardId);
      return this.commit(() => {
        this.current.cards.push({
          id,
          ...PROPOSED,
          name: `${name} with ${farName}`,
          origin: {
            kind: "bring_over",
            from: { cardId, afterStep },
            ...settings,
            multiple: "all",
            restored: [],
          },
          steps: [],
        });
      }, `Proposed a new card (id ${id}) with one row per row of ${name} and its partner in ${farName}.`);
    }
    return this.commit(
      () => {
        this.entry(cardId).steps.push({
          id,
          ...PROPOSED,
          tool: "bring_over",
          ...settings,
          restored: [],
        });
      },
      `Proposed a Bring over step (id ${id}) on ${name}, from ${farName}, pairing rows ${request.pairing.kind === "link" ? "through the link" : `by ${request.pairing.rule.kind}`} and taking ${request.multiple === "all" ? "every partner, growing the card in place" : `${request.multiple} for several partners`}.`,
    );
  }

  addDerivedCard(name: string, request: DerivedRequest): string {
    const trimmed = name.trim().slice(0, 200) || "New card";
    const id = randomUUID();
    const start = (cardId: string) => {
      this.cardName(cardId);
      return { cardId, afterStep: this.lastStep(cardId) };
    };
    let origin: DerivedOrigin;
    switch (request.tool) {
      case "split":
        origin = {
          kind: "split",
          from: start(request.from),
          column: this.column(request.from, request.column),
          alongWith: request.alongWith.map((column) => this.column(request.from, column)),
          separator: request.separator ?? "\n",
        };
        break;
      case "count":
        origin = {
          kind: "count",
          from: start(request.from),
          groupBy: request.groupBy.map((column) => this.column(request.from, column)),
          summaries: request.summaries.map((summary) => ({
            id: randomUUID(),
            kind: summary.kind,
            column: summary.column === null ? null : this.column(request.from, summary.column),
            name: summary.name,
          })),
        };
        break;
      case "spread":
        origin = {
          kind: "spread",
          from: start(request.from),
          start: this.column(request.from, request.start),
          end: this.column(request.from, request.end),
          pattern: request.pattern,
          openEndYear: request.openEndYear,
        };
        break;
      case "stack":
        if (request.from.length < 2) {
          throw new EditRefused("Stack puts two or more cards on top of each other.");
        }
        origin = { kind: "stack", from: request.from.map(start) };
        break;
    }
    const done = this.commit(() => {
      this.current.cards.push({ id, ...PROPOSED, name: trimmed, origin, steps: [] });
    }, `Proposed the card "${trimmed}" (id ${id}).`);
    // The new card's columns are named, so later calls can use them in the same turn.
    const columns = liveColumns(this.reader().final(id))
      .map((column) => `"${column.name}" (column id ${column.id})`)
      .join(", ");
    return `${done} Its columns: ${columns}.`;
  }

  /** Proposes a confidential mark. The chat can add a mark, never remove one. */
  markConfidential(cardId: string, columnId: string | null): string {
    const name = this.cardName(cardId);
    const column = columnId === null ? null : this.column(cardId, columnId);
    if (this.current.marks.some((mark) => mark.cardId === cardId && mark.columnId === column)) {
      throw new EditRefused("That is already marked confidential.");
    }
    const id = randomUUID();
    return this.commit(
      () => {
        this.current.marks.push({ id, ...PROPOSED, cardId, columnId: column });
      },
      `Proposed marking ${column === null ? `every column of ${name}` : `a column of ${name}`} confidential (id ${id}).`,
    );
  }

  addOutputFile(input: { fileName: string; format: OutputFormat; cardId: string | null }): string {
    const fileName = this.fileName(input.fileName);
    if (
      this.current.outputs.some(
        (file) => file.fileName.trim().toLowerCase() === fileName.trim().toLowerCase(),
      )
    ) {
      throw new EditRefused(`There is already a file called ${fileName}.`);
    }
    if (input.cardId !== null) {
      this.cardName(input.cardId);
    }
    const id = randomUUID();
    return this.commit(() => {
      this.current.outputs.push({
        id,
        ...PROPOSED,
        fileName,
        format: input.format,
        cardId: input.cardId,
        columns: [],
        order: [],
      });
    }, `Proposed the file ${fileName}.${input.format} (id ${id}). Add its columns with add_output_column.`);
  }

  addOutputColumn(input: {
    outputId: string;
    cardId: string;
    columnId: string;
    name: string | null;
  }): string {
    const file = this.current.outputs.find((item) => item.id === input.outputId);
    if (file === undefined) {
      throw new EditRefused(`There is no output file with the id ${input.outputId}.`);
    }
    const cardName = this.cardName(input.cardId);
    if (file.cardId !== null && file.cardId !== input.cardId) {
      throw new EditRefused(
        `The file ${file.fileName} is made from ${this.cardName(file.cardId)}, not ${cardName}. Bring the column over onto ${this.cardName(file.cardId)} first with add_step bring_over, then add the brought column.`,
      );
    }
    if (file.cardId === null && file.status !== "proposed") {
      throw new EditRefused(
        `The researcher made the file ${file.fileName} and has not put a column on it yet, so which card it is made from is theirs to choose. Propose a new file with add_output_file instead, or tell them which column to put on it first.`,
      );
    }
    const columnId = this.column(input.cardId, input.columnId);
    if (file.columns.some((column) => column.columnId === columnId)) {
      throw new EditRefused(`The file ${file.fileName} already has that column.`);
    }
    const name = input.name === null ? null : input.name.trim().slice(0, 200) || null;
    const id = randomUUID();
    return this.commit(() => {
      const target = this.current.outputs.find((item) => item.id === input.outputId);
      if (target !== undefined) {
        target.cardId = input.cardId;
        target.columns.push({ id, ...PROPOSED, columnId, name });
      }
    }, `Proposed a column of ${file.fileName} (id ${id}).`);
  }

  /**
   * Proposes a name and format for a file. The file keeps the ones the user
   * chose until they accept the proposal; a later proposal replaces this one.
   */
  setOutputFile(input: { outputId: string; fileName: string; format: OutputFormat }): string {
    const file = this.current.outputs.find((item) => item.id === input.outputId);
    if (file === undefined) {
      throw new EditRefused(`There is no output file with the id ${input.outputId}.`);
    }
    const fileName = this.fileName(input.fileName);
    if (file.fileName === fileName && file.format === input.format) {
      throw new EditRefused(`That file is already written as ${fileName}.${input.format}.`);
    }
    return this.commit(() => {
      const target = this.current.outputs.find((item) => item.id === input.outputId);
      if (target !== undefined) {
        target.proposedFile = {
          status: "proposed",
          createdBy: "ai",
          fileName,
          format: input.format,
        };
      }
    }, `Proposed writing it as ${fileName}.${input.format}. It stays ${file.fileName}.${file.format} until the researcher accepts.`);
  }

  private fileName(fileName: string): string {
    const checked = fileNameSchema.safeParse(fileName);
    if (!checked.success) {
      throw new EditRefused(checked.error.issues[0]?.message ?? "That is not a valid file name.");
    }
    return checked.data;
  }

  /** Removes a part the AI proposed and the user has not accepted yet. */
  withdraw(partId: string): string {
    const plan = this.current;
    const lists: { id: string; status: string; createdBy: string }[][] = [
      plan.links,
      plan.cards,
      ...plan.cards.map((card) => card.steps as Step[]),
      plan.outputs,
      ...plan.outputs.map((file) => file.columns),
      plan.marks,
    ];
    for (const list of lists) {
      const index = list.findIndex((item) => item.id === partId);
      const found = list[index];
      if (found === undefined) {
        continue;
      }
      if (found.status !== "proposed" || found.createdBy !== "ai") {
        throw new EditRefused(
          "That part is not a proposal of yours. Only the researcher can remove it; tell them how.",
        );
      }
      const children: { status: string; createdBy: string }[] = [
        ...(plan.cards.find((card) => card.id === partId)?.steps ?? []),
        ...(plan.outputs.find((file) => file.id === partId)?.columns ?? []),
      ];
      if (children.some((child) => child.status !== "proposed" || child.createdBy !== "ai")) {
        throw new EditRefused(
          "That part holds something the researcher confirmed or made. Only the researcher can remove it; tell them how.",
        );
      }
      return this.commit(() => {
        list.splice(index, 1);
      }, "Withdrawn.");
    }
    throw new EditRefused("There is no part with that id.");
  }

  /** The canvas as the model sees it: cards with their columns by profile, and the plan. */
  describe(): string {
    const reader = this.reader();
    return JSON.stringify(
      {
        cards: reader.cards.map((info) => {
          const { card } = info;
          const dataset =
            card.origin.kind === "dataset" ? this.byId.get(card.origin.datasetId) : null;
          const profiles = new Map(
            (this.rootDataset(card.id)?.columns ?? []).map((column) => [column.name, column]),
          );
          return {
            id: card.id,
            name: info.name,
            made_by:
              card.origin.kind === "dataset"
                ? { dataset: dataset?.path ?? null, rows: dataset?.rowCount ?? null }
                : {
                    tool: card.origin.kind,
                    from: startsOf(card.origin).map((start) => start.cardId),
                  },
            status: card.status,
            last_step: card.steps.at(-1)?.id ?? null,
            columns: liveColumns(reader.final(card.id)).map((column) => {
              const profile = profiles.get(column.id);
              return {
                id: column.id,
                name: column.name,
                ...(profile === undefined
                  ? {}
                  : {
                      type: profile.type,
                      looks_like: profile.shape,
                      empty: Math.round(profile.nullRate * 100) / 100,
                      unique: Math.round(profile.uniqueRate * 100) / 100,
                    }),
                ...(column.confidential ? { confidential: true } : {}),
              };
            }),
          };
        }),
        ...(this.evidence.length > 0 ? { match_evidence: this.describeEvidence(reader) } : {}),
        plan: this.current,
      },
      null,
      1,
    );
  }

  /**
   * The match evidence for columns still on the canvas, with the links and
   * Bring overs that pair by them, the counts under each cleaning, and the
   * cleaning that fits best. Counts only, never a key or a cell.
   */
  private describeEvidence(reader: PlanReader) {
    const plan = this.current;
    return this.evidence
      .filter((item) => reader.card(item.near) !== undefined && reader.card(item.far) !== undefined)
      .map((item) => {
        const pairs = (pairing: Pairing, near: string, far: string) =>
          pairing.kind === "columns" &&
          near === item.near &&
          far === item.far &&
          pairing.left === item.left &&
          pairing.right === item.right;
        const links = plan.links
          .filter(
            (link) =>
              (link.left.cardId === item.near &&
                link.left.columnId === item.left &&
                link.right.cardId === item.far &&
                link.right.columnId === item.right) ||
              (link.left.cardId === item.far &&
                link.left.columnId === item.right &&
                link.right.cardId === item.near &&
                link.right.columnId === item.left),
          )
          .map((link) => link.id);
        const bringOvers = plan.cards.flatMap((card) => [
          ...card.steps
            .filter((step) => step.tool === "bring_over" && pairs(step.pairing, card.id, step.far))
            .map((step) => step.id),
          ...(card.origin.kind === "bring_over" &&
          pairs(card.origin.pairing, card.origin.from.cardId, card.origin.far)
            ? [card.id]
            : []),
        ]);
        const suggestion = suggestCleaning(item.counts);
        return {
          near_card: item.near,
          near_column: item.left,
          far_card: item.far,
          far_column: item.right,
          kind: item.kind,
          used_by: [...links, ...bringOvers],
          cleanings: item.counts.map((count) => ({
            cleaning: count.cleaning?.cleaning ?? null,
            ...(count.error === null
              ? {
                  near_rows: count.nearRows,
                  matched_rows: count.matchedRows,
                  rows_with_several_partners: count.multipleRows,
                  unmatched_rows: count.unmatchedRows,
                  near_keys: count.nearKeys ?? null,
                  far_keys: count.farKeys ?? null,
                  matched_keys: count.matchedKeys ?? null,
                  keys_meeting_several_far_keys: count.multipleKeys ?? null,
                }
              : { error: count.error }),
          })),
          suggested: suggestion.best,
          merges_names: suggestion.merging,
        };
      });
  }
}
