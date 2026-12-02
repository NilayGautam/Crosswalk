import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { commandSchema, startRunBodySchema } from "./folder";
import {
  estimateMatch,
  estimateRows,
  findModel,
  MATCH_PROMPT,
  MODEL_PROVIDERS,
  MODEL_REGISTRY,
  MODEL_TIERS,
  modelsByTier,
  ROW_PROMPT,
  registryFor,
} from "./models";
import { emptyPlan } from "./plan";

describe("the model registry", () => {
  it("is the copy the runtime ships", () => {
    const shipped = JSON.parse(
      readFileSync(
        new URL("../../../runtime/src/crosswalk_runtime/ai/models.json", import.meta.url),
        "utf8",
      ),
    );
    expect(shipped, "Run pnpm --filter @crosswalk/contract schema to write it again.").toEqual(
      MODEL_REGISTRY,
    );
  });

  it("names every model once, from a known provider and tier, with a price", () => {
    const seen = new Set<string>();
    for (const model of MODEL_REGISTRY.models) {
      const key = `${model.provider}/${model.id}`;
      expect(seen.has(key), key).toBe(false);
      seen.add(key);
      expect(MODEL_PROVIDERS).toContain(model.provider);
      expect(MODEL_TIERS).toContain(model.tier);
      expect(model.requestsPer1000Rows).toBeGreaterThan(0);
      expect(model.price.per).toBe("tokens");
    }
  });

  it("offers Perplexity's Decider through OpenRouter, and Anthropic's cheaper and more expensive models", () => {
    expect(findModel("openrouter", "perplexity/pplx-decider-v1.3:free")?.tier).toBe("system1");
    expect(findModel("anthropic", "claude-haiku-5-5")?.tier).toBe("cheaper");
    expect(findModel("anthropic", "claude-sonnet-5-5")?.tier).toBe("cheaper");
    expect(findModel("anthropic", "claude-opus-5-5")?.tier).toBe("expensive");
    expect(findModel("anthropic", "claude-opus-5-5")?.explains).toBe(true);
    expect(findModel("openai", "claude-opus-5-5")).toBeUndefined();
  });

  it("is cut down to the providers the user has keys for", () => {
    expect(registryFor([]).models).toEqual([]);
    const anthropic = registryFor(["anthropic"]);
    expect(anthropic.version).toBe(MODEL_REGISTRY.version);
    expect(new Set(anthropic.models.map((model) => model.provider))).toEqual(
      new Set(["anthropic"]),
    );
    expect(registryFor(["openrouter", "openai"]).models.map((model) => model.id)).toEqual([
      "perplexity/pplx-decider-v1.3:free",
    ]);
    expect(registryFor(["anthropic", "openrouter"]).models).toEqual(MODEL_REGISTRY.models);
  });

  it("groups models by tier, in tier order, leaving out empty tiers", () => {
    expect(modelsByTier(MODEL_REGISTRY).map((group) => group.tier)).toEqual([
      "system1",
      "cheaper",
      "expensive",
    ]);
    expect(modelsByTier(registryFor(["openrouter"])).map((group) => group.label)).toEqual([
      "System 1 models",
    ]);
  });
});

describe("the estimate of an AI name match", () => {
  const model = (id: string) => {
    const found = findModel(
      id === "perplexity/pplx-decider-v1.3:free" ? "openrouter" : "anthropic",
      id,
    );
    if (found === undefined) {
      throw new Error(id);
    }
    return found;
  };
  const shape = { candidates: 5, identifiers: 1 };
  const perInput =
    MATCH_PROMPT.baseTokens +
    5 * MATCH_PROMPT.tokensPerCandidate +
    6 * 2 * MATCH_PROMPT.tokensPerValue;

  it("asks once per distinct name, at the registry's requests per 1,000 rows", () => {
    expect(estimateMatch(model("claude-haiku-5-5"), 1200, shape).requests).toBe(1200);
    expect(
      estimateMatch({ ...model("claude-haiku-5-5"), requestsPer1000Rows: 500 }, 3, shape),
    ).toMatchObject({ requests: 2 });
    expect(estimateMatch(model("claude-haiku-5-5"), 0, shape)).toEqual({
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      cost: 0,
    });
  });

  it("counts the prompt, each candidate, and each name or identifier sent", () => {
    const haiku = estimateMatch(model("claude-haiku-5-5"), 1000, shape);
    expect(haiku.inputTokens).toBe(1000 * perInput);
    expect(haiku.outputTokens).toBe(1000 * MATCH_PROMPT.outputTokens.short);
    expect(haiku.cost).toBeCloseTo((haiku.inputTokens * 0.1 + haiku.outputTokens * 0.5) / 1e6, 10);
    const more = estimateMatch(model("claude-haiku-5-5"), 1000, { candidates: 10, identifiers: 2 });
    expect(more.inputTokens).toBeGreaterThan(haiku.inputTokens);
  });

  it("gives a model that explains each decision its longer answers", () => {
    const opus = estimateMatch(model("claude-opus-5-5"), 100, shape);
    expect(opus.outputTokens).toBe(100 * MATCH_PROMPT.outputTokens.explains);
    expect(opus.cost).toBeCloseTo((opus.inputTokens * 4 + opus.outputTokens * 20) / 1e6, 10);
  });

  it("prices the free Decider at nothing, under OpenRouter's daily limit for free models", () => {
    // OpenRouter's limits page: a free model allows 50 requests a day without bought credits.
    const decider = model("perplexity/pplx-decider-v1.3:free");
    expect(estimateMatch(decider, 100, shape).cost).toBe(0);
    expect(decider.freeRequestsPerDay).toBe(50);
  });

  it("prices a model per request, and not at all while its price is not confirmed", () => {
    const decider = model("perplexity/pplx-decider-v1.3:free");
    const unpriced = { ...decider, price: { per: "request" as const, perRequest: null } };
    expect(estimateMatch(unpriced, 100, shape).cost).toBeNull();
    const priced = { ...decider, price: { per: "request" as const, perRequest: 0.002 } };
    expect(estimateMatch(priced, 100, shape).cost).toBeCloseTo(0.2, 10);
  });
});

describe("the estimate of a Classify or Extract step", () => {
  const model = (id: string) => {
    const found = MODEL_REGISTRY.models.find((item) => item.id === id);
    if (found === undefined) {
      throw new Error(`No model ${id}.`);
    }
    return found;
  };

  it("asks once per distinct row, counting the prompt, each category, and each column sent", () => {
    const haiku = estimateRows(model("claude-haiku-5-5"), 250, { columns: 2, categories: 4 });
    const perInput =
      ROW_PROMPT.baseTokens + 4 * ROW_PROMPT.tokensPerCategory + 2 * ROW_PROMPT.tokensPerValue;
    expect(haiku).toEqual({
      requests: 250,
      inputTokens: 250 * perInput,
      outputTokens: 250 * ROW_PROMPT.outputTokens.short,
      cost: (250 * perInput * 0.1 + 250 * ROW_PROMPT.outputTokens.short * 0.5) / 1e6,
    });
    const opus = estimateRows(model("claude-opus-5-5"), 10, { columns: 1, categories: 0 });
    expect(opus.outputTokens).toBe(10 * ROW_PROMPT.outputTokens.explains);
    expect(
      estimateRows(model("perplexity/pplx-decider-v1.3:free"), 10, { columns: 1, categories: 2 })
        .cost,
    ).toBe(0);
    expect(estimateRows(model("claude-haiku-5-5"), 0, { columns: 3, categories: 2 })).toEqual({
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      cost: 0,
    });
  });

  it("says which models can write an answer, as Extract needs", () => {
    expect(MODEL_REGISTRY.models.filter((item) => !item.writesText).map((item) => item.id)).toEqual(
      ["perplexity/pplx-decider-v1.3:free"],
    );
  });
});

describe("AI keys on the run command", () => {
  const run = {
    type: "run",
    runId: "r1",
    plan: emptyPlan(),
    datasets: [],
    resume: null,
  };
  const aiKeys = {
    anthropic: { apiKey: "sk-ant-test-0000000000000000", workspaceId: null },
    openrouter: { apiKey: "or-test-00000000000000000000" },
  };

  it("are taken on a run", () => {
    const parsed = commandSchema.parse({ ...run, aiKeys });
    expect(parsed.type === "run" && parsed.aiKeys).toEqual(aiKeys);
    const without = commandSchema.parse(run);
    expect(without.type === "run" && without.aiKeys).toBeUndefined();
  });

  it("are dropped from every other command", () => {
    const parsed = commandSchema.parse({
      type: "estimate",
      runId: "r1",
      plan: emptyPlan(),
      datasets: [],
      aiKeys,
    });
    expect("aiKeys" in parsed).toBe(false);
  });

  it("are dropped when a browser sends them to start a run", () => {
    const parsed = startRunBodySchema.parse({ kind: "run", plan: emptyPlan(), aiKeys });
    expect("aiKeys" in parsed).toBe(false);
  });

  it("refuse a provider the registry does not know", () => {
    expect(commandSchema.safeParse({ ...run, aiKeys: { openai: { apiKey: "x" } } }).success).toBe(
      false,
    );
  });
});
