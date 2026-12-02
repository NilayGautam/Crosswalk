import {
  DEFAULT_AI_MATCH,
  DEFAULT_FUZZY,
  DEFAULT_NAME_MATCH,
  type Plan,
} from "@crosswalk/contract";
import type { Command, RunRecord } from "@crosswalk/contract/folder";
import { MODEL_REGISTRY, type ModelRegistry } from "@crosswalk/contract/models";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  Browser,
  card,
  type FakeCommand,
  openCanvas,
  planWithFile,
  startTestServer,
  type TestServer,
} from "./harness";

let server: TestServer;

beforeEach(async () => {
  server = await startTestServer();
});

afterEach(async () => {
  await server.close();
});

const ANTHROPIC_KEY = "sk-ant-api03-test-key-that-is-long-enough-0001";
const OPENROUTER_KEY = "sk-or-v1-test-key-that-is-long-enough-000000001";

async function userIdOf(browser: Browser): Promise<string> {
  const response = await browser.fetch("/api/me");
  return ((await response.json()) as { id: string }).id;
}

interface Ids {
  cases: string;
  firms: string;
}

/** A Bring over of firms onto cases, paired by a name match that ends with an AI step. */
function aiMatch(ids: Ids, stepId: string, number: number) {
  return {
    id: stepId,
    status: "confirmed" as const,
    createdBy: "user" as const,
    tool: "bring_over" as const,
    far: ids.firms,
    columns: ["gvkey"],
    pairing: {
      kind: "columns" as const,
      left: "name",
      right: "name",
      rule: {
        kind: "name_match" as const,
        normalize: null,
        confirmWith: null,
        nameMatch: {
          ...DEFAULT_NAME_MATCH,
          depth: { fuzzy: { ...DEFAULT_FUZZY, matchAt: null }, ai: DEFAULT_AI_MATCH },
        },
        window: null,
      },
    },
    multiple: "first" as const,
    number,
    color: number - 1,
    restored: [],
  };
}

/**
 * A plan writing one file, with an AI name match on the cases card that uses
 * this provider and model, as the estimate screen would have set it.
 */
function matching(
  ids: Ids,
  provider: "anthropic" | "openrouter" | "openai",
  model: string,
  stepId = "b1",
): Plan {
  const plan = planWithFile("cases_out", { id: ids.cases, column: "case_id" });
  const dataset = (id: string) => ({
    id,
    status: "confirmed" as const,
    createdBy: "user" as const,
    name: null,
    origin: { kind: "dataset" as const, datasetId: id },
    steps: [],
  });
  return {
    ...plan,
    cards: [{ ...dataset(ids.cases), steps: [aiMatch(ids, stepId, 1)] }, dataset(ids.firms)],
    runChoices: {
      aiSteps: {
        [stepId]: {
          provider,
          model,
          columns: [
            { columnId: "near:name", send: "value" },
            { columnId: "far:name", send: "value" },
          ],
        },
      },
      audits: { [stepId]: { kind: "none", judge: null, seed: 1 } },
    },
  };
}

/** Two AI name matches, one on Anthropic and one on OpenRouter. */
function bothProviders(ids: Ids): Plan {
  const plan = matching(ids, "anthropic", "claude-haiku-5-5");
  const [cases, firms] = plan.cards;
  if (cases === undefined || firms === undefined) {
    throw new Error("Expected the two cards.");
  }
  return {
    ...plan,
    cards: [{ ...cases, steps: [...cases.steps, aiMatch(ids, "b2", 2)] }, firms],
    runChoices: {
      aiSteps: {
        ...plan.runChoices?.aiSteps,
        b2: {
          provider: "openrouter",
          model: "perplexity/pplx-decider-v1.3:free",
          columns: [
            { columnId: "near:name", send: "tokens" },
            { columnId: "far:name", send: "tokens" },
          ],
        },
      },
      audits: {
        ...plan.runChoices?.audits,
        b2: { kind: "none", judge: null, seed: 1 },
      },
    },
  };
}

async function connected() {
  const opened = await openCanvas(server, [
    card("cases.csv", ["case_id", "name"]),
    card("firms.csv", ["name", "gvkey"]),
  ]);
  const ids: Ids = { cases: opened.ids["cases.csv"] ?? "", firms: opened.ids["firms.csv"] ?? "" };
  const userId = await userIdOf(opened.browser);
  return { ...opened, ids, datasetId: ids.cases, userId };
}

function start(browser: Browser, sessionId: string, body: Record<string, unknown>) {
  return browser.json(`/api/sessions/${sessionId}/runs`, "POST", body);
}

function keysOf(command: Command): unknown {
  return command.type === "run" ? command.aiKeys : undefined;
}

async function finish(command: FakeCommand, runId: string) {
  await command.report({ runId, state: "failed", step: "", result: null, error: "Stopped." });
}

describe("handing a run the keys its AI steps use", () => {
  it("unseals only the providers the plan's AI steps use", async () => {
    const { browser, sessionId, command, ids, userId } = await connected();
    await server.keys.put(userId, "anthropic", { apiKey: ANTHROPIC_KEY, workspaceId: null });
    await server.keys.put(userId, "openrouter", { apiKey: OPENROUTER_KEY, workspaceId: null });

    const response = await start(browser, sessionId, {
      kind: "run",
      plan: matching(ids, "openrouter", "perplexity/pplx-decider-v1.3:free"),
    });
    expect(response.status).toBe(201);
    const sent = await command.nextCommand(0);
    expect(keysOf(sent)).toEqual({ openrouter: { apiKey: OPENROUTER_KEY } });
  });

  it("unseals both providers when two steps use one each, with the Anthropic workspace", async () => {
    const { browser, sessionId, command, ids, userId } = await connected();
    await server.keys.put(userId, "anthropic", {
      apiKey: ANTHROPIC_KEY,
      workspaceId: "wrkspc_abc123",
    });
    await server.keys.put(userId, "openrouter", { apiKey: OPENROUTER_KEY, workspaceId: null });
    expect(
      (await start(browser, sessionId, { kind: "run", plan: bothProviders(ids) })).status,
    ).toBe(201);
    expect(keysOf(await command.nextCommand(0))).toEqual({
      anthropic: { apiKey: ANTHROPIC_KEY, workspaceId: "wrkspc_abc123" },
      openrouter: { apiKey: OPENROUTER_KEY },
    });
  });

  it("hands no keys to an estimate or to a run with no AI step", async () => {
    const { browser, sessionId, command, ids, datasetId, userId } = await connected();
    await server.keys.put(userId, "anthropic", { apiKey: ANTHROPIC_KEY, workspaceId: null });
    const plan = matching(ids, "anthropic", "claude-opus-5-5");
    expect((await start(browser, sessionId, { kind: "estimate", plan })).status).toBe(201);
    const estimate = await command.nextCommand(0);
    expect(JSON.stringify(estimate)).not.toContain(ANTHROPIC_KEY);
    await command.report({
      runId: (estimate as { runId: string }).runId,
      state: "estimated",
      step: "",
      result: null,
      error: null,
    });

    const plain = planWithFile("cases_out", { id: datasetId, column: "case_id" });
    expect((await start(browser, sessionId, { kind: "run", plan: plain })).status).toBe(201);
    const run = await command.nextCommand(1);
    expect(run.type).toBe("run");
    expect("aiKeys" in run).toBe(false);
  });

  it("refuses a run whose provider has no key, in a sentence that says which to add", async () => {
    const { browser, sessionId, command, ids, userId } = await connected();
    await server.keys.put(userId, "anthropic", { apiKey: ANTHROPIC_KEY, workspaceId: null });
    const response = await start(browser, sessionId, {
      kind: "run",
      plan: matching(ids, "openrouter", "perplexity/pplx-decider-v1.3:free"),
    });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string; code: string };
    expect(body.code).toBe("ai_key_missing");
    expect(body.error).toBe(
      "This run's AI steps use OpenRouter, and you have no OpenRouter key. Add one on the AI keys page, then press Run again.",
    );
    expect(JSON.stringify(body)).not.toContain(ANTHROPIC_KEY);
    expect(command.commands).toEqual([]);
  });

  it("refuses a model the registry does not offer, and a step with no model", async () => {
    const { browser, sessionId, ids, userId } = await connected();
    await server.keys.put(userId, "anthropic", { apiKey: ANTHROPIC_KEY, workspaceId: null });
    const unknown = await start(browser, sessionId, {
      kind: "run",
      plan: matching(ids, "anthropic", "claude-made-up"),
    });
    expect(unknown.status).toBe(409);
    expect(((await unknown.json()) as { error: string }).error).toMatch(
      /uses a model Crosswalk does not offer/,
    );
    const openai = await start(browser, sessionId, {
      kind: "run",
      plan: matching(ids, "openai", "claude-opus-5-5"),
    });
    expect(openai.status).toBe(409);
  });

  it("never keeps the keys on the session, in what the browser reads, or in a report", async () => {
    const { browser, sessionId, command, ids, userId } = await connected();
    await server.keys.put(userId, "anthropic", { apiKey: ANTHROPIC_KEY, workspaceId: null });
    const response = await start(browser, sessionId, {
      kind: "run",
      plan: matching(ids, "anthropic", "claude-opus-5-5"),
    });
    const text = await response.text();
    expect(text).not.toContain(ANTHROPIC_KEY);
    const { run } = JSON.parse(text) as { run: RunRecord };
    expect(keysOf(await command.nextCommand(0))).toBeDefined();

    const session = server.hub.get(userId, sessionId);
    expect(JSON.stringify(session?.run)).not.toContain(ANTHROPIC_KEY);
    const latest = await browser.fetch(`/api/sessions/${sessionId}/runs/latest`);
    expect(await latest.text()).not.toContain(ANTHROPIC_KEY);
    const view = await browser.fetch(`/api/sessions/${sessionId}`);
    expect(await view.text()).not.toContain(ANTHROPIC_KEY);
    await finish(command, run.id);
    expect(JSON.stringify(server.hub.get(userId, sessionId)?.run)).not.toContain(ANTHROPIC_KEY);
  });

  it("unseals the key afresh for a run resumed after a reconnect, never reusing an old one", async () => {
    const { browser, sessionId, command, ids, userId } = await connected();
    await server.keys.put(userId, "anthropic", { apiKey: ANTHROPIC_KEY, workspaceId: null });
    const plan = matching(ids, "anthropic", "claude-opus-5-5");
    const first = (await (await start(browser, sessionId, { kind: "run", plan })).json()) as {
      run: RunRecord;
    };
    expect(keysOf(await command.nextCommand(0))).toEqual({
      anthropic: { apiKey: ANTHROPIC_KEY, workspaceId: null },
    });

    // The command loses its connection and comes back: nothing is sent again.
    await command.disconnect();
    await command.connect();
    await finish(command, first.run.id);
    expect(command.commands).toHaveLength(1);

    // The key is replaced, and the next run is handed the new one.
    const replaced = "sk-ant-api03-test-key-that-is-long-enough-0002";
    await server.keys.put(userId, "anthropic", { apiKey: replaced, workspaceId: null });
    expect((await start(browser, sessionId, { kind: "run", plan })).status).toBe(201);
    const second = await command.nextCommand(1);
    expect(keysOf(second)).toEqual({ anthropic: { apiKey: replaced, workspaceId: null } });
    expect(JSON.stringify(second)).not.toContain(ANTHROPIC_KEY);

    // Once the key is removed, a run asks for it again instead of using one it had.
    await finish(command, (second as { runId: string }).runId);
    await server.keys.remove(userId, "anthropic");
    const refused = await start(browser, sessionId, { kind: "run", plan });
    expect(refused.status).toBe(409);
    expect(command.commands).toHaveLength(2);
  });
});

describe("a run's audits", () => {
  it("are refused until each AI name match chooses one, and never for an estimate", async () => {
    const { browser, sessionId, command, ids, userId } = await connected();
    await server.keys.put(userId, "openrouter", { apiKey: OPENROUTER_KEY, workspaceId: null });
    const plan = matching(ids, "openrouter", "perplexity/pplx-decider-v1.3:free");
    const unchosen: Plan = {
      ...plan,
      runChoices: { aiSteps: plan.runChoices?.aiSteps ?? {} },
    };
    const refused = await start(browser, sessionId, { kind: "run", plan: unchosen });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe(
      "Bring over 1 from firms.csv onto cases.csv has no audit chosen. Choose one on the estimate screen, or choose no audit.",
    );
    expect(command.commands).toEqual([]);
    expect((await start(browser, sessionId, { kind: "estimate", plan: unchosen })).status).toBe(
      201,
    );
  });

  it("hand the judge's key too, and refuse a judge that is the matcher", async () => {
    const { browser, sessionId, command, ids, userId } = await connected();
    await server.keys.put(userId, "anthropic", { apiKey: ANTHROPIC_KEY, workspaceId: null });
    await server.keys.put(userId, "openrouter", { apiKey: OPENROUTER_KEY, workspaceId: null });
    const plan = matching(ids, "openrouter", "perplexity/pplx-decider-v1.3:free");
    const judged = (judge: { provider: "anthropic" | "openrouter"; model: string }): Plan => ({
      ...plan,
      runChoices: {
        aiSteps: plan.runChoices?.aiSteps ?? {},
        audits: { b1: { kind: "wide", judge, seed: 20261129 } },
      },
    });
    const same = await start(browser, sessionId, {
      kind: "run",
      plan: judged({ provider: "openrouter", model: "perplexity/pplx-decider-v1.3:free" }),
    });
    expect(same.status).toBe(409);
    expect(((await same.json()) as { error: string }).error).toMatch(
      /would be judged by Perplexity Decider V1.3 \(free\), the model that made its matches/,
    );
    const response = await start(browser, sessionId, {
      kind: "run",
      plan: judged({ provider: "anthropic", model: "claude-haiku-5-5" }),
    });
    expect(response.status).toBe(201);
    expect(keysOf(await command.nextCommand(0))).toEqual({
      anthropic: { apiKey: ANTHROPIC_KEY, workspaceId: null },
      openrouter: { apiKey: OPENROUTER_KEY },
    });
  });
});

describe("a Classify step", () => {
  it("is handed its model's key, and refused until it chooses an audit", async () => {
    const { browser, sessionId, command, ids, userId } = await connected();
    await server.keys.put(userId, "anthropic", { apiKey: ANTHROPIC_KEY, workspaceId: null });
    const plan = matching(ids, "anthropic", "claude-opus-5-5", "c1");
    const [cases, firms] = plan.cards;
    if (cases === undefined || firms === undefined) {
      throw new Error("Expected the two cards.");
    }
    const classifying = (audits: NonNullable<Plan["runChoices"]>["audits"]): Plan => ({
      ...plan,
      cards: [
        {
          ...cases,
          steps: [
            {
              id: "c1",
              status: "confirmed",
              createdBy: "user",
              tool: "classify",
              name: "kind",
              categories: ["bank", "other"],
              allowUnsure: true,
              allowOther: false,
              columns: ["case_id"],
              note: "",
              keepDecisions: "run_folder",
              promptVersion: "1",
            },
          ],
        },
        firms,
      ],
      runChoices: {
        aiSteps: {
          c1: {
            provider: "anthropic",
            model: "claude-haiku-5-5",
            columns: [{ columnId: "case_id", send: "value" }],
          },
        },
        ...(audits === undefined ? {} : { audits }),
      },
    });
    const refused = await start(browser, sessionId, { kind: "run", plan: classifying(undefined) });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe(
      "Step 1 on cases.csv (Classify) has no audit chosen. Choose one on the estimate screen, or choose no audit.",
    );
    expect(command.commands).toEqual([]);
    const judged = classifying({
      c1: { kind: "wide", judge: { provider: "anthropic", model: "claude-opus-5-5" }, seed: 4 },
    });
    expect((await start(browser, sessionId, { kind: "run", plan: judged })).status).toBe(201);
    expect(keysOf(await command.nextCommand(0))).toEqual({
      anthropic: { apiKey: ANTHROPIC_KEY, workspaceId: null },
    });
  });
});

describe("the models the estimate screen offers", () => {
  async function models(browser: Browser): Promise<ModelRegistry> {
    const response = await browser.fetch("/api/ai-models");
    expect(response.status).toBe(200);
    return (await response.json()) as ModelRegistry;
  }

  it("are only those of providers the user has a key for", async () => {
    const browser = new Browser(server);
    await browser.signUp("ada@example.com");
    const userId = await userIdOf(browser);
    expect(await models(browser)).toEqual({
      version: MODEL_REGISTRY.version,
      models: [],
      matchPrompt: MODEL_REGISTRY.matchPrompt,
      matchWriter: MODEL_REGISTRY.matchWriter,
      rowPrompt: MODEL_REGISTRY.rowPrompt,
    });

    await server.keys.put(userId, "openrouter", { apiKey: OPENROUTER_KEY, workspaceId: null });
    const openrouter = await models(browser);
    expect(openrouter.models.map((model) => model.id)).toEqual([
      "perplexity/pplx-decider-v1.3:free",
    ]);

    await server.keys.put(userId, "anthropic", { apiKey: ANTHROPIC_KEY, workspaceId: null });
    const both = await models(browser);
    expect(both).toEqual(MODEL_REGISTRY);
    expect(JSON.stringify(both)).not.toContain(ANTHROPIC_KEY);
    expect(JSON.stringify(both)).not.toContain(OPENROUTER_KEY);
  });

  it("are another user's own, never the keys of someone else", async () => {
    const ada = new Browser(server);
    await ada.signUp("ada@example.com");
    await server.keys.put(await userIdOf(ada), "anthropic", {
      apiKey: ANTHROPIC_KEY,
      workspaceId: null,
    });
    const grace = new Browser(server);
    await grace.signUp("grace@example.com");
    expect((await models(grace)).models).toEqual([]);
  });
});
