import { type Plan, planProblems } from "@crosswalk/contract";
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

/** Classify is still switched off, so the plan check lets it through here to reach the keys. */
const SWITCHED_OFF = /Classify comes with AI steps in v3/;

beforeEach(async () => {
  server = await startTestServer({
    checkPlan: (plan, datasets) =>
      planProblems(plan, datasets).filter((problem) => !SWITCHED_OFF.test(problem)),
  });
});

afterEach(async () => {
  await server.close();
});

const ANTHROPIC_KEY = "sk-ant-api03-test-key-that-is-long-enough-0001";
const TYPESAFE_KEY = "ts-test-key-that-is-long-enough-000000001";

async function userIdOf(browser: Browser): Promise<string> {
  const response = await browser.fetch("/api/me");
  return ((await response.json()) as { id: string }).id;
}

/**
 * A plan writing one file, with a Classify step on the cases card that uses
 * this provider and model, as the estimate screen would have set it. No plan
 * can carry out an AI step yet, but the server hands its keys over already.
 */
function classifying(
  datasetId: string,
  provider: "anthropic" | "typesafe" | "openai",
  model: string,
  stepId = "c1",
): Plan {
  const plan = planWithFile("cases_out", { id: datasetId, column: "case_id" });
  return {
    ...plan,
    cards: [
      {
        id: datasetId,
        status: "confirmed",
        createdBy: "user",
        name: null,
        origin: { kind: "dataset", datasetId },
        steps: [
          {
            id: stepId,
            status: "confirmed",
            createdBy: "user",
            tool: "classify",
            name: "kind",
            categories: ["bank", "other"],
            columns: ["case_id"],
          },
        ],
      },
    ],
    runChoices: {
      aiSteps: {
        [stepId]: { provider, model, columns: [{ columnId: "case_id", send: "value" }] },
      },
    },
  };
}

/** Two Classify steps, one on Anthropic and one on TypeSafe. */
function bothProviders(datasetId: string): Plan {
  const plan = classifying(datasetId, "anthropic", "claude-haiku-5-5");
  const firstCard = plan.cards[0];
  const firstStep = firstCard?.steps[0];
  if (firstCard === undefined || firstStep?.tool !== "classify") {
    throw new Error("Expected a card with a Classify step.");
  }
  const second: typeof firstStep = { ...firstStep, id: "c2", name: "kind_2" };
  return {
    ...plan,
    cards: [{ ...firstCard, steps: [firstStep, second] }],
    runChoices: {
      aiSteps: {
        ...plan.runChoices?.aiSteps,
        c2: {
          provider: "typesafe",
          model: "jev-latest",
          columns: [{ columnId: "case_id", send: "tokens" }],
        },
      },
    },
  };
}

async function connected() {
  const opened = await openCanvas(server, [card("cases.csv", ["case_id", "gvkey"])]);
  const datasetId = opened.command.canvas?.datasets[0]?.id ?? "";
  const userId = await userIdOf(opened.browser);
  return { ...opened, datasetId, userId };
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
    const { browser, sessionId, command, datasetId, userId } = await connected();
    await server.keys.put(userId, "anthropic", { apiKey: ANTHROPIC_KEY, workspaceId: null });
    await server.keys.put(userId, "typesafe", { apiKey: TYPESAFE_KEY, workspaceId: null });

    const response = await start(browser, sessionId, {
      kind: "run",
      plan: classifying(datasetId, "typesafe", "jev-latest"),
    });
    expect(response.status).toBe(201);
    const sent = await command.nextCommand(0);
    expect(keysOf(sent)).toEqual({ typesafe: { apiKey: TYPESAFE_KEY } });
  });

  it("unseals both providers when two steps use one each, with the Anthropic workspace", async () => {
    const { browser, sessionId, command, datasetId, userId } = await connected();
    await server.keys.put(userId, "anthropic", {
      apiKey: ANTHROPIC_KEY,
      workspaceId: "wrkspc_abc123",
    });
    await server.keys.put(userId, "typesafe", { apiKey: TYPESAFE_KEY, workspaceId: null });
    expect(
      (await start(browser, sessionId, { kind: "run", plan: bothProviders(datasetId) })).status,
    ).toBe(201);
    expect(keysOf(await command.nextCommand(0))).toEqual({
      anthropic: { apiKey: ANTHROPIC_KEY, workspaceId: "wrkspc_abc123" },
      typesafe: { apiKey: TYPESAFE_KEY },
    });
  });

  it("hands no keys to an estimate or to a run with no AI step", async () => {
    const { browser, sessionId, command, datasetId, userId } = await connected();
    await server.keys.put(userId, "anthropic", { apiKey: ANTHROPIC_KEY, workspaceId: null });
    const plan = classifying(datasetId, "anthropic", "claude-opus-5-5");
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
    const { browser, sessionId, command, datasetId, userId } = await connected();
    await server.keys.put(userId, "anthropic", { apiKey: ANTHROPIC_KEY, workspaceId: null });
    const response = await start(browser, sessionId, {
      kind: "run",
      plan: classifying(datasetId, "typesafe", "jev-latest"),
    });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string; code: string };
    expect(body.code).toBe("ai_key_missing");
    expect(body.error).toBe(
      "This run's AI steps use TypeSafe, and you have no TypeSafe key. Add one on the AI keys page, then press Run again.",
    );
    expect(JSON.stringify(body)).not.toContain(ANTHROPIC_KEY);
    expect(command.commands).toEqual([]);
  });

  it("refuses a model the registry does not offer, and a step with no model", async () => {
    const { browser, sessionId, datasetId, userId } = await connected();
    await server.keys.put(userId, "anthropic", { apiKey: ANTHROPIC_KEY, workspaceId: null });
    const unknown = await start(browser, sessionId, {
      kind: "run",
      plan: classifying(datasetId, "anthropic", "claude-made-up"),
    });
    expect(unknown.status).toBe(409);
    expect(((await unknown.json()) as { error: string }).error).toMatch(
      /uses a model Crosswalk does not offer/,
    );
    const openai = await start(browser, sessionId, {
      kind: "run",
      plan: classifying(datasetId, "openai", "claude-opus-5-5"),
    });
    expect(openai.status).toBe(409);
  });

  it("never keeps the keys on the session, in what the browser reads, or in a report", async () => {
    const { browser, sessionId, command, datasetId, userId } = await connected();
    await server.keys.put(userId, "anthropic", { apiKey: ANTHROPIC_KEY, workspaceId: null });
    const response = await start(browser, sessionId, {
      kind: "run",
      plan: classifying(datasetId, "anthropic", "claude-opus-5-5"),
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
    const { browser, sessionId, command, datasetId, userId } = await connected();
    await server.keys.put(userId, "anthropic", { apiKey: ANTHROPIC_KEY, workspaceId: null });
    const plan = classifying(datasetId, "anthropic", "claude-opus-5-5");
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

describe("a plan whose AI step is still switched off", () => {
  it("is refused before any key is unsealed or sent", async () => {
    await server.close();
    server = await startTestServer();
    const { browser, sessionId, command, datasetId, userId } = await connected();
    await server.keys.put(userId, "anthropic", { apiKey: ANTHROPIC_KEY, workspaceId: null });
    const response = await start(browser, sessionId, {
      kind: "run",
      plan: classifying(datasetId, "anthropic", "claude-opus-5-5"),
    });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toMatch(SWITCHED_OFF);
    expect(command.commands).toEqual([]);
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
    expect(await models(browser)).toEqual({ version: MODEL_REGISTRY.version, models: [] });

    await server.keys.put(userId, "typesafe", { apiKey: TYPESAFE_KEY, workspaceId: null });
    const typesafe = await models(browser);
    expect(typesafe.models.map((model) => model.id)).toEqual(["jev-latest"]);

    await server.keys.put(userId, "anthropic", { apiKey: ANTHROPIC_KEY, workspaceId: null });
    const both = await models(browser);
    expect(both).toEqual(MODEL_REGISTRY);
    expect(JSON.stringify(both)).not.toContain(ANTHROPIC_KEY);
    expect(JSON.stringify(both)).not.toContain(TYPESAFE_KEY);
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
