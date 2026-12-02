import {
  type AiStepChoice,
  aiStepsOf,
  matcherKey,
  type Plan,
  type PlanDataset,
  type RunChoices,
  type WrittenMatch,
} from "@crosswalk/contract";
import type { MeasureCount } from "@crosswalk/contract/folder";
import {
  estimateMatch,
  type MatchShape,
  MODEL_PROVIDER_NAMES,
  MODEL_REGISTRY,
  type ModelRegistry,
  type ModelTier,
  type RunModel,
} from "@crosswalk/contract/models";
import { formatCount } from "./format";

/**
 * The three kinds of AI matcher, as the "Which matcher?" panel offers them,
 * in the words the person chose: System 1 matches, and cheaper and more
 * expensive models that explain each decision.
 */
export const MATCHER_KINDS: Record<ModelTier, { title: string; hint: string }> = {
  system1: {
    title: "System 1 matches",
    hint: "Perplexity's Decider V1.3. Free: it answers each name with a choice and a confidence, and gives no written reason. A crosswalk command installed before OpenRouter was added cannot run it; install the command again to update it.",
  },
  cheaper: {
    title: "Cheaper models that explain each decision",
    hint: "Each answer comes with a confidence and a short sentence saying why.",
  },
  expensive: {
    title: "More expensive models that explain each decision",
    hint: "Each answer comes with a confidence and a full description of how it was decided.",
  },
};

/**
 * How many distinct names a name match leaves without a partner, from its
 * measured counts: the distinct near names less those with a partner, or
 * the unpaired rows when the distinct names were not counted. These are the
 * names the AI step is asked about, at most; a similarity to match at
 * leaves it fewer. Null before the counts come.
 */
export function unmatchedNames(count: MeasureCount | undefined): number | null {
  if (count === undefined || count.error !== null) {
    return null;
  }
  if (count.nearKeys !== undefined && count.matchedKeys !== undefined) {
    return Math.max(0, count.nearKeys - count.matchedKeys);
  }
  return count.unmatchedRows;
}

/** An estimated cost in plain words: "about $0.43", or "less than $0.01" for a small one. */
export function costWords(amount: number): string {
  return amount > 0 && amount < 0.01 ? "less than $0.01" : `about $${amount.toFixed(2)}`;
}

/** What one matcher would cost for this match, in plain words, or why it cannot say. */
export function costLine(model: RunModel, names: number | null, shape: MatchShape): string {
  if (names === null) {
    return "Its requests and cost are counted once the match is measured.";
  }
  const estimate = estimateMatch(model, names, shape);
  const requests = `About ${formatCount(estimate.requests)} ${estimate.requests === 1 ? "request" : "requests"} for this match`;
  if (estimate.cost === null) {
    return `${requests}. Its price per request is not confirmed yet.`;
  }
  const perDay = model.freeRequestsPerDay;
  if (perDay === undefined) {
    return `${requests}, ${costWords(estimate.cost)}.`;
  }
  const days = Math.ceil(estimate.requests / perDay);
  return days > 1
    ? `${requests}, free; ${formatCount(perDay)} a day, so it takes ${formatCount(days)} days of pressing Run.`
    : `${requests}, free; ${formatCount(perDay)} a day.`;
}

/** One matcher the panel offers. */
export interface MatcherOption {
  key: string;
  model: RunModel;
  label: string;
  /** The typical requests and cost for this match. */
  line: string;
  /** Null when the person has a key for its provider; otherwise what to do about it. */
  needsKey: string | null;
}

/** The panel's three kinds of matcher, each with its models, from the whole registry. */
export interface MatcherGroup {
  tier: ModelTier;
  title: string;
  hint: string;
  options: MatcherOption[];
}

/**
 * The matchers to offer for a name match with `names` distinct names left
 * without a partner, grouped by kind in the registry's order. Every model
 * the registry has is shown; one whose provider the person has no key for
 * says so, and cannot be chosen. `keyed` is the registry cut down to the
 * person's keys, or null while it is read.
 */
export function matcherGroups(
  keyed: ModelRegistry | null,
  names: number | null,
  shape: MatchShape,
  registry: ModelRegistry = MODEL_REGISTRY,
): MatcherGroup[] {
  const hasKey = (model: RunModel) =>
    keyed?.models.some((item) => item.provider === model.provider && item.id === model.id) === true;
  return (Object.keys(MATCHER_KINDS) as ModelTier[])
    .map((tier) => ({
      tier,
      ...MATCHER_KINDS[tier],
      options: registry.models
        .filter((model) => model.tier === tier)
        .map((model) => ({
          key: `${model.provider}/${model.id}`,
          model,
          label: `${model.name}, ${MODEL_PROVIDER_NAMES[model.provider]}`,
          line: costLine(model, names, shape),
          needsKey:
            keyed === null || hasKey(model)
              ? null
              : `Needs your ${MODEL_PROVIDER_NAMES[model.provider]} key, which you can add on the AI keys page.`,
        })),
    }))
    .filter((group) => group.options.length > 0);
}

/**
 * The plan with the matcher chosen for each of these AI name matches, by
 * the Bring over's id. The columns already chosen are kept; a step with
 * none yet starts with its confidential names as tokens, the one way they
 * can go, which the estimate screen still shows and lets the person change.
 */
export function withMatcher(
  plan: Plan,
  datasets: readonly PlanDataset[],
  stepIds: readonly string[],
  model: RunModel,
): Plan {
  const steps = aiStepsOf(plan, datasets);
  const aiSteps: RunChoices["aiSteps"] = { ...plan.runChoices?.aiSteps };
  for (const stepId of stepIds) {
    const step = steps.find((item) => item.stepId === stepId);
    const before: AiStepChoice | undefined = aiSteps[stepId];
    const columns =
      before?.columns ??
      (step?.columns ?? [])
        .filter((column) => column.confidential && column.evidence !== true)
        .map((column) => ({ columnId: column.columnId, send: "tokens" as const }));
    aiSteps[stepId] = { provider: model.provider, model: model.id, columns };
  }
  return { ...plan, runChoices: { ...plan.runChoices, aiSteps } };
}

/** The matcher chosen for an AI name match, or null while none is. */
export function chosenMatcher(
  plan: Plan,
  stepId: string | null,
): { provider: string; model: string } | null {
  const chosen = stepId === null ? undefined : plan.runChoices?.aiSteps[stepId];
  return chosen?.provider == null || chosen.model == null
    ? null
    : { provider: chosen.provider, model: chosen.model };
}

/**
 * A link's name match with instructions written for one matcher saved in its
 * AI step. A link with no AI step is left as it is.
 */
export function withWritten(
  plan: Plan,
  linkId: string,
  matcher: { provider: string; model: string },
  written: WrittenMatch,
): Plan {
  return {
    ...plan,
    links: plan.links.map((link) => {
      const match = link.rule.nameMatch;
      const ai = match?.depth?.ai;
      if (link.id !== linkId || match == null || match.depth == null || ai == null) {
        return link;
      }
      const kept = { ...ai.written, [matcherKey(matcher.provider, matcher.model)]: written };
      return {
        ...link,
        rule: {
          ...link.rule,
          nameMatch: { ...match, depth: { ...match.depth, ai: { ...ai, written: kept } } },
        },
      };
    }),
  };
}
