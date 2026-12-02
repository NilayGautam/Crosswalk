import type {
  MatchPromptFigures,
  MatchWriterFigures,
  ModelPrice,
  ModelProvider,
  ModelRegistry,
  ModelTier,
  RowPromptFigures,
} from "./models";

/**
 * The names, prices and figures of the model registry, which models.ts
 * describes and reads. They sit apart so that the offline page, which holds
 * no AI, is built with an empty registry in their place.
 */
export const MODEL_REGISTRY_VERSION = 4;

export const TIER_LABELS: Record<ModelTier, string> = {
  system1: "System 1 models",
  cheaper: "Cheaper LLMs",
  expensive: "More expensive LLMs",
};

export const MODEL_PROVIDER_NAMES: Record<ModelProvider, string> = {
  anthropic: "Anthropic",
  openrouter: "OpenRouter",
};

/*
 * PRICES. This is the one place they are kept.
 *
 * The Anthropic prices are the standard first-party Claude API rates in US
 * dollars per million tokens, as Anthropic's model table listed them on
 * 2026-11-03 (Claude Haiku 5.5's rate is for prompts up to 100K tokens, far
 * above a name match's). They still need checking against
 * https://platform.claude.com/docs/en/about-claude/pricing before a release.
 *
 * Perplexity's Decider V1.3 is free through OpenRouter, as OpenRouter's
 * decision models list showed on 2026-12-01. OpenRouter allows a free model
 * 50 requests a day, or 1,000 once $10 of credits were bought; Crosswalk
 * names the smaller figure, which every account has.
 */
const PRICES = {
  "claude-opus-5-5": { per: "tokens", inputPerMillion: 4, outputPerMillion: 20 },
  "claude-sonnet-5-5": { per: "tokens", inputPerMillion: 2, outputPerMillion: 10 },
  "claude-haiku-5-5": { per: "tokens", inputPerMillion: 0.1, outputPerMillion: 0.5 },
  "perplexity/pplx-decider-v1.3:free": { per: "tokens", inputPerMillion: 0, outputPerMillion: 0 },
} as const satisfies Record<string, ModelPrice>;

/** OpenRouter's daily limit for a free model, for an account that has not bought credits. */
const FREE_REQUESTS_PER_DAY = 50;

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

export const MATCH_WRITER: MatchWriterFigures = { inputTokens: 1800, outputTokens: 3000 };

export const MODEL_REGISTRY: ModelRegistry = {
  version: MODEL_REGISTRY_VERSION,
  matchWriter: MATCH_WRITER,
  matchPrompt: MATCH_PROMPT,
  rowPrompt: ROW_PROMPT,
  models: [
    {
      provider: "openrouter",
      id: "perplexity/pplx-decider-v1.3:free",
      name: "Perplexity Decider V1.3 (free)",
      tier: "system1",
      explains: false,
      writesText: false,
      price: PRICES["perplexity/pplx-decider-v1.3:free"],
      freeRequestsPerDay: FREE_REQUESTS_PER_DAY,
      maker: "Perplexity",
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
