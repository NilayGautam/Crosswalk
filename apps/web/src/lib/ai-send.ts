import type { AiStepChoice, AiStepColumns, Plan, RunChoices, SendAs } from "@crosswalk/contract";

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
  /** What the person chose, or null while they have not. */
  choice: SendChoice | null;
  /** The answers it may take: a confidential column cannot be sent as values. */
  options: SendChoice[];
}

/** One AI step on the estimate screen. */
export interface SendStep {
  stepId: string;
  label: string;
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
    const rows = step.columns.map((column): SendRow => {
      const send = chosen?.columns.find((item) => item.columnId === column.columnId)?.send;
      const kept = answered.get(step.stepId)?.has(column.columnId) === true;
      // A confidential column chosen as values, as no screen offers, reads as not chosen.
      const choice: SendChoice | null =
        send === "value" && column.confidential ? null : (send ?? (kept ? "none" : null));
      return {
        columnId: column.columnId,
        name: column.name,
        confidential: column.confidential,
        choice,
        options: column.confidential ? CONFIDENTIAL : EVERY,
      };
    });
    const open = rows.filter((row) => row.choice === null).length;
    const kept = rows.filter((row) => row.choice === "none").length;
    const noModel = chosen?.provider == null || chosen?.model == null;
    const waiting =
      open > 0
        ? `Choose how ${open === 1 ? "1 column is" : `${open} columns are`} sent.`
        : kept > 0
          ? "A column it needs is not sent, so this step cannot run."
          : noModel
            ? "Choose the model this step uses."
            : null;
    return {
      stepId: step.stepId,
      label: step.label,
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
  if (column === undefined || (column.confidential && choice === "value")) {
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
      aiSteps: { ...plan.runChoices?.aiSteps, [step.stepId]: { ...before, columns } },
    },
  };
}
