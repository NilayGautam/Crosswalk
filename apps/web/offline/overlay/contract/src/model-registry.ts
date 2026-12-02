import type { ModelProvider, ModelRegistry, ModelTier } from "./models";

/**
 * The offline page's model registry: there are no models, so no name, price
 * or figure. It stands in for the contract's model-registry.ts in the staged
 * copy, and exports what that file does.
 */
export const MODEL_REGISTRY_VERSION = 0;

export const TIER_LABELS: Record<ModelTier, string> = { system1: "", cheaper: "", expensive: "" };

export const MODEL_PROVIDER_NAMES: Record<ModelProvider, string> = {
  anthropic: "",
  openrouter: "",
};

export const MATCH_PROMPT = {
  baseTokens: 0,
  tokensPerCandidate: 0,
  tokensPerValue: 0,
  outputTokens: { explains: 0, short: 0 },
};

export const ROW_PROMPT = {
  baseTokens: 0,
  tokensPerCategory: 0,
  tokensPerValue: 0,
  outputTokens: { explains: 0, short: 0 },
};

export const MODEL_REGISTRY: ModelRegistry = {
  version: MODEL_REGISTRY_VERSION,
  matchPrompt: MATCH_PROMPT,
  matchWriter: { inputTokens: 0, outputTokens: 0 },
  rowPrompt: ROW_PROMPT,
  models: [],
};
