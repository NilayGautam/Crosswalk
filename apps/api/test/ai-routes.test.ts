import {
  type DatasetCard,
  DEFAULT_FUZZY,
  emptyPlan,
  type Plan,
  type StoredPlan,
} from "@crosswalk/contract";
import type {
  AiKeySummary,
  ChatDone,
  ChatEntry,
  MatchInstructionsAnswer,
  PutKeyResponse,
} from "@crosswalk/contract/ai";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import type { OpenRouterFetch } from "../src/ai/openrouter";
import { sse } from "./anthropic";
import {
  type AnthropicFetch,
  Browser,
  card,
  cliFetch,
  EventReader,
  FakeCommand,
  linkCli,
  placed,
  savedCanvas,
  startTestServer,
  type TestServer,
} from "./harness";

const KEY = "sk-ant-api03-made-up-key-for-tests-WXYZ";

let server: TestServer;

afterEach(async () => {
  await server.close();
});

interface Call {
  url: string;
  key: string | null;
  /** The workspace the request named in the anthropic-workspace-id header, if any. */
  workspace: string | null;
  body: Record<string, unknown> | null;
  signal: AbortSignal | null;
}

/** A stand-in for the Anthropic API that answers from a script and records every call. */
function fakeAnthropic(answer: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch: AnthropicFetch = async (url, init) => {
    const headers = new Headers(init.headers);
    const call: Call = {
      url,
      key:
        headers.get("x-api-key") ?? headers.get("authorization")?.replace(/^Bearer /, "") ?? null,
      workspace: headers.get("anthropic-workspace-id"),
      body:
        typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null,
      signal: init.signal ?? null,
    };
    calls.push(call);
    return answer(call);
  };
  return { calls, fetch };
}

function apiError(status: number, type: string): Response {
  return new Response(
    JSON.stringify({ type: "error", error: { type, message: `made up ${type}` } }),
    {
      status,
      headers: { "content-type": "application/json" },
    },
  );
}

const WORKSPACE = "wrkspc_01AbCdEf23";

/** Anthropic's refusal of a key that belongs to the whole organization, sent without a workspace. */
const NO_WORKSPACE = () =>
  new Response(
    JSON.stringify({
      type: "error",
      error: {
        type: "invalid_request_error",
        message:
          "This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header with the ID of the workspace to use. Add the header, or use an API key that is scoped to a workspace.",
      },
    }),
    { status: 400, headers: { "content-type": "application/json" } },
  );

const WORKSPACE_EXPLAINED =
  "This key belongs to your whole Anthropic organization rather than to one workspace, so Anthropic needs to be told which workspace to use. Either create a key inside a workspace in the Claude Console and use that instead, or enter the workspace ID along with the key. You find it in the Console's workspace settings, and it starts with wrkspc_.";

const MODELS = () =>
  new Response(
    JSON.stringify({
      data: [
        {
          type: "model",
          id: "claude-opus-5-5",
          display_name: "Claude",
          created_at: "2026-01-01T00:00:00Z",
        },
      ],
      has_more: false,
      first_id: "claude-opus-5-5",
      last_id: "claude-opus-5-5",
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

async function signedIn(email = "ada@example.com"): Promise<Browser> {
  const browser = new Browser(server);
  await browser.signUp(email);
  return browser;
}

async function listKeys(browser: Browser): Promise<AiKeySummary[]> {
  const response = await browser.fetch("/api/ai-keys");
  expect(response.status).toBe(200);
  return ((await response.json()) as { keys: AiKeySummary[] }).keys;
}

describe("AI keys", () => {
  it("checks an Anthropic key with one cheap call, then shows only its last four characters", async () => {
    const fake = fakeAnthropic((call) =>
      call.key === KEY ? MODELS() : apiError(401, "authentication_error"),
    );
    server = await startTestServer({ anthropicFetch: fake.fetch });
    const browser = await signedIn();
    expect(await listKeys(browser)).toEqual([]);

    const saved = await browser.json("/api/ai-keys/anthropic", "PUT", { key: `  ${KEY}\n` });
    expect(saved.status).toBe(200);
    const text = await saved.text();
    expect(text).not.toContain("made-up-key");
    const body = JSON.parse(text) as PutKeyResponse;
    expect(body.key).toMatchObject({ provider: "anthropic", last4: "WXYZ" });
    expect(body.note).toBeNull();
    expect(fake.calls).toHaveLength(1);
    const checked = new URL(fake.calls[0]?.url ?? "");
    expect(checked.pathname).toBe("/v1/models");
    expect(checked.searchParams.get("limit")).toBe("1");

    const listed = await browser.fetch("/api/ai-keys");
    const listedText = await listed.text();
    expect(listedText).not.toContain("made-up-key");
    expect((JSON.parse(listedText) as { keys: AiKeySummary[] }).keys).toEqual([body.key]);
  });

  it("refuses a key Anthropic rejects, and stores nothing", async () => {
    const fake = fakeAnthropic(() => apiError(401, "authentication_error"));
    server = await startTestServer({ anthropicFetch: fake.fetch });
    const browser = await signedIn();
    const response = await browser.json("/api/ai-keys/anthropic", "PUT", { key: KEY });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe(
      "Anthropic did not accept this key. Check that you copied all of it and that it has not been turned off.",
    );
    expect(await listKeys(browser)).toEqual([]);
  });

  it("explains a key that needs a workspace, then takes it with the workspace ID", async () => {
    const fake = fakeAnthropic((call) =>
      call.workspace === WORKSPACE ? MODELS() : NO_WORKSPACE(),
    );
    server = await startTestServer({ anthropicFetch: fake.fetch });
    const browser = await signedIn();

    const refused = await browser.json("/api/ai-keys/anthropic", "PUT", { key: KEY });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({
      error: WORKSPACE_EXPLAINED,
      code: "workspace_required",
    });
    expect(fake.calls.map((call) => call.workspace)).toEqual([null]);
    expect(await listKeys(browser)).toEqual([]);

    const malformed = await browser.json("/api/ai-keys/anthropic", "PUT", {
      key: KEY,
      workspaceId: "workspace 1",
    });
    expect(malformed.status).toBe(400);
    expect(((await malformed.json()) as { error: string }).error).toBe(
      "A workspace ID starts with wrkspc_ followed by letters and digits. Copy it from the workspace's settings in the Claude Console.",
    );
    expect(fake.calls).toHaveLength(1);

    const saved = await browser.json("/api/ai-keys/anthropic", "PUT", {
      key: KEY,
      workspaceId: ` ${WORKSPACE} `,
    });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as PutKeyResponse).key).toMatchObject({
      last4: "WXYZ",
      workspaceId: WORKSPACE,
    });
    expect(fake.calls.at(-1)?.workspace).toBe(WORKSPACE);
    expect(fake.calls.at(-1)?.key).toBe(KEY);
    expect((await listKeys(browser)).map((item) => item.workspaceId)).toEqual([WORKSPACE]);
  });

  it("says so when Anthropic cannot check the key, and stores nothing", async () => {
    const fake = fakeAnthropic(() => apiError(529, "overloaded_error"));
    server = await startTestServer({ anthropicFetch: fake.fetch });
    const browser = await signedIn();
    const response = await browser.json("/api/ai-keys/anthropic", "PUT", { key: KEY });
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: string }).error).toBe(
      "Anthropic could not check the key just now. Try again in a moment.",
    );
    expect(await listKeys(browser)).toEqual([]);
  });

  it("stores other providers' keys after the format check, with a note, and calls no one", async () => {
    server = await startTestServer();
    const browser = await signedIn();
    const openai = await browser.json("/api/ai-keys/openai", "PUT", {
      key: "sk-proj-made-up-openai-key-1234",
    });
    expect(openai.status).toBe(200);
    expect(((await openai.json()) as PutKeyResponse).note).toBe(
      "Saved. OpenAI keys are checked the first time Crosswalk uses them.",
    );
    expect((await listKeys(browser)).map((key) => [key.provider, key.last4])).toEqual([
      ["openai", "1234"],
    ]);
    expect(server.anthropicKeys).toEqual([]);
  });

  describe("an OpenRouter key", () => {
    const OPENROUTER_KEY = "sk-or-v1-made-up-openrouter-key-5678";
    /** A stand-in for OpenRouter's GET /api/v1/key, answering with `status` and its body shape. */
    const openrouter = (status: number) => {
      const calls: { url: string; method: string; key: string | null; redirect?: string }[] = [];
      const fetch: OpenRouterFetch = async (url, init) => {
        const header = new Headers(init.headers).get("authorization");
        calls.push({
          url,
          method: init.method ?? "GET",
          key: header?.replace(/^Bearer /, "") ?? null,
          redirect: init.redirect,
        });
        const body =
          status === 200
            ? { data: { label: "sk-or-v1-mad...678", is_free_tier: true, usage: 0 } }
            : { error: { code: status, message: "No auth credentials found" } };
        return new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        });
      };
      return { calls, fetch };
    };

    it("is checked by reading the key's own details, which spends nothing, then saved", async () => {
      const fake = openrouter(200);
      server = await startTestServer({ openrouterFetch: fake.fetch });
      const browser = await signedIn();
      const response = await browser.json("/api/ai-keys/openrouter", "PUT", {
        key: OPENROUTER_KEY,
      });
      expect(response.status).toBe(200);
      expect(((await response.json()) as PutKeyResponse).note).toBeNull();
      expect(fake.calls).toEqual([
        {
          url: "https://openrouter.ai/api/v1/key",
          method: "GET",
          key: OPENROUTER_KEY,
          redirect: "manual",
        },
      ]);
      expect((await listKeys(browser)).map((key) => [key.provider, key.last4])).toEqual([
        ["openrouter", "5678"],
      ]);
    });

    it("is refused in plain words when OpenRouter rejects it, and nothing is stored", async () => {
      const fake = openrouter(401);
      server = await startTestServer({ openrouterFetch: fake.fetch });
      const browser = await signedIn();
      const response = await browser.json("/api/ai-keys/openrouter", "PUT", {
        key: OPENROUTER_KEY,
      });
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: string }).error).toBe(
        "OpenRouter did not accept this key. Check that you copied all of it and that it has not been turned off.",
      );
      expect(await listKeys(browser)).toEqual([]);
    });

    it("is not saved when the check is redirected elsewhere", async () => {
      server = await startTestServer({
        openrouterFetch: async () =>
          new Response(null, { status: 302, headers: { location: "https://example.test/" } }),
      });
      const browser = await signedIn();
      const response = await browser.json("/api/ai-keys/openrouter", "PUT", {
        key: OPENROUTER_KEY,
      });
      expect(response.status).toBe(502);
      expect(await listKeys(browser)).toEqual([]);
    });

    it("is refused in plain words even when the refusal's body breaks off", async () => {
      server = await startTestServer({
        openrouterFetch: async () => {
          const body = new ReadableStream({
            cancel() {
              throw new Error("the connection reset");
            },
          });
          return new Response(body, { status: 401 });
        },
      });
      const browser = await signedIn();
      const response = await browser.json("/api/ai-keys/openrouter", "PUT", {
        key: OPENROUTER_KEY,
      });
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: string }).error).toBe(
        "OpenRouter did not accept this key. Check that you copied all of it and that it has not been turned off.",
      );
      expect(await listKeys(browser)).toEqual([]);
    });

    it("says so when OpenRouter cannot check it, and nothing is stored", async () => {
      server = await startTestServer({
        openrouterFetch: async () => {
          throw new TypeError("fetch failed");
        },
      });
      const browser = await signedIn();
      const response = await browser.json("/api/ai-keys/openrouter", "PUT", {
        key: OPENROUTER_KEY,
      });
      expect(response.status).toBe(502);
      expect(((await response.json()) as { error: string }).error).toBe(
        "OpenRouter could not check the key just now. Try again in a moment.",
      );
      expect(await listKeys(browser)).toEqual([]);
    });
  });

  it("refuses what cannot be a key, in plain words", async () => {
    server = await startTestServer();
    const browser = await signedIn();
    const cases: [unknown, string][] = [
      [{ key: "   " }, "Paste the key."],
      [{ key: "sk-short" }, "That is too short to be a key. Check that you copied all of it."],
      [
        { key: "sk-proj-made up key with spaces" },
        "A key has only letters, digits, and punctuation, with no spaces. Check what you pasted.",
      ],
      [
        { key: `sk-${"x".repeat(600)}` },
        "That is too long to be a key. Check that you copied only the key.",
      ],
      [{ key: "sk-proj-made-up-key-é-1234567" }, "A key has only letters"],
    ];
    for (const [body, message] of cases) {
      const response = await browser.json("/api/ai-keys/openai", "PUT", body);
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: string }).error).toContain(message);
    }
    const unknown = await browser.json("/api/ai-keys/gemini", "PUT", { key: KEY });
    expect(unknown.status).toBe(404);
    expect(await listKeys(browser)).toEqual([]);
  });

  it("replaces and removes a key, for its owner only", async () => {
    server = await startTestServer();
    const ada = await signedIn();
    const grace = await signedIn("grace@example.com");
    await ada.json("/api/ai-keys/openai", "PUT", { key: "sk-proj-made-up-first-AAAA" });
    await ada.json("/api/ai-keys/openai", "PUT", { key: "sk-proj-made-up-second-BBBB" });
    expect((await listKeys(ada)).map((key) => key.last4)).toEqual(["BBBB"]);
    expect(await listKeys(grace)).toEqual([]);

    expect((await grace.json("/api/ai-keys/openai", "DELETE")).status).toBe(404);
    expect((await listKeys(ada)).map((key) => key.last4)).toEqual(["BBBB"]);
    expect((await ada.json("/api/ai-keys/openai", "DELETE")).status).toBe(200);
    expect(await listKeys(ada)).toEqual([]);
    expect((await ada.json("/api/ai-keys/openai", "DELETE")).status).toBe(404);
    expect((await ada.json("/api/ai-keys/gemini", "DELETE")).status).toBe(404);
  });

  it("is for a signed-in browser on a trusted page, never the command", async () => {
    server = await startTestServer();
    expect((await server.request("/api/ai-keys")).status).toBe(401);
    const browser = await signedIn();

    const untrusted = await server.request("/api/ai-keys/openai", {
      method: "PUT",
      headers: {
        origin: "https://elsewhere.example",
        cookie: browser.cookieHeader(),
        "content-type": "application/json",
      },
      body: JSON.stringify({ key: "sk-proj-made-up-openai-key-1234" }),
    });
    expect(untrusted.status).toBe(403);

    const cli = cliFetch(server, await linkCli(server, browser));
    for (const [method, path, body] of [
      ["GET", "/api/ai-keys", undefined],
      ["PUT", "/api/ai-keys/openai", { key: "sk-proj-made-up-openai-key-1234" }],
      ["DELETE", "/api/ai-keys/openai", undefined],
    ] as const) {
      const response = await cli(path, method, body);
      expect(response.status).toBe(403);
      expect(((await response.json()) as { error: string }).error).toMatch(
        /in the browser, not by the command\.$/,
      );
    }
    expect(await listKeys(browser)).toEqual([]);
  });
});

describe("the chat", () => {
  /** A person with a canvas holding two datasets, its command running, and their Anthropic key added. */
  async function project(
    options: { key?: boolean; workspaceId?: string; more?: DatasetCard[]; chat?: ChatEntry[] } = {},
  ) {
    const browser = await signedIn();
    const send = cliFetch(server, await linkCli(server, browser));
    const cards = [
      card("cases.csv", ["case_id", "gvkey"]),
      card("firms.csv", ["gvkey", "firm_name"]),
      ...(options.more ?? []),
    ];
    const canvas = savedCanvas({
      datasets: cards.map((item, index) => ({ ...placed(item.key, []), ...item, x: index * 400 })),
      chat: options.chat ?? [],
    });
    const { command, opened } = await FakeCommand.start(send, { canvas, datasets: cards });
    if (options.key !== false) {
      const saved = await browser.json("/api/ai-keys/anthropic", "PUT", {
        key: KEY,
        workspaceId: options.workspaceId,
      });
      expect(saved.status).toBe(200);
    }
    const id = (name: string) => canvas.datasets.find((item) => item.name === name)?.id ?? "";
    return {
      browser,
      sessionId: opened.sessionId,
      projectId: opened.sessionId,
      send,
      command,
      cases: id("cases.csv"),
      firms: id("firms.csv"),
    };
  }

  function chat(browser: Browser, sessionId: string, body: Record<string, unknown>) {
    return browser.json(`/api/sessions/${sessionId}/chat`, "POST", {
      message: "Start from the cases and add their ids.",
      plan: emptyPlan(),
      revision: 0,
      ...body,
    });
  }

  async function events(response: Response) {
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = new EventReader(response);
    const seen: { event: string; data: unknown }[] = [];
    for (;;) {
      const next = await reader.next();
      if (next === null) {
        return seen;
      }
      seen.push({ event: next.event, data: next.data === "" ? null : JSON.parse(next.data) });
    }
  }

  /** Answers the key check, then each Messages request with the next scripted reply. */
  function scripted(replies: ((call: Call) => Response)[]) {
    return fakeAnthropic((call) => {
      if (new URL(call.url).pathname === "/v1/models") {
        return MODELS();
      }
      const next = replies.shift();
      if (next === undefined) {
        throw new Error("More requests than the test expected.");
      }
      return next(call);
    });
  }

  /** The canvas JSON the model was shown with the newest message. */
  function canvasOf(call: Call | undefined): { cards: { id: string; name: string }[] } {
    const messages = call?.body?.messages as { content: { type: string; text?: string }[] }[];
    const text = messages.at(-1)?.content[0]?.text ?? "";
    return JSON.parse(text.replace(/^<canvas>\n/, "").replace(/\n<\/canvas>$/, ""));
  }

  it("streams a tool call's plan, then the reply, then everything it proposed", async () => {
    let datasetId = "";
    const fake = scripted([
      (call) => {
        datasetId = canvasOf(call).cards.find((item) => item.name === "cases.csv")?.id ?? "";
        return sse(
          [
            {
              type: "tool_use",
              id: "toolu_1",
              name: "add_output_file",
              input: { fileName: "case_ids", format: "csv", cardId: datasetId },
            },
          ],
          "tool_use",
        );
      },
      () => sse([{ type: "text", text: "I added the case ids." }], "end_turn"),
    ]);
    server = await startTestServer({ anthropicFetch: fake.fetch });
    const { browser, projectId, cases, command } = await project({
      chat: [
        { role: "user", text: "Hello" },
        { role: "assistant", text: "Hello. What file do you want?" },
        // A reply that was declined is not sent to the model again.
        { role: "user", text: "Something else" },
        { role: "assistant", text: "", refused: true },
      ],
    });

    const seen = await events(await chat(browser, projectId, {}));
    expect(datasetId).toBe(cases);
    expect(seen.map((item) => item.event)).toEqual(["plan", "text", "done"]);
    const proposed = (seen[0]?.data as { plan: Plan } | undefined)?.plan.outputs;
    expect(proposed).toEqual([
      expect.objectContaining({
        fileName: "case_ids",
        status: "proposed",
        createdBy: "ai",
        cardId: cases,
      }),
    ]);
    expect(seen[1]?.data).toEqual({ delta: "I added the case ids." });
    const done = seen[2]?.data as ChatDone;
    expect(done).toMatchObject({ changed: true, refused: false, reply: "I added the case ids." });
    expect(done.plan.outputs).toEqual(proposed);

    // The user's own key went to Anthropic, and the saved chat came before the new message.
    const messageCalls = fake.calls.filter((call) => call.url.includes("/v1/messages"));
    expect(messageCalls.map((call) => call.key)).toEqual([KEY, KEY]);
    const sent = messageCalls[0]?.body?.messages as { role: string }[];
    expect(sent.map((message) => message.role)).toEqual(["user", "assistant", "user"]);

    // The chat proposes; it never saves the plan.
    const stored = (await (
      await browser.fetch(`/api/sessions/${projectId}/plan`)
    ).json()) as StoredPlan;
    expect(stored.revision).toBe(0);

    // The finished turn is sent to the command, which saves it in the canvas's chat.
    await command.until(() => command.changes.some((change) => change.kind === "chat"));
    const turn = {
      kind: "chat",
      entries: [
        { role: "user", text: "Start from the cases and add their ids." },
        { role: "assistant", text: "I added the case ids." },
      ],
    };
    expect(command.changes.filter((change) => change.kind === "chat")).toEqual([turn]);
    await expect
      .poll(async () => {
        const saved = (await (await browser.fetch(`/api/sessions/${projectId}/chat`)).json()) as {
          entries: ChatEntry[];
        };
        return saved.entries.slice(-2);
      })
      .toEqual(turn.entries);
  });

  /** A tool call that adds a step to the card with this name, as the model was shown it. */
  function stepOn(call: Call, cardName: string, id: string, step: Record<string, unknown>) {
    const cardId = canvasOf(call).cards.find((item) => item.name === cardName)?.id ?? "";
    return { type: "tool_use", id, name: "add_step", input: { cardId, step } };
  }

  /** The names of the Formula steps on a card of the plan. */
  function formulaNames(plan: Plan, cardId: string): string[] {
    const steps = plan.cards.find((item) => item.id === cardId)?.steps ?? [];
    return steps.flatMap((step) => (step.tool === "formula" ? [step.name] : []));
  }

  it("records what no tool can do as a template request, in the reply and the canvas folder", async () => {
    const ask = (id: string, request: string) => ({
      type: "tool_use",
      id,
      name: "request_template",
      input: { request },
    });
    const fake = scripted([
      () =>
        sse(
          [
            ask("toolu_1", "Run a regression of damages on firm size"),
            ask("toolu_2", "Run a regression of damages on firm size"),
          ],
          "tool_use",
        ),
      () => sse([{ type: "text", text: "Crosswalk cannot run regressions yet." }], "end_turn"),
    ]);
    server = await startTestServer({ anthropicFetch: fake.fetch });
    const { browser, projectId, command } = await project();
    const seen = await events(await chat(browser, projectId, {}));
    const done = seen.at(-1)?.data as ChatDone;
    expect(done.requested).toEqual(["Run a regression of damages on firm size"]);
    expect(done.changed).toBe(false);

    await command.until(() => command.changes.some((change) => change.kind === "chat"));
    const saved = command.changes.find((change) => change.kind === "chat");
    expect(saved).toMatchObject({
      entries: [
        { role: "user" },
        {
          role: "assistant",
          text: "Crosswalk cannot run regressions yet.",
          requested: ["Run a regression of damages on firm size"],
        },
      ],
      templateRequests: [{ request: "Run a regression of damages on firm size" }],
    });
  });

  it("checks the AI's formulas by the canvas's rules, against the card's own columns", async () => {
    const fake = scripted([
      (call) =>
        sse(
          [
            stepOn(call, "cases.csv", "toolu_1", {
              tool: "formula",
              name: "firm",
              expression: "upper([firms.csv].[firm_name])",
            }),
            stepOn(call, "cases.csv", "toolu_2", {
              tool: "formula",
              name: "id",
              expression: "upper([case_id])",
            }),
            stepOn(call, "cases.csv", "toolu_3", {
              tool: "formula",
              name: "id_length",
              expression: "len([id])",
            }),
          ],
          "tool_use",
        ),
      () => sse([{ type: "text", text: "Done." }], "end_turn"),
    ]);
    server = await startTestServer({ anthropicFetch: fake.fetch });
    const { browser, projectId, cases } = await project();
    const seen = await events(await chat(browser, projectId, {}));
    const done = seen.at(-1)?.data as ChatDone;
    expect(formulaNames(done.plan, cases)).toEqual(["id", "id_length"]);
    const results = JSON.stringify(
      (fake.calls.at(-1)?.body?.messages as { content: unknown }[] | undefined)?.at(-1)?.content,
    );
    expect(results).toContain(
      "Not done: The formula has problems: [firms.csv].[firm_name] names another card. Bring its column over onto this card first, then write [firm_name].",
    );
  });

  it("refuses year, month, or day on text dates in another order, and says how to read them", async () => {
    const fake = scripted([
      (call) =>
        sse(
          [
            stepOn(call, "dockets.csv", "toolu_1", {
              tool: "keep",
              rule: { kind: "where", expression: "year([filed_on]) >= 2015" },
            }),
            stepOn(call, "dockets.csv", "toolu_2", {
              tool: "formula",
              name: "month",
              expression: "month([heard_on])",
            }),
            stepOn(call, "dockets.csv", "toolu_3", {
              tool: "formula",
              name: "filed_year",
              expression: 'year(date([filed_on], "MM-DD-YYYY"))',
            }),
            stepOn(call, "dockets.csv", "toolu_4", {
              tool: "formula",
              name: "closed_day",
              expression: "day([closed_on])",
            }),
          ],
          "tool_use",
        ),
      () => sse([{ type: "text", text: "Done." }], "end_turn"),
    ]);
    server = await startTestServer({ anthropicFetch: fake.fetch });
    const dated = card("dockets.csv", ["filed_on", "heard_on", "closed_on"]);
    const shapes = [
      "dates like MM-DD-YYYY",
      "dates like MM/DD/YYYY or DD/MM/YYYY",
      "dates like YYYY-MM-DD",
    ];
    dated.columns = dated.columns.map((column, at) => ({
      ...column,
      type: "date",
      shape: shapes[at] ?? "",
    }));
    const { browser, projectId, command } = await project({ more: [dated] });
    const dockets = command.canvas?.datasets.find((item) => item.name === "dockets.csv")?.id ?? "";

    const seen = await events(await chat(browser, projectId, {}));
    const done = seen.at(-1)?.data as ChatDone;
    const steps = done.plan.cards.find((item) => item.id === dockets)?.steps ?? [];
    expect(steps.map((step) => step.tool)).toEqual(["formula", "formula"]);
    expect(formulaNames(done.plan, dockets)).toEqual(["filed_year", "closed_day"]);
    const results = JSON.stringify(
      (fake.calls.at(-1)?.body?.messages as { content: unknown }[] | undefined)?.at(-1)?.content,
    );
    expect(results).toContain(
      'Not done: The formula has problems: year([filed_on]) is blank on every row: [filed_on] holds dates like MM-DD-YYYY, and year reads text as YYYY-MM-DD. Read it with its pattern first: year(date([filed_on], \\"MM-DD-YYYY\\")).',
    );
    expect(results).toContain(
      "so ask the researcher which of MM/DD/YYYY and DD/MM/YYYY it is, then write month(date([heard_on], pattern)).",
    );
  });

  it("says plainly what went wrong at Anthropic", async () => {
    const cases: [Response, string][] = [
      [
        apiError(401, "authentication_error"),
        "Anthropic did not accept your key. Replace it on the AI keys page, then send your message again.",
      ],
      [
        apiError(429, "rate_limit_error"),
        "Your Anthropic key has reached its rate limit. Wait a minute, then send your message again.",
      ],
      [
        apiError(529, "overloaded_error"),
        "Anthropic is overloaded right now. Wait a moment, then send your message again.",
      ],
      [
        apiError(500, "api_error"),
        "The reply stopped because of a problem reaching Anthropic. Send your message again.",
      ],
    ];
    const queue = cases.map(
      ([response]) =>
        () =>
          response,
    );
    server = await startTestServer({ anthropicFetch: scripted(queue).fetch });
    const { browser, projectId } = await project();
    for (const [, message] of cases) {
      const seen = await events(await chat(browser, projectId, {}));
      expect(seen).toEqual([{ event: "error", data: { message } }]);
    }
  });

  it("calls Anthropic in the key's workspace, and explains a key that needs one", async () => {
    const fake = scripted([
      () => sse([{ type: "text", text: "Done." }], "end_turn"),
      () => NO_WORKSPACE(),
    ]);
    server = await startTestServer({ anthropicFetch: fake.fetch });
    const { browser, projectId } = await project({ workspaceId: WORKSPACE });
    const seen = await events(await chat(browser, projectId, {}));
    expect(seen.at(-1)?.event).toBe("done");
    expect(fake.calls.map((call) => call.workspace)).toEqual([WORKSPACE, WORKSPACE]);

    // Should the workspace stop being asked for, the chat says what to do in the same words.
    expect(await events(await chat(browser, projectId, {}))).toEqual([
      {
        event: "error",
        data: {
          message: `${WORKSPACE_EXPLAINED.replace("along with the key", "with the key on the AI keys page")} Then send your message again.`,
        },
      },
    ]);
  });

  it("sends the same system prompt with every message, so it can be cached", async () => {
    const fake = scripted([
      () => sse([{ type: "text", text: "Which one?" }], "end_turn"),
      () => sse([{ type: "text", text: "Done." }], "end_turn"),
    ]);
    server = await startTestServer({ anthropicFetch: fake.fetch });
    const { browser, projectId } = await project({ more: [card("parents.csv", ["company"])] });
    await events(await chat(browser, projectId, {}));
    await events(
      await chat(browser, projectId, { message: "Add each case's company name from parents.csv." }),
    );
    const systems = fake.calls
      .filter((call) => new URL(call.url).pathname === "/v1/messages")
      .map((call) => JSON.stringify(call.body?.system));
    expect(systems).toHaveLength(2);
    expect(systems[0]).toBe(systems[1]);
    for (const named of ["firms.csv", "firm_name", "parents.csv"]) {
      expect(systems[0]).not.toContain(named);
    }
  });

  it("tells the chat never to choose fuzzy matching unless asked, and lets its tools say a depth", async () => {
    const fake = scripted([() => sse([{ type: "text", text: "Done." }], "end_turn")]);
    server = await startTestServer({ anthropicFetch: fake.fetch });
    const { browser, projectId } = await project();
    await events(await chat(browser, projectId, {}));
    const call = fake.calls.find((found) => new URL(found.url).pathname === "/v1/messages");
    const system = JSON.stringify(call?.body?.system);
    expect(system).toContain("Never choose fuzzy matching unless the researcher asks for it");
    // The tools take the name match settings of the shared schema, depth and its choices too.
    const tools = JSON.stringify(call?.body?.tools);
    for (const word of ['"depth"', '"fuzzy"', '"matchAt"', '"raw"', '"cleaned"']) {
      expect(tools).toContain(word);
    }
  });

  it("shows the chat the latest match evidence, counts only, and keeps the system prompt the same", async () => {
    const fake = scripted([
      () => sse([{ type: "text", text: "Hello." }], "end_turn"),
      () => sse([{ type: "text", text: "Trim and fold case." }], "end_turn"),
    ]);
    server = await startTestServer({ anthropicFetch: fake.fetch });
    const { browser, projectId, command, cases, firms } = await project();
    await events(await chat(browser, projectId, {}));

    const exact = {
      kind: "exact",
      normalize: null,
      confirmWith: null,
      nameMatch: null,
      window: null,
    };
    const rule = { ...exact, kind: "normalized_id", normalize: null };
    const measuring = browser.json(`/api/sessions/${projectId}/measure`, "POST", {
      near: cases,
      far: firms,
      options: [{ kind: "columns", left: "gvkey", right: "gvkey", rule }],
      cleanings: true,
      plan: emptyPlan(),
    });
    const asked = await command.nextCommand(0);
    if (asked.type !== "measure") {
      throw new Error(`Expected a measure, got ${asked.type}.`);
    }
    const counted = (cleaning: string, matchedRows: number, multipleKeys: number) => ({
      nearRows: 100,
      farRows: 10,
      pairs: matchedRows,
      matchedRows,
      multipleRows: 0,
      unmatchedRows: 100 - matchedRows,
      rowsWithAll: 100,
      nearKeys: 40,
      farKeys: 10,
      matchedKeys: 4,
      multipleKeys,
      cleaning: {
        cleaning,
        normalize: { trim: true, stripPunctuation: false, case: "upper", padZerosTo: null },
        names: null,
      },
      error: null,
    });
    const counts = [counted("as_is", 10, 0), counted("trim_case", 60, 0), counted("all", 90, 5)];
    expect((await command.answerMeasure(asked.measureId, { ok: true, counts })).status).toBe(200);
    expect((await measuring).status).toBe(200);

    await events(await chat(browser, projectId, { message: "How well do the gvkeys pair?" }));
    const calls = fake.calls.filter((call) => new URL(call.url).pathname === "/v1/messages");
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls[0]?.body?.system)).toBe(JSON.stringify(calls[1]?.body?.system));
    expect(JSON.stringify(calls[0]?.body?.system)).toContain("match_evidence");
    expect("match_evidence" in canvasOf(calls[0])).toBe(false);
    const evidence = (canvasOf(calls[1]) as unknown as { match_evidence: unknown[] })
      .match_evidence;
    expect(evidence).toEqual([
      {
        near_card: cases,
        near_column: "gvkey",
        far_card: firms,
        far_column: "gvkey",
        kind: "normalized_id",
        used_by: [],
        cleanings: [
          expect.objectContaining({
            cleaning: "as_is",
            matched_rows: 10,
            keys_meeting_several_far_keys: 0,
          }),
          expect.objectContaining({ cleaning: "trim_case", matched_rows: 60, near_rows: 100 }),
          expect.objectContaining({
            cleaning: "all",
            matched_rows: 90,
            keys_meeting_several_far_keys: 5,
          }),
        ],
        suggested: "trim_case",
        merges_names: ["all"],
      },
    ]);
  });

  it("answers 409 with a way to the AI keys page when no Anthropic key is added", async () => {
    server = await startTestServer();
    const { browser, projectId } = await project({ key: false });
    const response = await chat(browser, projectId, {});
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "The chat uses your own Anthropic key. Add one on the AI keys page to start.",
      code: "no_key",
    });
    expect(server.anthropicKeys).toEqual([]);
  });

  it("is not started while the command is away, since it saves the turn", async () => {
    server = await startTestServer({ anthropicFetch: scripted([]).fetch });
    const { browser, projectId, command } = await project();
    await command.disconnect();
    await expect.poll(async () => (await chat(browser, projectId, {})).status).toBe(409);
    const response = await chat(browser, projectId, {});
    expect(((await response.json()) as { code: string }).code).toBe("disconnected");
  });

  it("works only on the saved plan", async () => {
    server = await startTestServer({ anthropicFetch: scripted([]).fetch });
    const { browser, projectId } = await project();
    const saved = await browser.json(`/api/sessions/${projectId}/plan`, "PUT", {
      plan: emptyPlan(),
      revision: 0,
    });
    expect(saved.status).toBe(200);
    const response = await chat(browser, projectId, { revision: 0 });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("plan_moved");
  });

  it("works on the plan the command saved, not the one the browser sends", async () => {
    const fake = scripted([() => sse([{ type: "text", text: "Nothing to change." }], "end_turn")]);
    server = await startTestServer({ anthropicFetch: fake.fetch });
    const { browser, projectId } = await project();
    const forged: Plan = {
      ...emptyPlan(),
      outputs: [
        {
          id: "forged",
          status: "confirmed",
          createdBy: "user",
          fileName: "forged",
          format: "csv",
          cardId: null,
          columns: [],
          order: [],
        },
      ],
    };
    const seen = await events(await chat(browser, projectId, { plan: forged }));
    const done = seen.at(-1)?.data as ChatDone;
    expect(done.plan.outputs).toEqual([]);
    const messageCall = fake.calls.find((call) => call.url.includes("/v1/messages"));
    expect(JSON.stringify(messageCall?.body)).not.toContain("forged");
  });

  it("stops the model call when the browser goes away", async () => {
    let aborted: () => void = () => {};
    const stopped = new Promise<void>((resolve) => {
      aborted = resolve;
    });
    const fake = scripted([
      (call) => {
        call.signal?.addEventListener("abort", () => aborted());
        const encoder = new TextEncoder();
        const start = {
          type: "message_start",
          message: {
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: "claude-opus-5-5",
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 0 },
          },
        };
        const delta = {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Let me look" },
        };
        // The reply starts and then never finishes, like a long answer still being written.
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `event: message_start\ndata: ${JSON.stringify(start)}\n\n` +
                  `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })}\n\n` +
                  `event: content_block_delta\ndata: ${JSON.stringify(delta)}\n\n`,
              ),
            );
            call.signal?.addEventListener("abort", () => controller.error(new Error("aborted")));
          },
        });
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      },
    ]);
    server = await startTestServer({ anthropicFetch: fake.fetch });
    const { browser, projectId, command } = await project();
    const response = await chat(browser, projectId, {});
    const reader = new EventReader(response);
    expect(await reader.until("text")).toEqual({
      event: "text",
      data: JSON.stringify({ delta: "Let me look" }),
    });
    await reader.cancel();
    await stopped;
    expect(fake.calls.at(-1)?.signal?.aborted).toBe(true);
    // What the reply wrote before it stopped is kept, marked as stopped.
    await command.until(() => command.changes.some((change) => change.kind === "chat"));
    expect(command.changes.find((change) => change.kind === "chat")).toEqual({
      kind: "chat",
      entries: [
        { role: "user", text: "Start from the cases and add their ids." },
        { role: "assistant", text: "Let me look", stopped: true, proposed: 0 },
      ],
    });
  });

  it("validates the message and the revision", async () => {
    server = await startTestServer();
    const { browser, projectId } = await project({ key: false });
    const long = "x".repeat(8001);
    const bad: Record<string, unknown>[] = [
      { message: "   " },
      { message: long },
      { revision: -1 },
    ];
    for (const body of bad) {
      expect((await chat(browser, projectId, body)).status).toBe(400);
    }
  });

  it("is for the session's owner, in a browser, on a trusted page", async () => {
    server = await startTestServer();
    const { browser, projectId, send } = await project({ key: false });
    const other = await signedIn("grace@example.com");
    expect((await chat(other, projectId, {})).status).toBe(404);
    const fromCommand = await send(`/api/sessions/${projectId}/chat`, "POST", {
      message: "hi",
      plan: emptyPlan(),
      revision: 0,
    });
    expect(fromCommand.status).toBe(403);
    const untrusted = await server.request(`/api/sessions/${projectId}/chat`, {
      method: "POST",
      headers: {
        origin: "https://elsewhere.example",
        cookie: browser.cookieHeader(),
        "content-type": "application/json",
      },
      body: JSON.stringify({ message: "hi", plan: emptyPlan(), revision: 0 }),
    });
    expect(untrusted.status).toBe(403);
  });
});

describe("writing a matcher's instructions from a link's note", () => {
  const NOTE = "Same active ingredient, whatever the brand or the maker.";
  const DECIDER = { provider: "openrouter", model: "perplexity/pplx-decider-v1.3:free" };
  const HAIKU = { provider: "anthropic", model: "claude-haiku-5-5" };

  /** A canvas with one name match link carrying the note, an AI step, and one cell no model may see. */
  async function project(options: { key?: boolean; note?: string } = {}) {
    const browser = await signedIn();
    const send = cliFetch(server, await linkCli(server, browser));
    const cards = [card("drugs.csv", ["brand", "ndc"]), card("products.csv", ["product", "ndc"])];
    const plan: Plan = {
      ...emptyPlan(),
      links: [
        {
          id: "link-1",
          status: "confirmed",
          createdBy: "user",
          number: 1,
          color: 0,
          left: { cardId: "id-drugs.csv", columnId: "brand" },
          right: { cardId: "id-products.csv", columnId: "product" },
          rule: {
            kind: "name_match",
            normalize: null,
            confirmWith: null,
            window: null,
            nameMatch: {
              expectExact: false,
              clean: { case: true, punctuation: true, legalSuffixes: true, spaces: true },
              identifiers: [{ left: "ndc", right: "ndc" }],
              identifierMode: "name_no_conflict",
              keepDecisions: "run_folder",
              reviewed: null,
              depth: {
                fuzzy: { ...DEFAULT_FUZZY, candidates: 5, matchAt: null },
                ai: { promptVersion: "1" },
              },
            },
          },
          note: options.note ?? NOTE,
        },
      ],
    };
    const canvas = savedCanvas({
      datasets: cards.map((item, index) => ({ ...placed(item.key, []), ...item, x: index * 400 })),
      plan,
    });
    const { command, opened } = await FakeCommand.start(send, { canvas, datasets: cards });
    if (options.key !== false) {
      expect((await browser.json("/api/ai-keys/anthropic", "PUT", { key: KEY })).status).toBe(200);
    }
    return { browser, sessionId: opened.sessionId, command };
  }

  const written = (fields: object) => (call: Call) =>
    call.url.includes("/v1/models")
      ? MODELS()
      : new Response(
          JSON.stringify({
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: "claude-opus-5-5",
            content: [{ type: "text", text: JSON.stringify(fields) }],
            stop_reason: "end_turn",
            stop_sequence: null,
            usage: { input_tokens: 1800, output_tokens: 900 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );

  const FIELDS = {
    sameWhen: "Two names are the same entity when they name the same active ingredient.",
    notSame: ["A combination product", "A different ingredient with a similar name"],
    identifiers: "",
    unsure: "Choose none when the names do not show the ingredient.",
  };

  it("writes for the matcher's audience, from the note and the columns, never a cell", async () => {
    const fake = fakeAnthropic(written(FIELDS));
    server = await startTestServer({ anthropicFetch: fake.fetch });
    const { browser, sessionId } = await project();

    const system1 = await browser.json(`/api/sessions/${sessionId}/match-instructions`, "POST", {
      linkId: "link-1",
      ...DECIDER,
      revision: 0,
    });
    expect(system1.status).toBe(200);
    const answer = (await system1.json()) as MatchInstructionsAnswer;
    expect(answer.written).toMatchObject({
      writerVersion: "1",
      model: "claude-opus-5-5",
      audience: "system1",
      note: NOTE,
      sameWhen: FIELDS.sameWhen,
      notSame: FIELDS.notSame,
    });

    const smarter = await browser.json(`/api/sessions/${sessionId}/match-instructions`, "POST", {
      linkId: "link-1",
      ...HAIKU,
      revision: 0,
    });
    expect(((await smarter.json()) as MatchInstructionsAnswer).written.audience).toBe("smarter");

    const [first, second] = fake.calls.filter((call) => call.url.includes("/v1/messages"));
    const asked = (call: Call | undefined) => JSON.stringify(call?.body);
    expect(first?.body).toMatchObject({
      model: "claude-opus-5-5",
      max_tokens: 8000,
      output_config: { effort: "high" },
    });
    expect(asked(first)).toContain("System 1 model");
    expect(asked(first)).not.toContain("smarter model that reasons");
    expect(asked(second)).toContain("smarter model that reasons");
    expect(asked(second)).not.toContain("System 1 model");
    // The note and the matched columns' names and profiles go, and nothing else of the files.
    expect(asked(first)).toContain(NOTE);
    expect(asked(first)).toContain('\\"brand\\" on the card \\"drugs.csv\\"');
    expect(asked(first)).toContain("text, 3 to 8 characters");
    expect(asked(first)).toContain('near identifier: \\"ndc\\"');
  });

  it("keeps nothing: the instructions come back to the browser, which saves them in the plan", async () => {
    const fake = fakeAnthropic(written(FIELDS));
    server = await startTestServer({ anthropicFetch: fake.fetch });
    const { browser, sessionId, command } = await project();
    const response = await browser.json(`/api/sessions/${sessionId}/match-instructions`, "POST", {
      linkId: "link-1",
      ...DECIDER,
      revision: 0,
    });
    expect(response.status).toBe(200);
    expect(command.changes).toEqual([]);
    const tables = await server.db.execute<{ tablename: string }>(
      sql`select tablename from pg_tables where schemaname = 'public'`,
    );
    for (const { tablename } of tables.rows) {
      const rows = await server.db.execute(sql.raw(`select * from "${tablename}"`));
      expect(JSON.stringify(rows.rows)).not.toContain("active ingredient");
    }
  });

  it("says so, and sends nothing, with no Anthropic key, no note, or a moved plan", async () => {
    const fake = fakeAnthropic(written(FIELDS));
    server = await startTestServer({ anthropicFetch: fake.fetch });
    const keyless = await project({ key: false });
    const body = { linkId: "link-1", ...DECIDER, revision: 0 };
    const noKey = await keyless.browser.json(
      `/api/sessions/${keyless.sessionId}/match-instructions`,
      "POST",
      body,
    );
    expect(noKey.status).toBe(409);
    expect(await noKey.json()).toMatchObject({ code: "no_key" });
    await server.close();

    server = await startTestServer({ anthropicFetch: fake.fetch });
    const blank = await project({ note: "  " });
    const noNote = await blank.browser.json(
      `/api/sessions/${blank.sessionId}/match-instructions`,
      "POST",
      body,
    );
    expect(noNote.status).toBe(409);
    const moved = await blank.browser.json(
      `/api/sessions/${blank.sessionId}/match-instructions`,
      "POST",
      { ...body, revision: 5 },
    );
    expect(moved.status).toBe(409);
    expect(await moved.json()).toMatchObject({ code: "plan_moved" });
    expect(fake.calls.filter((call) => call.url.includes("/v1/messages"))).toEqual([]);
  });

  it("answers with a sentence and saves nothing when Claude declines or fails", async () => {
    const declined = fakeAnthropic((call) =>
      call.url.includes("/v1/models")
        ? MODELS()
        : new Response(
            JSON.stringify({
              id: "msg_1",
              type: "message",
              role: "assistant",
              model: "claude-opus-5-5",
              content: [],
              stop_reason: "refusal",
              stop_sequence: null,
              usage: { input_tokens: 10, output_tokens: 0 },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
    );
    server = await startTestServer({ anthropicFetch: declined.fetch });
    const { browser, sessionId } = await project();
    const response = await browser.json(`/api/sessions/${sessionId}/match-instructions`, "POST", {
      linkId: "link-1",
      ...DECIDER,
      revision: 0,
    });
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: string }).error).toContain("declined");
  });
});
