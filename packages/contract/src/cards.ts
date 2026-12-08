import { classifyChoices, knownPromptVersion, madeColumns } from "./ai-steps";
import { checkFormula, columnsUsed, isDatePattern } from "./formula";
import { findModel, type RowShape } from "./models";
import {
  AI_MATCH_PROMPT_VERSION,
  type AiRowStep,
  type BringSettings,
  bringOvers,
  type Card,
  type CardOrigin,
  keptDecisions,
  LEXICAL_VERSION,
  type Link,
  MATCH_WRITER_VERSION,
  type MatchKind,
  type MatchRule,
  orientedPairing,
  type Plan,
  type RunChoices,
  type Start,
  type Step,
  sameColumns,
  startsOf,
  type ValueType,
} from "./plan";

/**
 * Cards as they stand after their steps, worked out from the Plan alone.
 *
 * This is the part of packages/contract/PLAN.md that needs no data: which
 * columns each card has at each point, which of them are going away, what
 * each step names, and what is wrong. The runtime follows the same rules on
 * the files; the shared cases in fixtures/tools.json hold both to them.
 */

/** What the Plan needs to know about a dataset. */
export interface PlanDataset {
  id: string;
  name: string;
  columns: string[];
  /** Marked confidential when it was sent, which marks every column. */
  confidential?: boolean;
}

/** A column on a card at some point of its steps. */
export interface CardColumn {
  id: string;
  name: string;
  /** The step or derived card that made it; null for a column the card started with. */
  madeBy: string | null;
  /** The new column that took its place, while this one is going away. */
  replacedBy: string | null;
  /** The column this new one took the place of, so it wears a "New" tag. */
  replaces: string | null;
  /** The number and colour of the link or Bring over it came through. */
  wears: { number: number; color: number } | null;
  /** Made by a Formula step. */
  formula: boolean;
  /** Its values never leave the user's machine. */
  confidential: boolean;
  /** What its values are, for a column Classify or Extract made: text, numbers, or dates. */
  valueType?: ValueType;
  /**
   * The name a Stack pairs it by, when that is not its name: the name it would
   * have if no column had been restored, or null for a restored column, which
   * a Stack keeps apart from the columns it pairs.
   */
  pairsAs?: string | null;
}

function pairName(column: CardColumn): string | null {
  return column.pairsAs === undefined ? column.name : column.pairsAs;
}

function keptApart(state: CardState, columnId: string): CardState {
  return {
    ...state,
    columns: state.columns.map((column) =>
      column.id === columnId ? { ...column, pairsAs: null } : column,
    ),
  };
}

/** A card as it stands at one point of its steps. */
export interface CardState {
  columns: CardColumn[];
  /** Where each column that went away now points. */
  redirects: Map<string, string>;
}

export interface CardInfo {
  card: Card;
  /** True for a dataset's card that the Plan has no entry for yet. */
  implicit: boolean;
  /** The name the canvas shows. */
  name: string;
}

const NO_STATE: CardState = { columns: [], redirects: new Map() };

/** The columns a card shows that are not going away. */
export function liveColumns(state: CardState): CardColumn[] {
  return state.columns.filter((column) => column.replacedBy === null);
}

/** The column an id names on a card now, following the columns that went away. */
export function resolveColumn(state: CardState, columnId: string): CardColumn | undefined {
  let current = columnId;
  for (let hops = 0; hops < 1000; hops += 1) {
    const next = state.redirects.get(current);
    if (next === undefined) {
      break;
    }
    current = next;
  }
  return state.columns.find((column) => column.id === current && column.replacedBy === null);
}

function key(name: string): string {
  return name.trim().toLowerCase();
}

/** A name the card does not have yet: the name itself, or with a number after it. */
export function freeName(taken: readonly string[], name: string): string {
  const keys = new Set(taken.map(key));
  if (!keys.has(key(name))) {
    return name;
  }
  for (let number = 2; ; number += 1) {
    const candidate = `${name} ${number}`;
    if (!keys.has(key(candidate))) {
      return candidate;
    }
  }
}

/** The tool of a step, in words. */
export const STEP_LABELS: Record<Step["tool"], string> = {
  clean: "Clean",
  formula: "Formula",
  bring_over: "Bring over",
  classify: "Classify",
  extract: "Extract",
  keep: "Keep",
  dedupe: "Dedupe",
  sample: "Sample",
};

/** The tool of a derived card, in words. */
export const ORIGIN_LABELS: Record<Exclude<CardOrigin["kind"], "dataset">, string> = {
  split: "Split",
  count: "Count",
  spread: "Spread over years",
  stack: "Stack",
  bring_over: "Bring over",
};

/** Whether a Clean only renames, which changes the column's name in place. */
export function cleanOnlyRenames(step: Extract<Step, { tool: "clean" }>): boolean {
  const { ops } = step;
  return (
    ops.rename !== null &&
    !ops.trim &&
    ops.case === null &&
    ops.padZerosTo === null &&
    !ops.stripPunctuation &&
    !ops.stripLegalSuffixes &&
    !ops.standardizeNames &&
    ops.parseDate === null &&
    !ops.takeYear
  );
}

/**
 * Reads a Plan's cards: what each has at each point, and what is wrong.
 * Each card's state is worked out once.
 */
export class PlanReader {
  readonly cards: CardInfo[];
  private readonly byId: Map<string, CardInfo>;
  private readonly datasets: Map<string, PlanDataset>;
  private readonly memo = new Map<string, CardState>();
  private readonly visiting = new Set<string>();
  private readonly found: string[] = [];
  private readonly selfDependent = new Set<string>();

  constructor(
    readonly plan: Plan,
    datasets: readonly PlanDataset[],
  ) {
    this.datasets = new Map(datasets.map((dataset) => [dataset.id, dataset]));
    const listed = new Set(plan.cards.map((card) => card.id));
    const named = (card: Card): string => {
      if (card.origin.kind === "dataset") {
        return this.datasets.get(card.origin.datasetId)?.name ?? card.name ?? "a removed dataset";
      }
      return card.name ?? `${ORIGIN_LABELS[card.origin.kind]} card`;
    };
    this.cards = [
      ...plan.cards.map((card) => ({ card, implicit: false, name: named(card) })),
      ...datasets
        .filter((dataset) => !listed.has(dataset.id))
        .map(
          (dataset): CardInfo => ({
            card: {
              id: dataset.id,
              status: "confirmed",
              createdBy: "user",
              name: null,
              origin: { kind: "dataset", datasetId: dataset.id },
              steps: [],
            },
            implicit: true,
            name: dataset.name,
          }),
        ),
    ];
    this.byId = new Map(this.cards.map((info) => [info.card.id, info]));
  }

  card(cardId: string): CardInfo | undefined {
    return this.byId.get(cardId);
  }

  name(cardId: string): string {
    return this.byId.get(cardId)?.name ?? "a removed card";
  }

  /** A card as it stands after all its steps. */
  final(cardId: string): CardState {
    const info = this.byId.get(cardId);
    return info === undefined ? NO_STATE : this.at(cardId, info.card.steps.length);
  }

  /** A card as it stands just after the step with this id, or before any with null. */
  after(start: Start): CardState | null {
    const info = this.byId.get(start.cardId);
    if (info === undefined) {
      return null;
    }
    if (start.afterStep === null) {
      return this.at(start.cardId, 0);
    }
    const index = info.card.steps.findIndex((step) => step.id === start.afterStep);
    return index < 0 ? null : this.at(start.cardId, index + 1);
  }

  /** A card as it stands after its first `count` steps. */
  at(cardId: string, count: number): CardState {
    const memoKey = `${cardId}\u0000${count}`;
    const known = this.memo.get(memoKey);
    if (known !== undefined) {
      return known;
    }
    const info = this.byId.get(cardId);
    if (info === undefined) {
      return NO_STATE;
    }
    if (this.visiting.has(memoKey)) {
      this.selfDependent.add(cardId);
      return NO_STATE;
    }
    this.visiting.add(memoKey);
    let state: CardState;
    if (count === 0) {
      state = this.start(info);
    } else {
      const before = this.at(cardId, count - 1);
      const step = info.card.steps[count - 1];
      state = step === undefined ? before : this.apply(info, before, step, count);
    }
    this.visiting.delete(memoKey);
    this.memo.set(memoKey, state);
    return state;
  }

  private say(problem: string): void {
    if (!this.found.includes(problem)) {
      this.found.push(problem);
    }
  }

  private confidentialMarks(cardId: string): { card: boolean; columns: Set<string> } {
    const marks = this.plan.marks.filter((mark) => mark.cardId === cardId);
    return {
      card: marks.some((mark) => mark.columnId === null),
      columns: new Set(marks.flatMap((mark) => (mark.columnId === null ? [] : [mark.columnId]))),
    };
  }

  private start(info: CardInfo): CardState {
    const { card } = info;
    const origin = card.origin;
    const marks = this.confidentialMarks(card.id);
    const marked = (column: CardColumn): CardColumn => ({
      ...column,
      confidential: column.confidential || marks.card || marks.columns.has(column.id),
    });
    if (origin.kind === "dataset") {
      const dataset = this.datasets.get(origin.datasetId);
      if (dataset === undefined) {
        this.say(`The card ${info.name} is made from a dataset that is no longer on the canvas.`);
        return NO_STATE;
      }
      if (card.id !== origin.datasetId) {
        this.say(`The card of ${dataset.name} must have the dataset's id.`);
      }
      return {
        columns: dataset.columns.map((name) =>
          marked({
            id: name,
            name,
            madeBy: null,
            replacedBy: null,
            replaces: null,
            wears: null,
            formula: false,
            confidential: dataset.confidential === true,
          }),
        ),
        redirects: new Map(),
      };
    }
    const label = `The ${ORIGIN_LABELS[origin.kind]} card ${info.name}`;
    const sources = startsOf(origin).map((start) => {
      if (!this.byId.has(start.cardId)) {
        this.say(`${label} is made from a card that is no longer on the canvas.`);
        return null;
      }
      const state = this.after(start);
      if (state === null) {
        this.say(`${label} starts after a step that ${this.name(start.cardId)} no longer has.`);
      }
      return state;
    });
    const carried = (state: CardState | null): CardColumn[] =>
      state === null
        ? []
        : liveColumns(state).map((column) => ({ ...column, replacedBy: null, replaces: null }));
    const need = (state: CardState | null, columnId: string, what: string): CardColumn | null => {
      if (state === null) {
        return null;
      }
      const column = resolveColumn(state, columnId);
      if (column === undefined) {
        this.say(`${label} uses ${what} that its source card no longer has.`);
        return null;
      }
      return column;
    };
    const source = sources[0] ?? null;
    let columns: CardColumn[];
    switch (origin.kind) {
      case "split": {
        need(source, origin.column, "a column");
        for (const along of origin.alongWith) {
          need(source, along, "a column");
        }
        columns = carried(source);
        break;
      }
      case "count": {
        const groups = origin.groupBy.flatMap((columnId) => {
          const column = need(source, columnId, "a column");
          return column === null ? [] : [{ ...column, replacedBy: null, replaces: null }];
        });
        const summaries = origin.summaries.map((summary): CardColumn => {
          let confidential = false;
          if (summary.kind !== "rows") {
            if (summary.column === null) {
              this.say(`${label} has a summary that needs a column.`);
            }
            const column =
              summary.column === null ? null : need(source, summary.column, "a column");
            confidential = column?.confidential ?? false;
          }
          return {
            id: summary.id,
            name: summary.name,
            madeBy: card.id,
            replacedBy: null,
            replaces: null,
            wears: null,
            formula: false,
            confidential,
          };
        });
        if (new Set(groups.map((column) => column.id)).size < groups.length) {
          this.say(`${label} groups by the same column twice.`);
        }
        const names = new Set(groups.map((column) => key(column.name)));
        for (const summary of summaries) {
          if (names.has(key(summary.name))) {
            this.say(
              `${label} makes a column called "${summary.name}", which the card already has.`,
            );
          }
          names.add(key(summary.name));
        }
        columns = [...groups, ...summaries];
        break;
      }
      case "spread": {
        if (!isDatePattern(origin.pattern)) {
          this.say(`${label} reads dates with a pattern that must use YYYY, MM, and DD once each.`);
        }
        const start = need(source, origin.start, "a start date");
        const end = need(source, origin.end, "an end date");
        const base = carried(source);
        const taken = base.map((column) => column.name);
        const year = freeName(taken, "year");
        const confidential = (start?.confidential ?? false) || (end?.confidential ?? false);
        const made = (suffix: string, name: string): CardColumn => ({
          id: `${card.id}:${suffix}`,
          name,
          madeBy: card.id,
          replacedBy: null,
          replaces: null,
          wears: null,
          formula: false,
          confidential,
        });
        columns = [
          ...base,
          made("year", year),
          made("open", freeName([...taken, year], "still open")),
        ];
        break;
      }
      case "stack": {
        origin.from.forEach((start, index) => {
          const seen = new Set<string>();
          for (const column of carried(sources[index] ?? null)) {
            const pair = pairName(column);
            const found = `${pair === null}:${pair ?? column.name}`;
            if (seen.has(found)) {
              this.say(
                `${label} pairs two columns of ${this.name(start.cardId)} as "${pair ?? column.name}", so it cannot tell which to stack.`,
              );
            }
            seen.add(found);
          }
        });
        const paired = stackColumns(sources.map(carried));
        const names = paired.map((column) => column.name);
        columns = [
          ...paired.map(
            (column): CardColumn => ({
              id: column.restored
                ? `${card.id}:restored:${column.key}`
                : `${card.id}:name:${column.key}`,
              name: column.name,
              madeBy: null,
              replacedBy: null,
              replaces: null,
              wears: null,
              formula: false,
              confidential: column.confidential,
              pairsAs: column.restored ? null : undefined,
            }),
          ),
          {
            id: `${card.id}:source`,
            name: freeName(names, "source card"),
            madeBy: card.id,
            replacedBy: null,
            replaces: null,
            wears: null,
            formula: false,
            confidential: false,
          },
        ];
        break;
      }
      case "bring_over": {
        const state: CardState = { columns: carried(source), redirects: new Map() };
        const brought = this.bring(
          info,
          state,
          origin,
          card.id,
          origin.restored,
          origin.from.cardId,
          label,
        );
        return { columns: brought.columns.map(marked), redirects: brought.redirects };
      }
    }
    return { columns: columns.map(marked), redirects: new Map() };
  }

  private apply(info: CardInfo, before: CardState, step: Step, count: number): CardState {
    const label = `Step ${count} on ${info.name} (${STEP_LABELS[step.tool]})`;
    const need = (columnId: string, what = "a column"): CardColumn | null => {
      const column = resolveColumn(before, columnId);
      if (column === undefined) {
        this.say(
          `${label} uses ${what} that an earlier step removed, or that the card no longer has.`,
        );
        return null;
      }
      return column;
    };
    const marks = this.confidentialMarks(info.card.id);
    const markedId = (columnId: string) => marks.card || marks.columns.has(columnId);
    switch (step.tool) {
      case "clean": {
        const target = need(step.column);
        if (target === null) {
          return before;
        }
        const keepOld = !cleanOnlyRenames(step) && step.restored.includes(target.id);
        const rename = step.ops.rename;
        if (
          rename !== null &&
          liveColumns(before).some(
            (column) => (keepOld || column.id !== target.id) && key(column.name) === key(rename),
          )
        ) {
          this.say(`${label} renames a column to "${rename}", which the card already has.`);
        }
        if (cleanOnlyRenames(step)) {
          return {
            columns: before.columns.map((column) =>
              column.id === target.id
                ? {
                    ...column,
                    name: step.ops.rename ?? column.name,
                    pairsAs: column.pairsAs === null ? null : undefined,
                  }
                : column,
            ),
            redirects: before.redirects,
          };
        }
        if (step.ops.parseDate !== null && !isDatePattern(step.ops.parseDate)) {
          this.say(`${label} reads dates with a pattern that must use YYYY, MM, and DD once each.`);
        }
        const live = liveColumns(before).map((column) => column.name);
        const name =
          step.ops.rename ?? (keepOld ? freeName(live, `${target.name} (cleaned)`) : target.name);
        const made: CardColumn = {
          id: step.id,
          name,
          madeBy: step.id,
          replacedBy: null,
          replaces: keepOld ? null : target.id,
          wears: target.wears,
          formula: false,
          confidential: target.confidential || markedId(step.id),
          pairsAs:
            step.ops.rename !== null ? undefined : keepOld ? pairName(target) : target.pairsAs,
        };
        const after = insertAfter(before, target.id, [made], keepOld ? [] : [[target.id, step.id]]);
        return keepOld ? keptApart(after, target.id) : after;
      }
      case "formula": {
        const live = liveColumns(before);
        for (const problem of checkFormula(step.expression, {
          card: { name: info.name, columns: live.map((column) => column.name) },
        })) {
          this.say(`${label}: ${problem}`);
        }
        if (live.some((column) => key(column.name) === key(step.name))) {
          this.say(`${label} makes a column called "${step.name}", which the card already has.`);
        }
        const used = new Set(columnsUsed(step.expression, info.name).map(key));
        return {
          columns: [
            ...before.columns,
            {
              id: step.id,
              name: step.name,
              madeBy: step.id,
              replacedBy: null,
              replaces: null,
              wears: null,
              formula: true,
              confidential:
                live.some((column) => used.has(key(column.name)) && column.confidential) ||
                markedId(step.id),
            },
          ],
          redirects: before.redirects,
        };
      }
      case "bring_over":
        return this.bring(info, before, step, step.id, step.restored, info.card.id, label);
      case "classify":
      case "extract":
        return this.askRows(before, step, label, need, markedId);
      case "keep": {
        const rule = step.rule;
        if (rule.kind === "where") {
          for (const problem of checkFormula(rule.expression, {
            card: { name: info.name, columns: liveColumns(before).map((column) => column.name) },
          })) {
            this.say(`${label}: ${problem}`);
          }
        } else {
          need(rule.column);
          if (!this.byId.has(rule.other.cardId)) {
            this.say(`${label} keeps rows found in a card that is no longer on the canvas.`);
          } else if (
            resolveColumn(this.final(rule.other.cardId), rule.other.columnId) === undefined
          ) {
            this.say(
              `${label} keeps rows found in a column ${this.name(rule.other.cardId)} no longer has.`,
            );
          }
        }
        return before;
      }
      case "dedupe":
        for (const columnId of step.columns) {
          need(columnId);
        }
        return before;
      case "sample":
        return before;
    }
  }

  /**
   * Classify or Extract: a new column of each row's answer, and its
   * confidence and reason when the step keeps its decisions in the output.
   * Every new column is confidential when any column the step reads is.
   */
  private askRows(
    before: CardState,
    step: AiRowStep,
    label: string,
    need: (columnId: string) => CardColumn | null,
    markedId: (columnId: string) => boolean,
  ): CardState {
    const read = step.columns.flatMap((columnId) => need(columnId) ?? []);
    if (new Set(read.map((column) => column.id)).size < read.length) {
      this.say(`${label} reads the same column twice.`);
    }
    const confidential = read.some((column) => column.confidential);
    if (step.promptVersion !== knownPromptVersion(step)) {
      this.say(
        `${label} asks the AI with a prompt this version of Crosswalk does not know. Make the step again.`,
      );
    }
    if (step.tool === "classify") {
      const seen = new Set<string>();
      for (const category of classifyChoices(step)) {
        if (seen.has(key(category))) {
          this.say(`${label} offers the category "${category}" twice.`);
        }
        seen.add(key(category));
      }
      if (step.categories.some((category) => category.trim() === "")) {
        this.say(`${label} has a category with no name.`);
      }
    } else if (step.field.trim() === "") {
      this.say(`${label} needs to say what field it finds in each row.`);
    }
    const live = liveColumns(before);
    if (live.some((column) => key(column.name) === key(step.name))) {
      this.say(`${label} makes a column called "${step.name}", which the card already has.`);
    }
    const taken = live.map((column) => column.name);
    const made = madeColumns(step).map((column, index): CardColumn => {
      const name = index === 0 ? column.name : freeName(taken, column.name);
      taken.push(name);
      const id = `${step.id}:${column.suffix}`;
      return {
        id,
        name,
        madeBy: step.id,
        replacedBy: null,
        replaces: null,
        wears: null,
        formula: false,
        confidential: confidential || markedId(id),
        valueType: column.valueType,
      };
    });
    return { columns: [...before.columns, ...made], redirects: before.redirects };
  }

  /** A Bring over onto `state`, as a step on its near card or as a new card. */
  private bring(
    info: CardInfo,
    state: CardState,
    settings: BringSettings,
    madeBy: string,
    restored: readonly string[],
    nearCardId: string,
    label: string,
  ): CardState {
    const farInfo = this.byId.get(settings.far);
    if (farInfo === undefined) {
      this.say(`${label} brings columns from a card that is no longer on the canvas.`);
      return state;
    }
    if (settings.far === nearCardId) {
      this.say(`${label} brings columns from its own card.`);
      return state;
    }
    const far = this.final(settings.far);
    const marks = this.confidentialMarks(info.card.id);
    const markedId = (columnId: string) => marks.card || marks.columns.has(columnId);
    const pairing = orientedPairing(this.plan, settings.pairing, nearCardId, settings.far);
    if (pairing === null) {
      this.say(
        `${label} pairs rows through a link that no longer joins ${info.name} and ${farInfo.name}.`,
      );
    } else {
      this.checkRule(pairing.rule, pairing.left, pairing.right, state, far, label);
    }
    const link =
      settings.pairing.kind === "link"
        ? this.plan.links.find(
            (item) => item.id === (settings.pairing as { linkId: string }).linkId,
          )
        : undefined;
    const wears =
      link === undefined
        ? { number: settings.number, color: settings.color }
        : { number: link.number, color: link.color };
    const rule = pairing?.rule;
    const keeps =
      rule?.kind === "name_match" &&
      rule.nameMatch !== null &&
      keptDecisions(rule.nameMatch) === "output";
    /** A name match that keeps its decisions in the output brings each row's source and reason last. */
    const decided = (current: CardState): CardState => {
      if (!keeps) {
        return current;
      }
      const taken = liveColumns(current).map((column) => column.name);
      const made = (suffix: string, words: string): CardColumn => {
        const name = freeName(taken, `Bring over ${wears.number} ${words}`);
        taken.push(name);
        return {
          id: `${madeBy}:${suffix}`,
          name,
          madeBy,
          replacedBy: null,
          replaces: null,
          wears,
          formula: false,
          confidential: markedId(`${madeBy}:${suffix}`),
        };
      };
      return {
        columns: [
          ...current.columns,
          made("match_source", "match source"),
          made("match_reason", "match reason"),
        ],
        redirects: current.redirects,
      };
    };
    if (settings.multiple === "count") {
      const live = liveColumns(state).map((column) => column.name);
      return decided({
        columns: [
          ...state.columns,
          {
            id: `${madeBy}:count`,
            name: freeName(live, `partners in ${farInfo.name}`),
            madeBy,
            replacedBy: null,
            replaces: null,
            wears,
            formula: false,
            confidential: markedId(`${madeBy}:count`),
          },
        ],
        redirects: state.redirects,
      });
    }
    let current = state;
    settings.columns.forEach((columnId, index) => {
      const column = resolveColumn(far, columnId);
      if (column === undefined) {
        this.say(`${label} brings a column that ${farInfo.name} no longer has.`);
        return;
      }
      const made: CardColumn = {
        id: `${madeBy}:${index}`,
        name: column.name,
        madeBy,
        replacedBy: null,
        replaces: null,
        wears,
        formula: false,
        confidential: column.confidential || markedId(`${madeBy}:${index}`),
      };
      const clash = liveColumns(current).find((item) => key(item.name) === key(column.name));
      if (clash === undefined) {
        current = { columns: [...current.columns, made], redirects: current.redirects };
      } else if (restored.includes(clash.id)) {
        const names = liveColumns(current).map((item) => item.name);
        current = keptApart(
          {
            columns: [
              ...current.columns,
              {
                ...made,
                name: freeName(names, `${column.name} (brought over)`),
                pairsAs: pairName(clash),
              },
            ],
            redirects: current.redirects,
          },
          clash.id,
        );
      } else {
        current = insertAfter(
          current,
          clash.id,
          [{ ...made, replaces: clash.id }],
          [[clash.id, made.id]],
        );
      }
    });
    return decided(current);
  }

  private checkRule(
    rule: MatchRule,
    left: string,
    right: string,
    near: CardState,
    far: CardState,
    label: string,
  ): void {
    const onNear = (columnId: string) => resolveColumn(near, columnId) !== undefined;
    const onFar = (columnId: string) => resolveColumn(far, columnId) !== undefined;
    if (!onNear(left) || !onFar(right)) {
      this.say(`${label} pairs rows by a key column that is no longer on its card.`);
    }
    for (const problem of ruleProblems(rule, label)) {
      this.say(problem);
    }
    if (
      rule.confirmWith !== null &&
      (!onNear(rule.confirmWith.left) || !onFar(rule.confirmWith.right))
    ) {
      this.say(`${label} confirms with a column that is no longer on its card.`);
    }
    for (const pair of rule.nameMatch?.identifiers ?? []) {
      if (!onNear(pair.left) || !onFar(pair.right)) {
        this.say(
          `${label} confirms names with an identifier column that is no longer on its card.`,
        );
      }
    }
    if (rule.window !== null && (!onNear(rule.window.leftDate) || !onFar(rule.window.rightDate))) {
      this.say(`${label} compares dates in a column that is no longer on its card.`);
    }
    for (const problem of this.reviewedProblems(rule, label)) {
      this.say(problem);
    }
  }

  /**
   * What is wrong with a name match's reviewed pairs: their card or one of
   * its columns is gone. The card is read as it stands after all its steps.
   */
  reviewedProblems(rule: MatchRule, label: string): string[] {
    const reviewed = rule.kind === "name_match" ? rule.nameMatch?.reviewed : null;
    if (reviewed === null || reviewed === undefined) {
      return [];
    }
    if (!this.byId.has(reviewed.cardId)) {
      return [`${label} takes reviewed pairs from a card that is no longer on the canvas.`];
    }
    const state = this.final(reviewed.cardId);
    const columns = [reviewed.nearColumn, reviewed.farColumn];
    if (reviewed.verdictColumn !== null) {
      columns.push(reviewed.verdictColumn);
    }
    if (columns.some((columnId) => resolveColumn(state, columnId) === undefined)) {
      return [
        `${label} takes reviewed pairs from a column that ${this.name(reviewed.cardId)} no longer has.`,
      ];
    }
    return [];
  }

  /** Every problem of the plan, in plain words. */
  problems(): string[] {
    for (const info of this.cards) {
      this.final(info.card.id);
    }
    for (const cardId of this.selfDependent) {
      this.say(`${this.name(cardId)} would depend on itself, so it cannot be worked out.`);
    }
    return [...this.found];
  }
}

/**
 * The columns of a Stack: one for each name its sources' columns pair by, then
 * one for each name of a restored column, which pair only with each other.
 */
function stackColumns(
  sources: CardColumn[][],
): { key: string; name: string; restored: boolean; confidential: boolean }[] {
  const found = new Map<string, { key: string; restored: boolean; confidential: boolean }>();
  for (const columns of sources) {
    for (const column of columns) {
      const pair = pairName(column);
      const restored = pair === null;
      const key = pair ?? column.name;
      const id = `${restored}:${key}`;
      const known = found.get(id);
      found.set(id, {
        key,
        restored,
        confidential: (known?.confidential ?? false) || column.confidential,
      });
    }
  }
  const all = [...found.values()];
  const paired = all.filter((column) => !column.restored);
  const taken = paired.map((column) => column.key);
  return [
    ...paired.map((column) => ({ ...column, name: column.key })),
    ...all
      .filter((column) => column.restored)
      .map((column) => {
        const name = freeName(taken, `${column.key} (restored)`);
        taken.push(name);
        return { ...column, name };
      }),
  ];
}

/**
 * For each card a Stack would stack, the names of the stacked columns it has
 * nothing for, so its rows are blank there. Columns pair as the Stack pairs
 * them, which is not always by the name they show.
 */
export function stackGaps(states: CardState[]): string[][] {
  const sources = states.map((state) =>
    liveColumns(state).map((column) => ({ ...column, replacedBy: null, replaces: null })),
  );
  const stacked = stackColumns(sources);
  return sources.map((columns) => {
    const has = new Set(
      columns.map((column) => {
        const pair = pairName(column);
        return `${pair === null}:${pair ?? column.name}`;
      }),
    );
    return stacked
      .filter((column) => !has.has(`${column.restored}:${column.key}`))
      .map((column) => column.name);
  });
}

function insertAfter(
  state: CardState,
  columnId: string,
  made: CardColumn[],
  replaced: [string, string][],
): CardState {
  const going = new Map(replaced);
  const columns: CardColumn[] = [];
  for (const column of state.columns) {
    const by = going.get(column.id);
    columns.push(by === undefined ? column : { ...column, replacedBy: by });
    if (column.id === columnId) {
      columns.push(...made);
    }
  }
  const redirects = new Map(state.redirects);
  for (const [from, to] of replaced) {
    redirects.set(from, to);
  }
  return { columns, redirects };
}

/** What is wrong with the instructions written from a link's note, which a run would send. */
export function writtenProblems(link: Link, label: string): string[] {
  const written = Object.values(link.rule.nameMatch?.depth?.ai?.written ?? {});
  const problems: string[] = [];
  if (written.some((item) => item.note !== link.note)) {
    problems.push(
      `${label} has matcher instructions that were written from an earlier note. Write them again, or put the note back.`,
    );
  }
  if (written.some((item) => item.writerVersion !== MATCH_WRITER_VERSION)) {
    problems.push(
      `${label} has matcher instructions written in a way this version of Crosswalk does not know. Write them again.`,
    );
  }
  return problems;
}

/**
 * The kinds of match that can ask a second pair of columns to agree too: the
 * two that compare one key with another, as written or cleaned.
 */
export function takesSecondPair(kind: MatchKind): boolean {
  return kind === "exact" || kind === "normalized_id";
}

/** What is wrong with a match rule by itself. */
export function ruleProblems(rule: MatchRule, label: string): string[] {
  const problems: string[] = [];
  if (rule.kind === "exact" && rule.normalize !== null) {
    problems.push(`${label} is exact, so it cannot clean keys.`);
  }
  if (rule.kind === "normalized_id" && rule.normalize === null) {
    problems.push(`${label} needs to say how its keys are cleaned.`);
  }
  if (!takesSecondPair(rule.kind) && rule.confirmWith !== null) {
    problems.push(
      `${label} checks a second pair of columns, which only an exact match or a cleaned ID does.`,
    );
  }
  if (rule.kind === "name_match" && rule.nameMatch === null) {
    problems.push(`${label} needs its name match settings.`);
  }
  if (
    rule.kind === "name_match" &&
    rule.nameMatch?.identifierMode === "identifiers_only" &&
    rule.nameMatch.identifiers.length === 0
  ) {
    problems.push(`${label} pairs by identifiers only, so it needs at least one identifier.`);
  }
  const depth = rule.kind === "name_match" ? rule.nameMatch?.depth : undefined;
  if (depth?.fuzzy != null && rule.nameMatch !== null) {
    if (rule.nameMatch.identifierMode === "identifiers_only") {
      problems.push(
        `${label} pairs by identifiers only, so it cannot compare names for close ones.`,
      );
    }
    if (depth.fuzzy.matchAt === null && depth.ai === null) {
      problems.push(
        `${label} finds close names for an AI step it does not have, so it needs the similarity to match at.`,
      );
    }
    if (depth.fuzzy.lexical != null && depth.fuzzy.lexical.version !== LEXICAL_VERSION) {
      problems.push(
        `${label} scores close names in a way this version of Crosswalk does not know. Choose close names again.`,
      );
    }
  }
  if (depth?.ai != null && rule.nameMatch !== null) {
    if (depth.fuzzy === null) {
      problems.push(
        `${label} has an AI step, which chooses among close names, so it needs fuzzy matching to find them.`,
      );
    }
    if (depth.fuzzy !== null && depth.fuzzy.matchAt !== null) {
      problems.push(
        `${label} has an AI step, which decides every row the rules left, so its fuzzy step only finds close names and takes no similarity to match at.`,
      );
    }
    if (depth.ai.promptVersion !== AI_MATCH_PROMPT_VERSION) {
      problems.push(
        `${label} asks the AI with a prompt this version of Crosswalk does not know. Choose the AI step again.`,
      );
    }
  }
  if (rule.kind === "time_aware" && rule.window === null) {
    problems.push(`${label} needs the two dates and the window between them.`);
  }
  return problems;
}

/**
 * Everything wrong with a plan, in plain words. An empty list means the plan
 * can be compiled. A plan with problems can still be stored and drawn; it
 * cannot be run. The offline page, which cannot run an AI step, asks to leave
 * out what the steps would send, since no choice there can clear it.
 */
export function planProblems(
  plan: Plan,
  datasets: readonly PlanDataset[],
  options: { skipAiSteps?: boolean } = {},
): string[] {
  const reader = new PlanReader(plan, datasets);
  const problems = reader.problems();
  const say = (problem: string) => {
    if (!problems.includes(problem)) {
      problems.push(problem);
    }
  };

  const unique = (ids: string[], what: string) => {
    if (new Set(ids).size !== ids.length) {
      say(`Two ${what} have the same id.`);
    }
  };
  unique(
    plan.cards.map((card) => card.id),
    "cards",
  );
  unique(
    plan.cards.flatMap((card) => card.steps.map((step) => step.id)),
    "steps",
  );
  unique(
    plan.links.map((link) => link.id),
    "links",
  );
  unique(
    plan.outputs.map((file) => file.id),
    "output files",
  );

  const numbers = plan.links.map((link) => link.number);
  if (new Set(numbers).size !== numbers.length) {
    say("Two links have the same number.");
  }
  plan.links.forEach((link, index) => {
    const first = plan.links.slice(0, index).find((earlier) => sameColumns(earlier, link));
    if (first !== undefined) {
      say(`Link ${first.number} and link ${link.number} join the same two columns.`);
    }
    const label = `Link ${link.number}`;
    if (link.left.cardId === link.right.cardId) {
      say(`${label} joins a card to itself.`);
    }
    for (const side of [link.left, link.right]) {
      if (reader.card(side.cardId) === undefined) {
        say(`${label} joins a card that is no longer on the canvas.`);
      } else if (resolveColumn(reader.final(side.cardId), side.columnId) === undefined) {
        say(`${label} joins a column that ${reader.name(side.cardId)} no longer has.`);
      }
    }
    for (const problem of ruleProblems(link.rule, label)) {
      say(problem);
    }
    for (const problem of writtenProblems(link, label)) {
      say(problem);
    }
    for (const problem of reader.reviewedProblems(link.rule, label)) {
      say(problem);
    }
  });

  for (const mark of plan.marks) {
    if (reader.card(mark.cardId) === undefined) {
      say("A confidential mark is on a card that is no longer on the canvas.");
    }
  }

  const fileNames = new Set<string>();
  for (const file of plan.outputs) {
    const label = `The file ${file.fileName}`;
    if (fileNames.has(key(file.fileName))) {
      say(`Two files are called ${file.fileName}.`);
    }
    fileNames.add(key(file.fileName));
    if (file.cardId === null || file.columns.length === 0) {
      say(`${label} has no columns yet.`);
      continue;
    }
    if (reader.card(file.cardId) === undefined) {
      say(`${label} is made from a card that is no longer on the canvas.`);
      continue;
    }
    const state = reader.final(file.cardId);
    const names = new Set<string>();
    const chosen = new Set<string>();
    for (const column of file.columns) {
      const found = resolveColumn(state, column.columnId);
      if (found === undefined) {
        say(`${label} has a column that ${reader.name(file.cardId)} no longer has.`);
        continue;
      }
      chosen.add(found.id);
      const name = column.name ?? found.name;
      if (names.has(key(name))) {
        say(`Two columns of ${file.fileName} are called "${name}".`);
      }
      names.add(key(name));
    }
    for (const sort of file.order) {
      const found = resolveColumn(state, sort.columnId);
      if (found === undefined || !chosen.has(found.id)) {
        say(`${label} is sorted by a column it does not have.`);
      }
    }
  }
  if (options.skipAiSteps !== true) {
    for (const problem of aiStepProblems(aiStepsOf(plan, datasets), plan.runChoices)) {
      say(problem);
    }
  }
  if (plan.outputs.length === 0) {
    say("Make an output file: nothing would be written.");
  }
  return problems;
}

/** A column an AI step reads, as the estimate screen lists it. */
export interface AiStepColumn {
  /**
   * The column's id as the choices name it: its id on the card the step
   * reads it from, or, for an AI name match, which reads two cards, that id
   * after `near:` or `far:` (NEAR_SIDE and FAR_SIDE).
   */
  columnId: string;
  name: string;
  /** Its values never leave the machine, so it can only be sent as tokens or not at all. */
  confidential: boolean;
  /**
   * For an AI name match, a confirming identifier sent as evidence, whose
   * names are not compared; left out for the names themselves and for any
   * other step's columns.
   */
  evidence?: true;
  /** For an AI name match, which reads two cards, the name of the card it is read from. */
  card?: string;
}

/** An AI step of the plan, with exactly the columns it would send. */
export interface AiStepColumns {
  stepId: string;
  cardId: string;
  /** How problems and the estimate screen name it, such as "Step 2 on cases.csv (Classify)". */
  label: string;
  /**
   * Whether the step compares names, as an AI matcher does. Comparing names
   * needs their values: a token only says whether two values are equal.
   */
  comparesNames: boolean;
  columns: AiStepColumn[];
  /**
   * For an AI name match, what the estimate needs to know of it: how many
   * close names each question offers and how many identifiers it sends.
   */
  match?: { candidates: number; identifiers: number };
  /**
   * For Classify or Extract, which ask about each row of one card: the tool,
   * and what each row sends, for the estimate.
   */
  row?: { tool: AiRowStep["tool"]; shape: RowShape };
}

/**
 * Whether an AI step needs the text of its columns, as Extract does: a
 * token hides the text, so such a step cannot read a column sent as tokens,
 * and so cannot read a confidential column at all.
 */
export function readsText(step: Pick<AiStepColumns, "row">): boolean {
  return step.row?.tool === "extract";
}

/** How an AI name match's choices name a column of its near card, and of its far card. */
export const NEAR_SIDE = "near:";
export const FAR_SIDE = "far:";

/**
 * Every AI step of the plan, in card and step order, with the columns each
 * reads as they stand just before it: Classify and Extract, which read their
 * card's chosen columns, and the AI step at the end of a Bring over's name match. The name
 * match sends its near name and the close far names, and the confirming
 * identifiers of both cards as evidence.
 */
export function aiStepsOf(plan: Plan, datasets: readonly PlanDataset[]): AiStepColumns[] {
  const reader = new PlanReader(plan, datasets);
  const found: AiStepColumns[] = [];
  const matching = (
    bring: BringSettings,
    stepId: string,
    cardId: string,
    nearCardId: string,
    near: CardState | null,
    nearName: string,
  ) => {
    const pairing = orientedPairing(plan, bring.pairing, nearCardId, bring.far);
    const settings = pairing?.rule.kind === "name_match" ? pairing.rule.nameMatch : null;
    if (pairing === null || settings === null || settings.depth?.ai == null || near === null) {
      return;
    }
    const far = reader.final(bring.far);
    const columns: AiStepColumn[] = [];
    const add = (
      state: CardState,
      side: string,
      columnId: string,
      evidence: boolean,
      card: string,
    ) => {
      const column = resolveColumn(state, columnId);
      const id = `${side}${column?.id ?? columnId}`;
      if (column === undefined || columns.some((item) => item.columnId === id)) {
        return;
      }
      columns.push({
        columnId: id,
        name: column.name,
        confidential: column.confidential,
        ...(evidence ? { evidence: true as const } : {}),
        card,
      });
    };
    const farName = reader.name(bring.far);
    add(near, NEAR_SIDE, pairing.left, false, nearName);
    add(far, FAR_SIDE, pairing.right, false, farName);
    for (const pair of settings.identifiers) {
      add(near, NEAR_SIDE, pair.left, true, nearName);
      add(far, FAR_SIDE, pair.right, true, farName);
    }
    const number =
      bring.pairing.kind === "link"
        ? (plan.links.find((link) => link.id === pairing.linkId)?.number ?? bring.number)
        : bring.number;
    found.push({
      stepId,
      cardId,
      label: `Bring over ${number} from ${farName} onto ${nearName} (AI match)`,
      comparesNames: true,
      columns,
      match: {
        candidates: settings.depth.fuzzy?.candidates ?? 0,
        identifiers: settings.identifiers.length,
      },
    });
  };
  for (const info of reader.cards) {
    if (info.card.origin.kind === "bring_over") {
      const origin = info.card.origin;
      matching(
        origin,
        info.card.id,
        info.card.id,
        origin.from.cardId,
        reader.after(origin.from),
        reader.name(origin.from.cardId),
      );
    }
    info.card.steps.forEach((step, index) => {
      if (step.tool === "bring_over") {
        matching(
          step,
          step.id,
          info.card.id,
          info.card.id,
          reader.at(info.card.id, index),
          info.name,
        );
        return;
      }
      if (step.tool !== "classify" && step.tool !== "extract") {
        return;
      }
      const before = reader.at(info.card.id, index);
      const columns = step.columns.flatMap((columnId): AiStepColumn[] => {
        const column = resolveColumn(before, columnId);
        return column === undefined
          ? []
          : [{ columnId: column.id, name: column.name, confidential: column.confidential }];
      });
      found.push({
        stepId: step.id,
        cardId: info.card.id,
        label: `Step ${index + 1} on ${info.name} (${STEP_LABELS[step.tool]})`,
        comparesNames: false,
        columns,
        row: {
          tool: step.tool,
          shape: {
            columns: columns.length,
            categories: step.tool === "classify" ? classifyChoices(step).length : 0,
          },
        },
      });
    });
  }
  return found;
}

/**
 * What the person's choices let an AI step send that they must not, in
 * plain words that name the step and the column, never a value. A
 * confidential column sent as values is refused, and so is a step that
 * compares names in a confidential column without choosing tokens for it.
 * A column with no choice yet is not a problem here: the estimate screen
 * asks for it, and the run cannot start until it is chosen.
 */
export function aiStepProblems(
  steps: readonly AiStepColumns[],
  choices: RunChoices | undefined,
): string[] {
  const problems: string[] = [];
  for (const step of steps) {
    const chosen = choices?.aiSteps[step.stepId];
    if (readsText(step) && chosen?.provider != null && chosen.model != null) {
      const model = findModel(chosen.provider, chosen.model);
      if (model !== undefined && !model.writesText) {
        problems.push(
          `${step.label} finds a field in each row, which ${model.name} cannot do: it only chooses among answers it is offered. Choose a model that writes its answer.`,
        );
      }
    }
    for (const column of step.columns) {
      const send = chosen?.columns.find((item) => item.columnId === column.columnId)?.send;
      if (readsText(step)) {
        if (column.confidential) {
          problems.push(
            `${step.label} reads the text of ${column.name}, which is confidential, so it cannot be sent, and a token would hide the text it needs. Take ${column.name} out of the step, or take its confidential mark off.`,
          );
        } else if (send === "tokens") {
          problems.push(
            `${step.label} reads the text of ${column.name}, which a token would hide. Send its values, or do not send it.`,
          );
        }
        continue;
      }
      if (!column.confidential) {
        continue;
      }
      if (send === "value") {
        problems.push(
          `${step.label} would send the values of ${column.name}, which is confidential. Send it as tokens, or do not send it.`,
        );
      } else if (step.comparesNames && column.evidence !== true && send !== "tokens") {
        problems.push(
          `${step.label} compares names in ${column.name}, which is confidential, so their values cannot be sent. Choose to send it as tokens, which the AI can only compare for being equal, or match it by the rules alone.`,
        );
      }
    }
  }
  return problems;
}

/** The cards a card's rows depend on, directly: its sources, Bring over far cards, and Keep's other cards. */
export function cardInputs(card: Card): string[] {
  const inputs = startsOf(card.origin).map((start) => start.cardId);
  if (card.origin.kind === "bring_over") {
    inputs.push(card.origin.far);
  }
  for (const step of card.steps) {
    if (step.tool === "bring_over") {
      inputs.push(step.far);
    }
    if (step.tool === "keep" && step.rule.kind === "in_card") {
      inputs.push(step.rule.other.cardId);
    }
  }
  return [...new Set(inputs)];
}

/** The derived cards made from a card, with the derivation line from each. */
export function derivations(plan: Plan): { from: string; to: string; id: string }[] {
  return plan.cards.flatMap((card) =>
    startsOf(card.origin).map((start, index) => ({
      from: start.cardId,
      to: card.id,
      id: `${card.id}:${index}`,
    })),
  );
}

/** What one row of a card is, in plain words, such as "One row per row of cases.csv." */
/** What one row of a Count with no group columns is, the one row of the whole card. */
const TOTAL = "total";

export function rowMeaning(plan: Plan, datasets: readonly PlanDataset[], cardId: string): string {
  const reader = new PlanReader(plan, datasets);
  const seen = new Set<string>();
  const columnNames = (state: CardState, ids: readonly string[]) =>
    ids.map((columnId) => resolveColumn(state, columnId)?.name ?? "a removed column");
  const noun = (id: string, count: number | null): string => {
    const info = reader.card(id);
    if (info === undefined || seen.has(`${id}:${count}`)) {
      return "row";
    }
    seen.add(`${id}:${count}`);
    const steps = info.card.steps.slice(0, count ?? info.card.steps.length);
    let phrase = originNoun(info.card.origin, info.name);
    steps.forEach((step, index) => {
      if (step.tool === "bring_over" && step.multiple === "all") {
        phrase = `${phrase} and partner in ${reader.name(step.far)}`;
      }
      if (step.tool === "dedupe") {
        phrase = and(columnNames(reader.at(id, index), step.columns));
      }
    });
    return phrase;
  };
  const startNoun = (start: Start): string => {
    const info = reader.card(start.cardId);
    const index = info?.card.steps.findIndex((step) => step.id === start.afterStep) ?? -1;
    return noun(start.cardId, start.afterStep === null ? 0 : index + 1);
  };
  const originNoun = (origin: CardOrigin, name: string): string => {
    switch (origin.kind) {
      case "dataset":
        return `row of ${name}`;
      case "split": {
        const state = reader.after(origin.from);
        const [column] = state === null ? ["a column"] : columnNames(state, [origin.column]);
        return `value of ${column} in each ${startNoun(origin.from)}`;
      }
      case "count": {
        const state = reader.after(origin.from);
        return origin.groupBy.length === 0 || state === null
          ? TOTAL
          : and(columnNames(state, origin.groupBy));
      }
      case "spread":
        return `${startNoun(origin.from)} per year`;
      case "stack":
        return `row of ${origin.from.map((start) => reader.name(start.cardId)).join(" or ")}`;
      case "bring_over":
        return `${startNoun(origin.from)} and partner in ${reader.name(origin.far)}`;
    }
  };
  if (reader.card(cardId) === undefined) {
    return "The card this file is made from is no longer on the canvas.";
  }
  const phrase = noun(cardId, null);
  return phrase === TOTAL ? "One row in all." : `One row per ${phrase}.`;
}

function and(names: string[]): string {
  if (names.length <= 1) {
    return names[0] ?? "row";
  }
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** The Bring overs whose far card is this one, so a card can say what uses it. */
export function bringOversFrom(plan: Plan, cardId: string) {
  return bringOvers(plan).filter((bring) => bring.far === cardId);
}
