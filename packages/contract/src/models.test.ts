import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { commandSchema, startRunBodySchema } from "./folder";
import {
  findModel,
  MODEL_PROVIDERS,
  MODEL_REGISTRY,
  MODEL_TIERS,
  modelsByTier,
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
      if (model.provider === "typesafe") {
        expect(model.price.per).toBe("request");
      } else {
        expect(model.price.per).toBe("tokens");
      }
    }
  });

  it("offers TypeSafe's System One, and Anthropic's cheaper and more expensive models", () => {
    expect(findModel("typesafe", "jev-latest")?.tier).toBe("system1");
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
    expect(registryFor(["typesafe", "openai"]).models.map((model) => model.id)).toEqual([
      "jev-latest",
    ]);
    expect(registryFor(["anthropic", "typesafe"]).models).toEqual(MODEL_REGISTRY.models);
  });

  it("groups models by tier, in tier order, leaving out empty tiers", () => {
    expect(modelsByTier(MODEL_REGISTRY).map((group) => group.tier)).toEqual([
      "system1",
      "cheaper",
      "expensive",
    ]);
    expect(modelsByTier(registryFor(["typesafe"])).map((group) => group.label)).toEqual([
      "System 1 models",
    ]);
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
    typesafe: { apiKey: "ts-test-00000000000000000000" },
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
