import {
  AUDIT_DEFAULT_PER_GROUP,
  AUDIT_LABELS,
  AUDIT_PER_GROUP,
  type AuditChoice,
  type AuditEstimate,
  type AuditedStep,
  type AuditKind,
  type AuditSizes,
  auditGroupLabel,
  auditKindsFor,
  defaultJudge,
  estimateAudit,
  isJudged,
  type Judge,
  type Plan,
} from "@crosswalk/contract";
import type { AuditReport } from "@crosswalk/contract/folder";
import {
  findModel,
  type MatchShape,
  MODEL_PROVIDER_NAMES,
  type ModelProvider,
  type ModelRegistry,
  type RowShape,
  type RunModel,
} from "@crosswalk/contract/models";
import { formatCount, plural } from "./format";
import { costWords } from "./matcher";
import { OFFLINE } from "./mode";

/** The plan with this audit chosen for one name match, every other choice kept. */
export function withAuditChoice(plan: Plan, stepId: string, choice: AuditChoice): Plan {
  return {
    ...plan,
    runChoices: {
      aiSteps: plan.runChoices?.aiSteps ?? {},
      ...plan.runChoices,
      audits: { ...plan.runChoices?.audits, [stepId]: choice },
    },
  };
}

/** A seed for a new audit's sample, recorded in the plan so the sample can be drawn again. */
export function newSeed(): number {
  const values = new Uint32Array(1);
  crypto.getRandomValues(values);
  return (values[0] ?? 0) % 1_000_000;
}

/**
 * The choice made by picking `kind` for a name match. The seed is kept, so
 * switching kinds never redraws the sample. A judged audit starts with the
 * judge its kind prefers, and keeps the one chosen only while its kind stays
 * and that judge may still judge.
 */
export function choiceFor(
  kind: AuditKind,
  step: AuditedStep,
  before: AuditChoice | undefined,
  registry: ModelRegistry | undefined,
  seed: () => number = newSeed,
): AuditChoice {
  const kept = before?.kind === kind ? (before.judge ?? null) : null;
  const usable =
    kept !== null &&
    (registry === undefined || findModel(kept.provider, kept.model, registry) !== undefined) &&
    (step.matcher === null ||
      kept.provider !== step.matcher.provider ||
      kept.model !== step.matcher.model);
  const judge = isJudged(kind)
    ? usable
      ? kept
      : defaultJudge(kind, step.matcher, registry)
    : null;
  return {
    kind,
    judge,
    ...(kind === "custom" || kind === "by_hand"
      ? { perGroup: before?.perGroup ?? AUDIT_DEFAULT_PER_GROUP[kind] }
      : {}),
    seed: before?.seed ?? seed(),
  };
}

/** What an audit judged by a model would sample, as the estimate screen says it. */
function judgedHint(kind: AuditKind, reach: AuditedStep["reach"]): string {
  if (reach === "row") {
    switch (kind) {
      case "deep":
        return `${formatCount(AUDIT_PER_GROUP.deep)} rows from those the AI answered and from those it left blank, judged by a more expensive model.`;
      case "wide":
        return `${formatCount(AUDIT_PER_GROUP.wide)} rows from those the AI answered and from those it left blank, judged by a cheaper model.`;
    }
  }
  switch (kind) {
    case "deep":
      return `${formatCount(AUDIT_PER_GROUP.deep)} rows from the AI's matches and from the rows with no match, judged by a more expensive model.`;
    case "wide":
      return `${formatCount(AUDIT_PER_GROUP.wide)} rows from every group, judged by a cheaper model.`;
    default:
      return "The rows from each group you set, judged by the model you choose.";
  }
}

/** How an audit kind is described on the estimate screen. */
export function auditHint(kind: AuditKind, reach: AuditedStep["reach"]): string {
  if (isJudged(kind)) {
    // The offline page offers no judged audit.
    return OFFLINE ? "" : judgedHint(kind, reach);
  }
  if (reach === "row" && kind === "none") {
    return "Its answers are not checked, and the output pane says so.";
  }
  switch (kind) {
    case "by_hand":
      return "A verdict sheet of sampled rows opens on your computer, for you to fill in.";
    case "none":
      return reach === "rules"
        ? "Rules alone are not audited."
        : "Its accuracy is not checked, and the output pane says so.";
  }
}

/** A model's name and provider, as the screen names a judge. */
export function judgeName(judge: Judge, registry?: ModelRegistry | null): string {
  const found = findModel(judge.provider, judge.model, registry ?? undefined);
  const provider = MODEL_PROVIDER_NAMES[judge.provider as ModelProvider] ?? judge.provider;
  return found === undefined ? `${judge.model}, ${provider}` : `${found.name}, ${provider}`;
}

/** What an audit would sample and cost, in one plain sentence. */
export function auditCostLine(
  kind: AuditKind,
  estimate: AuditEstimate,
  judge: RunModel | null,
): string {
  if (kind === "none") {
    return "Nothing is sampled or sent.";
  }
  const rows = `At most ${plural(estimate.rows, "row")}`;
  if (!isJudged(kind)) {
    return OFFLINE
      ? `${rows} in the sheet, so it costs nothing.`
      : `${rows} in the sheet. No AI is asked, so it costs nothing.`;
  }
  if (OFFLINE) {
    return "";
  }
  if (judge === null) {
    return `${rows}. Choose a judge to see the cost.`;
  }
  if (estimate.cost === null) {
    return `${rows} judged by ${judge.name}. Its price per request is not confirmed yet, so the cost is not shown.`;
  }
  return `${rows} judged by ${judge.name}, ${costWords(estimate.cost)}.`;
}

/** One audit as the estimate screen offers it: its label, what it does, and its cost. */
export interface AuditOption {
  kind: AuditKind;
  label: string;
  hint: string;
  cost: string;
}

/** The audits a name match is offered, each with what it would sample and cost for it. */
export function auditOptions(
  step: AuditedStep,
  sizes: AuditSizes,
  shape: MatchShape | RowShape,
  choice: AuditChoice | undefined,
  registry: ModelRegistry | null,
): AuditOption[] {
  // The offline page offers only the audits nobody judges: by hand, or none.
  const kinds = auditKindsFor(step.reach, step.judgeable).filter(
    (kind) => !OFFLINE || !isJudged(kind),
  );
  return kinds.map((kind) => {
    const planned =
      choice?.kind === kind
        ? choice
        : choiceFor(kind, step, choice, registry ?? undefined, () => 0);
    const judge =
      planned.judge === null
        ? null
        : (findModel(planned.judge.provider, planned.judge.model, registry ?? undefined) ?? null);
    const estimate = estimateAudit(planned, step.reach, sizes, judge, shape);
    return {
      kind,
      label: AUDIT_LABELS[kind],
      hint: auditHint(kind, step.reach),
      cost: auditCostLine(kind, estimate, judge),
    };
  });
}

function percent(share: number): string {
  return `${Math.round(share * 100)}%`;
}

/** An interval as the pane writes it, "90 to 97%". */
function between(interval: readonly [number, number]): string {
  return `${Math.round(interval[0] * 100)} to ${percent(interval[1])}`;
}

function sampled(report: AuditReport): number {
  return report.groups.reduce((total, group) => total + group.sampled, 0);
}

/**
 * An audit in one plain line, as the output pane shows it:
 * "Accuracy 94% (90 to 97%), judged by Claude Haiku 5.5 on 120 sampled rows."
 */
export function accuracyLine(report: AuditReport): string {
  switch (report.state) {
    case "none":
      return "Not audited.";
    case "failed":
      return `The audit stopped: ${report.error ?? "it did not say why."}`;
    case "waiting":
      return `Waiting for your verdicts on ${plural(sampled(report), "sampled row")}. Fill in the Verdict of each row of ${report.sheet ?? "the verdict sheet"} in the run's audits folder, then run crosswalk audit in your data folder.`;
    case "judged": {
      const by =
        report.judge === null
          ? "by hand"
          : `by ${findModel(report.judge.provider, report.judge.model)?.name ?? report.judge.model}`;
      const unsure =
        report.unsure > 0
          ? ` ${plural(report.unsure, "unsure verdict")} ${report.unsure === 1 ? "is" : "are"} left out.`
          : "";
      if (report.accuracy === null || report.interval === null) {
        return `No row was judged correct or wrong, judged ${by} on ${plural(sampled(report), "sampled row")}.${unsure}`;
      }
      return `Accuracy ${percent(report.accuracy)} (${between(report.interval)}), judged ${by} on ${plural(sampled(report), "sampled row")}.${unsure}`;
    }
  }
}

/** Each group of an audit, in plain words, for when the person opens it. */
export function groupLines(report: AuditReport): { group: string; line: string }[] {
  // A group with no rows had nothing to sample, so it is left out.
  const lines = report.groups
    .filter((group) => group.size > 0)
    .map((group) => {
      const verdicts = `${formatCount(group.correct)} correct, ${formatCount(group.wrong)} wrong, ${formatCount(group.unsure)} unsure`;
      const accuracy =
        group.accuracy === null || group.interval === null
          ? "no accuracy yet"
          : `accuracy ${percent(group.accuracy)} (${between(group.interval)})`;
      return {
        group: auditGroupLabel(group.group, report.step),
        line: `${formatCount(group.sampled)} of ${plural(group.size, "row")} sampled: ${verdicts}, ${accuracy}.`,
      };
    });
  const { reviewed, noCloseName, nothingToRead } = report.notAudited;
  if (reviewed > 0) {
    lines.push({
      group: "Reviewed pairs",
      line: `${plural(reviewed, "row")}, not audited: you already checked them.`,
    });
  }
  if (nothingToRead > 0) {
    lines.push({
      group: "Nothing to read",
      line: `${plural(nothingToRead, "row")}, not audited: every column the step reads is blank there.`,
    });
  }
  if (noCloseName > 0) {
    lines.push({
      group: "No close name",
      line: `${plural(noCloseName, "row")}, not audited: there was no name to choose from.`,
    });
  }
  return lines;
}
