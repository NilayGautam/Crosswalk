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
export const MODEL_REGISTRY_VERSION = 1;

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
  /** In US dollars. */
  price: ModelPrice;
  /**
   * How many requests a name match usually makes per 1,000 rows the rules
   * left without a partner: one per distinct name, before equal names are merged.
   */
  requestsPer1000Rows: number;
}

export interface ModelRegistry {
  version: number;
  models: RunModel[];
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

export const MODEL_REGISTRY: ModelRegistry = {
  version: MODEL_REGISTRY_VERSION,
  models: [
    {
      provider: "typesafe",
      id: "jev-latest",
      name: "TypeSafe System One",
      tier: "system1",
      explains: false,
      price: PRICES["jev-latest"],
      requestsPer1000Rows: ONE_PER_NAME,
    },
    {
      provider: "anthropic",
      id: "claude-haiku-5-5",
      name: "Claude Haiku 5.5",
      tier: "cheaper",
      explains: false,
      price: PRICES["claude-haiku-5-5"],
      requestsPer1000Rows: ONE_PER_NAME,
    },
    {
      provider: "anthropic",
      id: "claude-sonnet-5-5",
      name: "Claude Sonnet 5.5",
      tier: "cheaper",
      explains: false,
      price: PRICES["claude-sonnet-5-5"],
      requestsPer1000Rows: ONE_PER_NAME,
    },
    {
      provider: "anthropic",
      id: "claude-opus-5-5",
      name: "Claude Opus 5.5",
      tier: "expensive",
      explains: true,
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
