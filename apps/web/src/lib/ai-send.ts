import {
  type AiStepChoice,
  type AiStepColumns,
  type Plan,
  type RunChoices,
  readsText,
  type SendAs,
} from "@crosswalk/contract";
import type { AiMatchReport, AiStepReport } from "@crosswalk/contract/folder";
import {
  estimateRows,
  findModel,
  MODEL_PROVIDER_NAMES,
  type ModelProvider,
  type ModelRegistry,
  modelsByTier,
  type RowShape,
  type RunModel,
} from "@crosswalk/contract/models";
import { costWords } from "./matcher";

/**
 * The plan with one AI step using this model. Its choices of what each
 * column sends are kept: choosing a model never changes what is sent.
 */
export function withModelChoice(plan: Plan, step: AiStepColumns, model: RunModel): Plan {
  const before: AiStepChoice = plan.runChoices?.aiSteps[step.stepId] ?? {
    provider: null,
    model: null,
    columns: [],
  };
  return {
    ...plan,
    runChoices: {
      ...plan.runChoices,
      aiSteps: {
        ...plan.runChoices?.aiSteps,
        [step.stepId]: { ...before, provider: model.provider, model: model.id },
      },
    },
  };
}

function dollars(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

/** A model's price in plain words, or that it is not confirmed yet. */
export function priceLabel(model: RunModel): string {
  if (model.freeRequestsPerDay !== undefined) {
    return `Free, ${model.freeRequestsPerDay.toLocaleString("en-US")} requests a day`;
  }
  const price = model.price;
  if (price.per === "request") {
    return price.perRequest === null
      ? "Price per request not confirmed yet"
      : `${dollars(price.perRequest)} a request`;
  }
  return `${dollars(price.inputPerMillion)} in and ${dollars(price.outputPerMillion)} out per million tokens`;
}

/** One model as the chooser offers it. */
export interface ModelOption {
  key: string;
  model: RunModel;
  label: string;
  hint: string;
}

/**
 * The chooser's models, grouped by tier in tier order, each with its provider
 * and price. For a Classify or Extract step whose rows an estimate counted,
 * each model also says what asking them would cost it. A step that needs its
 * answer written, as Extract does, is offered only models that write one.
 */
export function modelGroups(
  registry: ModelRegistry,
  row?: { writes: boolean; questions: number | null; shape: RowShape },
): { tier: string; label: string; options: ModelOption[] }[] {
  const usable: ModelRegistry =
    row?.writes === true
      ? { ...registry, models: registry.models.filter((model) => model.writesText) }
      : registry;
  return modelsByTier(usable).map((group) => ({
    tier: group.tier,
    label: group.label,
    options: group.models.map((model) => ({
      key: `${model.provider}/${model.id}`,
      model,
      label: `${model.name}, ${MODEL_PROVIDER_NAMES[model.provider]}`,
      hint: [
        priceLabel(model),
        row === undefined
          ? `about ${model.requestsPer1000Rows.toLocaleString("en-US")} requests per 1,000 rows`
          : rowCostWords(model, row.questions, row.shape),
        model.explains ? "describes each decision in full" : null,
      ]
        .filter((part) => part !== null)
        .join(", "),
    })),
  }));
}

/** What a Classify or Extract step would cost with one model, from the rows an estimate counted. */
function rowCostWords(model: RunModel, questions: number | null, shape: RowShape): string {
  if (questions === null) {
    return "one request a distinct row";
  }
  const estimate = estimateRows(model, questions, shape);
  const requests = `${estimate.requests.toLocaleString("en-US")} ${estimate.requests === 1 ? "request" : "requests"} for this step`;
  if (model.freeRequestsPerDay !== undefined) {
    return `${requests}, free`;
  }
  return estimate.cost === null ? requests : `${requests}, ${costWords(estimate.cost)}`;
}

/** How the estimate screen names a step's chosen model: its name and provider, or what was saved. */
export function modelLabel(
  registry: ModelRegistry | null,
  provider: string | null,
  model: string | null,
): string | null {
  if (provider === null || model === null) {
    return null;
  }
  const found =
    registry === null ? findModel(provider, model) : findModel(provider, model, registry);
  const providerName = MODEL_PROVIDER_NAMES[provider as ModelProvider] ?? provider;
  return found === undefined ? `${providerName}, ${model}` : `${found.name}, ${providerName}`;
}

/**
 * Who else a step's columns reach, in plain words, when its model is reached
 * through OpenRouter: OpenRouter passes them on to the model's maker. Null
 * for a model its provider makes, or while none is chosen.
 */
export function passedOn(
  registry: ModelRegistry | null,
  provider: string | null,
  model: string | null,
  what = "these columns",
): string | null {
  if (provider === null || model === null) {
    return null;
  }
  const found =
    registry === null ? findModel(provider, model) : findModel(provider, model, registry);
  return found?.maker === undefined
    ? null
    : `OpenRouter passes ${what} on to ${found.maker}, which makes this model.`;
}

/** How the estimate screen offers a column to an AI step: its values, its tokens, or nothing. */
export type SendChoice = SendAs | "none";

export const SEND_LABELS: Record<SendChoice, string> = {
  value: "Send values",
  tokens: "Send as tokens",
  none: "Do not send",
};

/** One column an AI step would send, as the estimate screen asks about it. */
export interface SendRow {
  columnId: string;
  name: string;
  confidential: boolean;
  /** The card it is read from, for a step that reads two, or null. */
  card: string | null;
  /** A confirming identifier an AI name match sends as evidence beside each name. */
  evidence: boolean;
  /** What the person chose, or null while they have not. */
  choice: SendChoice | null;
  /** The answers it may take: a confidential column cannot be sent as values. */
  options: SendChoice[];
}

/** One AI step on the estimate screen. */
export interface SendStep {
  stepId: string;
  label: string;
  /** It needs the text of its columns, as Extract does, so it takes no tokens. */
  readsText: boolean;
  provider: string | null;
  model: string | null;
  rows: SendRow[];
  /** True once every column is chosen and none is kept back, so the step can run. */
  ready: boolean;
  /** Why it cannot run yet, in plain words, or null when it can. */
  waiting: string | null;
}

const EVERY: SendChoice[] = ["value", "tokens", "none"];
const CONFIDENTIAL: SendChoice[] = ["tokens", "none"];
// A step that reads the text of its columns cannot take tokens, which hide it.
const TEXT: SendChoice[] = ["value", "none"];
const NOTHING: SendChoice[] = ["none"];

/**
 * The estimate screen's list for each AI step: the columns it would send,
 * what was chosen for each, and whether the step can run as chosen. A column
 * with no choice in the plan has not been asked about yet; one chosen not to
 * be sent is left out of the plan's choices, so they say "none" only once
 * the person has answered. `answered` names those columns, by step.
 */
export function sendSteps(
  steps: readonly AiStepColumns[],
  choices: RunChoices | undefined,
  answered: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): SendStep[] {
  return steps.map((step) => {
    const chosen = choices?.aiSteps[step.stepId];
    const text = readsText(step);
    const rows = step.columns.map((column): SendRow => {
      const send = chosen?.columns.find((item) => item.columnId === column.columnId)?.send;
      const kept = answered.get(step.stepId)?.has(column.columnId) === true;
      // A confidential column chosen as values, as no screen offers, reads as not chosen.
      const refused = (send === "value" && column.confidential) || (send === "tokens" && text);
      const choice: SendChoice | null = refused ? null : (send ?? (kept ? "none" : null));
      return {
        columnId: column.columnId,
        name: column.name,
        confidential: column.confidential,
        card: column.card ?? null,
        evidence: column.evidence === true,
        choice,
        options: text
          ? column.confidential
            ? NOTHING
            : TEXT
          : column.confidential
            ? CONFIDENTIAL
            : EVERY,
      };
    });
    const open = rows.filter((row) => row.choice === null).length;
    const kept = rows.filter((row) => row.choice === "none").length;
    const noModel = chosen?.provider == null || chosen?.model == null;
    const model =
      chosen?.provider == null || chosen.model == null
        ? undefined
        : findModel(chosen.provider, chosen.model);
    const secret = text ? rows.find((row) => row.confidential) : undefined;
    const waiting =
      secret !== undefined
        ? `${secret.name} is confidential, and this step needs its text, so it cannot run. Take ${secret.name} out of the step, or take its confidential mark off.`
        : open > 0
          ? `Choose how ${open === 1 ? "1 column is" : `${open} columns are`} sent.`
          : kept > 0
            ? "A column it needs is not sent, so this step cannot run."
            : noModel
              ? "Choose the model this step uses."
              : text && model !== undefined && !model.writesText
                ? `${model.name} only chooses among answers, so it cannot find a field. Choose a model that writes its answer.`
                : null;
    return {
      stepId: step.stepId,
      label: step.label,
      readsText: text,
      provider: chosen?.provider ?? null,
      model: chosen?.model ?? null,
      rows,
      ready: waiting === null,
      waiting,
    };
  });
}

/** True when the run may start: every AI step can run as chosen. A plan with none may always. */
export function everyStepAgreed(steps: readonly SendStep[]): boolean {
  return steps.every((step) => step.ready);
}

/**
 * The plan with one column of one AI step sent as chosen. "none" takes the
 * column out of the step's choices. A confidential column is never set to
 * values, whatever is asked.
 */
export function withSendChoice(
  plan: Plan,
  step: AiStepColumns,
  columnId: string,
  choice: SendChoice,
): Plan {
  const column = step.columns.find((item) => item.columnId === columnId);
  if (
    column === undefined ||
    (column.confidential && choice === "value") ||
    (readsText(step) && choice !== "none" && (choice === "tokens" || column.confidential))
  ) {
    return plan;
  }
  const before: AiStepChoice = plan.runChoices?.aiSteps[step.stepId] ?? {
    provider: null,
    model: null,
    columns: [],
  };
  const others = before.columns.filter((item) => item.columnId !== columnId);
  const columns = choice === "none" ? others : [...others, { columnId, send: choice }];
  // Kept in the order the step reads its columns, so the same choices always read the same.
  const order = step.columns.map((item) => item.columnId);
  columns.sort((a, b) => order.indexOf(a.columnId) - order.indexOf(b.columnId));
  return {
    ...plan,
    runChoices: {
      ...plan.runChoices,
      aiSteps: { ...plan.runChoices?.aiSteps, [step.stepId]: { ...before, columns } },
    },
  };
}

/**
 * What the estimate counted for an AI name match, in one plain sentence: the
 * distinct names it would ask about, and what that would cost with the
 * model chosen when it was made. Null when the estimate has no count for it.
 */
export function askedLine(report: AiMatchReport | undefined): string | null {
  if (report === undefined) {
    return null;
  }
  const names = `${report.questions.toLocaleString("en-US")} distinct ${report.questions === 1 ? "name" : "names"}`;
  if (report.model === null) {
    return `This estimate found ${names} to ask the AI about. Choose a model to see the cost.`;
  }
  if (report.cost === null) {
    return `This estimate found ${names} to ask the AI about. Its price per request is not confirmed yet, so the cost is not shown.`;
  }
  return `This estimate found ${names} to ask the AI about, ${estimatedCost(report.cost)} with the model it was made with.`;
}

/**
 * What the estimate counted for a Classify or Extract step, in one plain
 * sentence: the distinct rows it would ask about, the rows with nothing to
 * read, and what asking would cost with the model chosen when it was made.
 */
export function rowsAskedLine(report: AiStepReport | undefined): string | null {
  if (report === undefined) {
    return null;
  }
  const rows = `${report.questions.toLocaleString("en-US")} distinct ${report.questions === 1 ? "row" : "rows"}`;
  const empty =
    report.nothing > 0
      ? ` ${report.nothing.toLocaleString("en-US")} ${report.nothing === 1 ? "row has" : "rows have"} nothing to read and ${report.nothing === 1 ? "stays" : "stay"} blank.`
      : "";
  if (report.model === null) {
    return `This estimate found ${rows} to ask the AI about. Choose a model to see the cost.${empty}`;
  }
  if (report.cost === null) {
    return `This estimate found ${rows} to ask the AI about. Its price per request is not confirmed yet, so the cost is not shown.${empty}`;
  }
  return `This estimate found ${rows} to ask the AI about, ${estimatedCost(report.cost)} with the model it was made with.${empty}`;
}

/** A free model's estimate costs exactly nothing, which "about $0.00" would leave in doubt. */
function estimatedCost(cost: number): string {
  return cost === 0 ? "at no cost" : costWords(cost);
}
