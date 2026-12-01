import type { AiProvider } from "./ai";

/**
 * The model registry: every run-time model an AI step can use, with what the
 * estimate screen needs to offer it and price it. It is one versioned list,
 * shared by the server, the web app, and the runtime. The runtime reads the
 * copy in runtime/src/crosswalk_runtime/ai/models.json, which
 * `pnpm --filter @crosswalk/contract schema` writes from this file, and a
 * test checks the copy is the same.
 *
 * Bump MODEL_REGISTRY_VERSION whenever a model, a price, or a figure changes.
 */
export const MODEL_REGISTRY_VERSION = 3;

/** Providers the registry has models for. Their keys are the ones a run hands to the command. */
export const MODEL_PROVIDERS = ["anthropic", "typesafe"] as const satisfies readonly AiProvider[];
export type ModelProvider = (typeof MODEL_PROVIDERS)[number];

/**
 * The three kinds of matcher the estimate screen offers: TypeSafe's System
 * One, cheaper LLMs, and more expensive LLMs, which describe each decision in full.
 */
export const MODEL_TIERS = ["system1", "cheaper", "expensive"] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];

export const TIER_LABELS: Record<ModelTier, string> = {
  system1: "System 1 models",
  cheaper: "Cheaper LLMs",
  expensive: "More expensive LLMs",
};

export const MODEL_PROVIDER_NAMES: Record<ModelProvider, string> = {
  anthropic: "Anthropic",
  typesafe: "TypeSafe",
};

/**
 * What a model costs. An LLM is priced per million input and output tokens;
 * TypeSafe's System One per request. A price of null is one Crosswalk has not
 * confirmed, which the estimate screen says rather than guessing.
 */
export type ModelPrice =
  | { per: "tokens"; inputPerMillion: number; outputPerMillion: number }
  | { per: "request"; perRequest: number | null };

export interface RunModel {
  provider: ModelProvider;
  /** The id sent to the provider. */
  id: string;
  name: string;
  tier: ModelTier;
  /** Whether it writes a full description of each decision, not only a short reason. */
  explains: boolean;
  /**
   * Whether it can write an answer of its own, as Extract needs, and not only
   * choose among the answers a question offers, as System One does.
   */
  writesText: boolean;
  /** In US dollars. */
  price: ModelPrice;
  /**
   * How many requests a name match usually makes per 1,000 rows the rules
   * left without a partner: one per distinct name, before equal names are merged.
   */
  requestsPer1000Rows: number;
}

/**
 * What one question of the AI matcher holds, in tokens, for an estimate
 * made before anything is sent. The fixed prompt is about `baseTokens`, and
 * each candidate it may choose adds a line of `tokensPerCandidate`; every
 * name or identifier sent, the near row's and each candidate's, adds about
 * `tokensPerValue`. The answer is about `outputTokens.explains` from a model
 * that describes its decision in full and `outputTokens.short` from one that
 * gives a sentence. They come from the size of the runtime's prompt, at four
 * characters a token, and a runtime test checks they still fit it.
 */
export interface MatchPromptFigures {
  baseTokens: number;
  tokensPerCandidate: number;
  tokensPerValue: number;
  outputTokens: { explains: number; short: number };
}

/**
 * What one question of Classify or Extract holds, in tokens, for an estimate
 * made before anything is sent. The fixed prompt is about `baseTokens`, each
 * category Classify offers adds `tokensPerCategory`, and each column a row
 * sends adds about `tokensPerValue`. The answer is about `outputTokens.explains`
 * from a model that describes its decision in full and `outputTokens.short`
 * from one that gives a sentence. A runtime test checks they still fit the
 * runtime's prompts, at four characters a token.
 */
export interface RowPromptFigures {
  baseTokens: number;
  tokensPerCategory: number;
  tokensPerValue: number;
  outputTokens: { explains: number; short: number };
}

export interface ModelRegistry {
  version: number;
  models: RunModel[];
  matchPrompt: MatchPromptFigures;
  rowPrompt: RowPromptFigures;
}

/*
 * PRICES. This is the one place they are kept.
 *
 * The Anthropic prices are the standard first-party Claude API rates in US
 * dollars per million tokens, as Anthropic's model table listed them on
 * 2026-11-03 (Claude Haiku 5.5's rate is for prompts up to 100K tokens, far
 * above a name match's). They still need checking against
 * https://platform.claude.com/docs/en/about-claude/pricing before a release.
 *
 * TypeSafe's per-request price for System One is not published where
 * Crosswalk can read it, so it is null until it is confirmed with TypeSafe.
 */
const PRICES = {
  "claude-opus-5-5": { per: "tokens", inputPerMillion: 4, outputPerMillion: 20 },
  "claude-sonnet-5-5": { per: "tokens", inputPerMillion: 2, outputPerMillion: 10 },
  "claude-haiku-5-5": { per: "tokens", inputPerMillion: 0.1, outputPerMillion: 0.5 },
  "jev-latest": { per: "request", perRequest: null },
} as const satisfies Record<string, ModelPrice>;

/** One request per distinct name the rules left without a partner. */
const ONE_PER_NAME = 1000;

export const MATCH_PROMPT: MatchPromptFigures = {
  baseTokens: 400,
  tokensPerCandidate: 15,
  tokensPerValue: 12,
  outputTokens: { explains: 300, short: 60 },
};

export const ROW_PROMPT: RowPromptFigures = {
  baseTokens: 350,
  tokensPerCategory: 15,
  tokensPerValue: 40,
  outputTokens: { explains: 300, short: 60 },
};

export const MODEL_REGISTRY: ModelRegistry = {
  version: MODEL_REGISTRY_VERSION,
  matchPrompt: MATCH_PROMPT,
  rowPrompt: ROW_PROMPT,
  models: [
    {
      provider: "typesafe",
      id: "jev-latest",
      name: "TypeSafe System One",
      tier: "system1",
      explains: false,
      writesText: false,
      price: PRICES["jev-latest"],
      requestsPer1000Rows: ONE_PER_NAME,
    },
    {
      provider: "anthropic",
      id: "claude-haiku-5-5",
      name: "Claude Haiku 5.5",
      tier: "cheaper",
      explains: false,
      writesText: true,
      price: PRICES["claude-haiku-5-5"],
      requestsPer1000Rows: ONE_PER_NAME,
    },
    {
      provider: "anthropic",
      id: "claude-sonnet-5-5",
      name: "Claude Sonnet 5.5",
      tier: "cheaper",
      explains: false,
      writesText: true,
      price: PRICES["claude-sonnet-5-5"],
      requestsPer1000Rows: ONE_PER_NAME,
    },
    {
      provider: "anthropic",
      id: "claude-opus-5-5",
      name: "Claude Opus 5.5",
      tier: "expensive",
      explains: true,
      writesText: true,
      price: PRICES["claude-opus-5-5"],
      requestsPer1000Rows: ONE_PER_NAME,
    },
  ],
};

/** The registry as the browser sees it: only models from providers the user has a key for. */
export function registryFor(
  providers: Iterable<string>,
  registry: ModelRegistry = MODEL_REGISTRY,
): ModelRegistry {
  const keyed = new Set(providers);
  return {
    version: registry.version,
    models: registry.models.filter((model) => keyed.has(model.provider)),
    matchPrompt: registry.matchPrompt,
    rowPrompt: registry.rowPrompt,
  };
}

/** The model with this provider and id, or undefined when the registry has none. */
export function findModel(
  provider: string,
  id: string,
  registry: ModelRegistry = MODEL_REGISTRY,
): RunModel | undefined {
  return registry.models.find((model) => model.provider === provider && model.id === id);
}

/** The registry's models grouped by tier, in tier order, leaving out tiers with none. */
export function modelsByTier(
  registry: ModelRegistry,
): { tier: ModelTier; label: string; models: RunModel[] }[] {
  return MODEL_TIERS.map((tier) => ({
    tier,
    label: TIER_LABELS[tier],
    models: registry.models.filter((model) => model.tier === tier),
  })).filter((group) => group.models.length > 0);
}

/** The shape of an AI name match, as its estimate needs it. */
export interface MatchShape {
  /** The close names each question offers, the fuzzy step's candidates. */
  candidates: number;
  /** The confirming identifiers sent beside each name. */
  identifiers: number;
}

/** What an AI name match would ask one model, before anything is sent. */
export interface MatchEstimate {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  /** In US dollars, or null when the model's price is not confirmed. */
  cost: number | null;
}

/**
 * The requests, tokens, and cost of an AI name match with this model, for
 * `names` distinct names the rules left without a partner.
 *
 * requests = ceil(names x requestsPer1000Rows / 1000)
 * input tokens a request = baseTokens + candidates x tokensPerCandidate
 *   + (1 + candidates) x (1 + identifiers) x tokensPerValue
 * output tokens a request = outputTokens.explains or .short
 * cost = requests x perRequest, for a model priced per request, or
 *   (input x inputPerMillion + output x outputPerMillion) / 1,000,000
 */
export function estimateMatch(
  model: RunModel,
  names: number,
  shape: MatchShape,
  figures: MatchPromptFigures = MATCH_PROMPT,
): MatchEstimate {
  const requests = Math.ceil((Math.max(0, names) * model.requestsPer1000Rows) / 1000);
  const perInput =
    figures.baseTokens +
    shape.candidates * figures.tokensPerCandidate +
    (1 + shape.candidates) * (1 + shape.identifiers) * figures.tokensPerValue;
  const perOutput = model.explains ? figures.outputTokens.explains : figures.outputTokens.short;
  const inputTokens = requests * perInput;
  const outputTokens = requests * perOutput;
  return {
    requests,
    inputTokens,
    outputTokens,
    cost: costOf(model, requests, inputTokens, outputTokens),
  };
}

/** What one row of a Classify or Extract step sends, as its estimate needs it. */
export interface RowShape {
  /** The columns each row sends. */
  columns: number;
  /** The categories Classify offers, with Unsure and Other when allowed; 0 for Extract. */
  categories: number;
}

/** What `requests` requests holding these tokens in all cost with a model, or null when its price is not confirmed. */
export function costOf(
  model: RunModel,
  requests: number,
  inputTokens: number,
  outputTokens: number,
): number | null {
  const price = model.price;
  if (price.per === "request") {
    return price.perRequest === null ? null : requests * price.perRequest;
  }
  return (inputTokens * price.inputPerMillion + outputTokens * price.outputPerMillion) / 1_000_000;
}

/**
 * The requests, tokens, and cost of a Classify or Extract step with this
 * model, for `questions` distinct rows: rows that would send the same
 * values are asked once, so the estimate counts them, and nothing is sent.
 *
 * requests = questions
 * input tokens a request = baseTokens + categories x tokensPerCategory + columns x tokensPerValue
 * output tokens a request = outputTokens.explains or .short
 * cost = requests x perRequest, or (input x inputPerMillion + output x outputPerMillion) / 1,000,000
 */
export function estimateRows(
  model: RunModel,
  questions: number,
  shape: RowShape,
  figures: RowPromptFigures = ROW_PROMPT,
): MatchEstimate {
  const requests = Math.max(0, questions);
  const perInput =
    figures.baseTokens +
    shape.categories * figures.tokensPerCategory +
    shape.columns * figures.tokensPerValue;
  const perOutput = model.explains ? figures.outputTokens.explains : figures.outputTokens.short;
  const inputTokens = requests * perInput;
  const outputTokens = requests * perOutput;
  return {
    requests,
    inputTokens,
    outputTokens,
    cost: costOf(model, requests, inputTokens, outputTokens),
  };
}
