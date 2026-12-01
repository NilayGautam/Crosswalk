import { aiStepsOf, type PlanDataset, PlanReader } from "./cards";
import type { AiMatchReport, AiStepReport, DecisionReport } from "./folder";
import {
  costOf,
  MATCH_PROMPT,
  type MatchPromptFigures,
  type MatchShape,
  MODEL_REGISTRY,
  type ModelRegistry,
  type ModelTier,
  ROW_PROMPT,
  type RowPromptFigures,
  type RowShape,
  type RunModel,
} from "./models";
import {
  type AuditChoice,
  type AuditKind,
  bringOvers,
  JUDGED_AUDITS,
  type Judge,
  matchDepth,
  orientedPairing,
  type Plan,
} from "./plan";

/**
 * The auditor, as the estimate screen and the server need it: which name
 * matches must choose an audit, what each choice samples and costs, and what
 * is wrong with a choice. The runtime's audit.py draws the sample, asks the
 * judge, and scores it, with the same groups and sizes.
 *
 * A name match's decisions fall into groups: matches the AI made, matches
 * the rules and the fuzzy step made, and rows left with no match that had
 * close names to choose from. Reviewed pairs are trusted, so they are never
 * audited, and a row with no close name gave nothing to choose from.
 *
 * Classify and Extract are audited the same way, over two of those groups:
 * the rows the AI answered (`ai`), and the rows it was asked about and left
 * blank (`unmatched`). A row with nothing to read was not asked, so it is
 * not audited.
 */

export const AUDIT_GROUPS = ["ai", "rules", "unmatched"] as const;
export type AuditGroup = (typeof AUDIT_GROUPS)[number];

export const AUDIT_GROUP_LABELS: Record<AuditGroup, string> = {
  ai: "Matches the AI made",
  rules: "Rule and fuzzy matches",
  unmatched: "Rows with no match",
};

/** What an audit is of: a name match's decisions, or a Classify or Extract step's answers. */
export type AuditedTool = "name_match" | "classify" | "extract";

/** How each group is named for each kind of step audited. */
export function auditGroupLabel(group: AuditGroup, tool: AuditedTool): string {
  if (tool === "name_match") {
    return AUDIT_GROUP_LABELS[group];
  }
  if (group === "ai") {
    return tool === "classify" ? "Rows the AI put in a category" : "Rows the AI found a value for";
  }
  return group === "unmatched" ? "Rows left blank" : AUDIT_GROUP_LABELS[group];
}

export const AUDIT_LABELS: Record<AuditKind, string> = {
  deep: "Deep",
  wide: "Wide",
  custom: "Custom",
  by_hand: "By hand",
  none: "No audit",
};

/** The rows sampled from each group by the audits whose size is fixed. */
export const AUDIT_PER_GROUP = { deep: 100, wide: 40 } as const;

/** The rows a custom or by-hand audit samples from each group until the person says. */
export const AUDIT_DEFAULT_PER_GROUP = { custom: 30, by_hand: 20 } as const;

/** The kind of judge each fixed audit prefers: an expensive model for deep, a cheaper one for wide. */
export const JUDGE_TIER: Record<"deep" | "wide" | "custom", ModelTier> = {
  deep: "expensive",
  wide: "cheaper",
  custom: "cheaper",
};

/** How far a name match goes: its rules only, a fuzzy step, or a fuzzy step and an AI step. */
export type MatchReach = "rules" | "fuzzy" | "ai";

/** How far a step's judgment goes: a name match's reach, or `row` for Classify and Extract. */
export type AuditReach = MatchReach | "row";

/** A step of the plan whose judgments are audited, as its audit choice needs it. */
export interface AuditedStep {
  /** The Bring over's id, or its derived card's, or the Classify or Extract step's, as run choices and decisions name it. */
  stepId: string;
  cardId: string;
  label: string;
  tool: AuditedTool;
  reach: AuditReach;
  /** The model the AI step chose, or null for a match without one or with none chosen. */
  matcher: Judge | null;
  /**
   * Whether an AI judge may see what the step read and answered. A Classify
   * or Extract step that reads a confidential column gives confidential
   * answers, which no judge may be sent, so it can be audited by hand only.
   */
  judgeable: boolean;
}

/** Every Bring over that pairs by a name match, in the plan's order. */
export function nameMatchesOf(plan: Plan, datasets: readonly PlanDataset[]): AuditedStep[] {
  const reader = new PlanReader(plan, datasets);
  return bringOvers(plan).flatMap((bring): AuditedStep[] => {
    const card = plan.cards.find((item) => item.id === bring.cardId);
    const near =
      bring.derived && card?.origin.kind === "bring_over" ? card.origin.from.cardId : bring.cardId;
    const pairing = orientedPairing(plan, bring.pairing, near, bring.far);
    const settings = pairing?.rule.kind === "name_match" ? pairing.rule.nameMatch : null;
    if (pairing === null || settings === null) {
      return [];
    }
    const depth = matchDepth(settings);
    const reach: MatchReach = depth.ai !== null ? "ai" : depth.fuzzy !== null ? "fuzzy" : "rules";
    const chosen = plan.runChoices?.aiSteps[bring.id];
    const number =
      bring.pairing.kind === "link"
        ? (plan.links.find((link) => link.id === pairing.linkId)?.number ?? bring.number)
        : bring.number;
    return [
      {
        stepId: bring.id,
        cardId: bring.cardId,
        label: `Bring over ${number} from ${reader.name(bring.far)} onto ${reader.name(near)}`,
        tool: "name_match",
        reach,
        matcher:
          reach === "ai" && chosen?.provider != null && chosen.model != null
            ? { provider: chosen.provider, model: chosen.model }
            : null,
        judgeable: true,
      },
    ];
  });
}

/** Every Classify and Extract step of the plan, in card and step order, as its audit needs it. */
export function rowStepsOf(plan: Plan, datasets: readonly PlanDataset[]): AuditedStep[] {
  return aiStepsOf(plan, datasets).flatMap((step): AuditedStep[] => {
    if (step.row === undefined) {
      return [];
    }
    const chosen = plan.runChoices?.aiSteps[step.stepId];
    return [
      {
        stepId: step.stepId,
        cardId: step.cardId,
        label: step.label,
        tool: step.row.tool,
        reach: "row",
        matcher:
          chosen?.provider != null && chosen.model != null
            ? { provider: chosen.provider, model: chosen.model }
            : null,
        judgeable: !step.columns.some((column) => column.confidential),
      },
    ];
  });
}

/** Every step whose judgments may be audited: the name matches, then Classify and Extract. */
export function auditedStepsOf(plan: Plan, datasets: readonly PlanDataset[]): AuditedStep[] {
  return [...nameMatchesOf(plan, datasets), ...rowStepsOf(plan, datasets)];
}

/**
 * The audits a step may choose. An AI judge sends what the AI step was
 * agreed to send, so it is offered only for a match with an AI step, and
 * for Classify and Extract unless what they read is confidential; the others
 * can be audited by hand, or not at all.
 */
export function auditKindsFor(reach: AuditReach, judgeable = true): AuditKind[] {
  return (reach === "ai" || reach === "row") && judgeable
    ? ["deep", "wide", "custom", "by_hand", "none"]
    : ["by_hand", "none"];
}

/** Whether a step must choose its audit before a run: one that made a fuzzy or AI decision. */
export function auditRequired(reach: AuditReach): boolean {
  return reach !== "rules";
}

/** Whether an audit kind is judged by an AI model. */
export function isJudged(kind: AuditKind): kind is (typeof JUDGED_AUDITS)[number] {
  return (JUDGED_AUDITS as readonly string[]).includes(kind);
}

/** The groups an audit samples: deep the fewer groups where judgment was made, the others every group. */
export function auditGroupsFor(kind: AuditKind, reach: AuditReach): AuditGroup[] {
  if (kind === "none") {
    return [];
  }
  if (reach === "row") {
    return ["ai", "unmatched"];
  }
  const decided: AuditGroup = reach === "ai" ? "ai" : "rules";
  if (kind === "deep") {
    return [decided, "unmatched"];
  }
  return reach === "ai" ? ["ai", "rules", "unmatched"] : ["rules", "unmatched"];
}

/** The rows an audit samples from each of its groups. */
export function perGroupOf(choice: Pick<AuditChoice, "kind" | "perGroup">): number {
  switch (choice.kind) {
    case "deep":
    case "wide":
      return AUDIT_PER_GROUP[choice.kind];
    case "custom":
    case "by_hand":
      return choice.perGroup ?? AUDIT_DEFAULT_PER_GROUP[choice.kind];
    case "none":
      return 0;
  }
}

/**
 * The judge an audit starts with: a model of the tier it prefers that is not
 * the matcher, or else any other model, of a different tier first. Null when
 * the registry has no model but the matcher.
 */
export function defaultJudge(
  kind: "deep" | "wide" | "custom",
  matcher: Judge | null,
  registry: ModelRegistry = MODEL_REGISTRY,
): Judge | null {
  const others = registry.models.filter(
    (model) =>
      matcher === null || model.provider !== matcher.provider || model.id !== matcher.model,
  );
  const matcherTier = registry.models.find(
    (model) => model.provider === matcher?.provider && model.id === matcher?.model,
  )?.tier;
  const tiers: ModelTier[] =
    JUDGE_TIER[kind] === "expensive"
      ? ["expensive", "cheaper", "system1"]
      : ["cheaper", "expensive", "system1"];
  const ranked = [
    ...tiers.flatMap((tier) =>
      tier === matcherTier ? [] : others.filter((model) => model.tier === tier),
    ),
    ...others,
  ];
  const found = ranked[0];
  return found === undefined ? null : { provider: found.provider, model: found.id };
}

/**
 * Why a judge cannot audit a match, in plain words, or null when it can. The
 * judge must be a model the registry offers, and never the matcher itself.
 */
export function judgeProblem(
  label: string,
  matcher: Judge | null,
  judge: Judge | null,
  registry: ModelRegistry = MODEL_REGISTRY,
  tool: AuditedTool = "name_match",
): string | null {
  if (judge === null) {
    return `${label} has no judge chosen for its audit. Choose one on the estimate screen.`;
  }
  const model = registry.models.find(
    (item) => item.provider === judge.provider && item.id === judge.model,
  );
  if (model === undefined) {
    return `${label} is audited by a model Crosswalk does not offer. Choose another judge.`;
  }
  if (matcher !== null && matcher.provider === judge.provider && matcher.model === judge.model) {
    const made = tool === "name_match" ? "made its matches" : "gave its answers";
    return `${label} would be judged by ${model.name}, the model that ${made}. A model cannot check its own answers, so choose a different judge.`;
  }
  return null;
}

/**
 * What is wrong with the plan's audit choices before a run, in plain words:
 * a step with fuzzy or AI decisions that has not chosen, an audit it is not
 * offered, or a judge that cannot judge it. An estimate needs none.
 */
export function auditProblems(
  plan: Plan,
  datasets: readonly PlanDataset[],
  registry: ModelRegistry = MODEL_REGISTRY,
): string[] {
  const problems: string[] = [];
  for (const step of auditedStepsOf(plan, datasets)) {
    const choice = plan.runChoices?.audits?.[step.stepId];
    if (choice === undefined) {
      if (auditRequired(step.reach)) {
        problems.push(
          `${step.label} has no audit chosen. Choose one on the estimate screen, or choose no audit.`,
        );
      }
      continue;
    }
    if (!auditKindsFor(step.reach, step.judgeable).includes(choice.kind)) {
      problems.push(
        step.reach === "row"
          ? `${step.label} reads a confidential column, so its answers are confidential too and no AI judge may see them. Audit it by hand, or choose no audit.`
          : `${step.label} has no AI step, so no AI judge has columns it was agreed to send. Audit it by hand, or choose no audit.`,
      );
      continue;
    }
    if (isJudged(choice.kind)) {
      const problem = judgeProblem(step.label, step.matcher, choice.judge, registry, step.tool);
      if (problem !== null) {
        problems.push(problem);
      }
    }
  }
  return problems;
}

/** The judges' providers the plan's audits use, each once, for the keys a run is handed. */
export function judgeProviders(plan: Plan, datasets: readonly PlanDataset[]): string[] {
  const found = new Set<string>();
  for (const step of auditedStepsOf(plan, datasets)) {
    const choice = plan.runChoices?.audits?.[step.stepId];
    if (
      choice !== undefined &&
      auditKindsFor(step.reach, step.judgeable).includes(choice.kind) &&
      isJudged(choice.kind) &&
      choice.judge
    ) {
      found.add(choice.judge.provider);
    }
  }
  return [...found].sort();
}

/** How many rows each group holds, or at most holds when an estimate cannot tell yet. */
export type AuditSizes = Record<AuditGroup, number>;

/**
 * The size of each group, from a name match's counts by source. A run's
 * counts give the AI's matches; an estimate asks the AI nothing, so every
 * row it would ask about may become an AI match or stay with no match, and
 * both groups are counted at most. Rows with no match are counted at most
 * too, since only those with close names are audited.
 */
export function auditSizes(decision: DecisionReport | undefined, ai?: AiMatchReport): AuditSizes {
  const by = decision?.bySource;
  if (by === undefined) {
    return { ai: 0, rules: 0, unmatched: 0 };
  }
  const asked = ai?.estimated === true ? ai.questions : 0;
  return {
    ai: by.ai + asked,
    rules: by.exact + by.cleaned + by.identifier + by.fuzzy,
    unmatched: by.none + by.ai,
  };
}

/**
 * The size of each group of a Classify or Extract step, from its report. A
 * run's report counts the rows answered and left blank; an estimate asks
 * nothing, so every row with something to read may land in either, and both
 * are counted at most.
 */
export function rowAuditSizes(report: AiStepReport | undefined): AuditSizes {
  if (report === undefined) {
    return { ai: 0, rules: 0, unmatched: 0 };
  }
  return report.estimated
    ? { ai: report.rows, rules: 0, unmatched: report.rows }
    : { ai: report.answered, rules: 0, unmatched: report.blank };
}

/** What an audit would sample and cost, before anything is sent. */
export interface AuditEstimate {
  sampled: Record<AuditGroup, number>;
  /** Rows sampled in all, at most. */
  rows: number;
  /** Requests to the judge: one a sampled row, none for an audit by hand. */
  requests: number;
  inputTokens: number;
  outputTokens: number;
  /** In US dollars, or null when the judge's price is not confirmed. Zero with no judge. */
  cost: number | null;
}

/**
 * The rows an audit samples from each group and what judging them costs.
 *
 * sampled in a group = min(rows sampled a group, the group's size), for each group the audit samples
 * requests = the rows sampled, for an audit an AI judges, and 0 otherwise
 * input tokens a request, for a name match = baseTokens + candidates x tokensPerCandidate
 *   + (1 + candidates) x (1 + identifiers) x tokensPerValue, as a match question
 * input tokens a request, for Classify or Extract = baseTokens + categories x tokensPerCategory
 *   + (columns + 1) x tokensPerValue, the row's question with its answer
 * output tokens a request = outputTokens.short, a verdict and a one-line reason
 * cost = requests x perRequest, or (input x inputPerMillion + output x outputPerMillion) / 1,000,000
 */
export function estimateAudit(
  choice: Pick<AuditChoice, "kind" | "perGroup">,
  reach: AuditReach,
  sizes: AuditSizes,
  judge: RunModel | null,
  shape: MatchShape | RowShape,
  figures: MatchPromptFigures = MATCH_PROMPT,
  rowFigures: RowPromptFigures = ROW_PROMPT,
): AuditEstimate {
  const groups = auditGroupsFor(choice.kind, reach);
  const each = perGroupOf(choice);
  const sampled = { ai: 0, rules: 0, unmatched: 0 };
  for (const group of groups) {
    sampled[group] = Math.min(each, Math.max(0, sizes[group]));
  }
  const rows = sampled.ai + sampled.rules + sampled.unmatched;
  const judged = isJudged(choice.kind) && judge !== null;
  const requests = judged ? rows : 0;
  const perInput =
    "columns" in shape
      ? rowFigures.baseTokens +
        shape.categories * rowFigures.tokensPerCategory +
        (shape.columns + 1) * rowFigures.tokensPerValue
      : figures.baseTokens +
        shape.candidates * figures.tokensPerCandidate +
        (1 + shape.candidates) * (1 + shape.identifiers) * figures.tokensPerValue;
  const inputTokens = requests * perInput;
  const outputTokens =
    requests * ("columns" in shape ? rowFigures.outputTokens.short : figures.outputTokens.short);
  const cost = judged ? costOf(judge, requests, inputTokens, outputTokens) : 0;
  return { sampled, rows, requests, inputTokens, outputTokens, cost };
}
