import { randomBytes } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { emptyPlan, type Plan } from "@crosswalk/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { anthropicClient, needsWorkspace } from "../src/ai/anthropic";
import { CHAT_MODEL, runChat } from "../src/ai/chat";
import { KeySealer, KeyStore } from "../src/ai/keys";
import { type ChatDataset, EditRefused, PlanEditor } from "../src/ai/plan-editor";
import { openDatabase } from "../src/db/client";
import { user } from "../src/db/schema";
import { sse } from "./anthropic";

const SECRET = randomBytes(32).toString("base64url");

const DATASETS: ChatDataset[] = [
  {
    id: "cases",
    name: "cases.csv",
    path: "cases.csv",
    rowCount: 100,
    confidential: false,
    columns: [
      { name: "case_id", type: "text", shape: "text", nullRate: 0, uniqueRate: 1 },
      {
        name: "gvkey",
        type: "text",
        shape: "6 digits, some with leading zeros",
        nullRate: 0,
        uniqueRate: 0.4,
      },
    ],
  },
  {
    id: "firms",
    name: "firms.xlsx",
    path: "firms.xlsx",
    rowCount: 10,
    confidential: false,
    columns: [
      {
        name: "gvkey",
        type: "integer",
        shape: "whole numbers, 3 to 6 digits",
        nullRate: 0,
        uniqueRate: 1,
      },
      { name: "name", type: "text", shape: "text", nullRate: 0, uniqueRate: 1 },
    ],
  },
];

const noFormulaProblems = () => [];

function editor(change?: (plan: Plan) => void): PlanEditor {
  const plan = emptyPlan();
  change?.(plan);
  return new PlanEditor(plan, DATASETS, noFormulaProblems);
}

describe("KeySealer", () => {
  it("opens what it sealed, for the same user and provider only", () => {
    const sealer = new KeySealer(SECRET);
    const sealed = sealer.seal("sk-ant-secret-1234", "u1", "anthropic");
    expect(sealed).not.toContain("secret");
    expect(sealer.open(sealed, "u1", "anthropic")).toBe("sk-ant-secret-1234");
    expect(() => sealer.open(sealed, "u2", "anthropic")).toThrow();
    expect(() => sealer.open(sealed, "u1", "openai")).toThrow();
  });

  it("cannot open with another secret", () => {
    const sealed = new KeySealer(SECRET).seal("sk-ant-secret", "u1", "anthropic");
    expect(() =>
      new KeySealer(randomBytes(32).toString("base64url")).open(sealed, "u1", "anthropic"),
    ).toThrow();
  });

  it("refuses a seal whose tag was cut short", () => {
    const sealer = new KeySealer(SECRET);
    const [iv, tag, body] = sealer.seal("sk-ant-secret", "u1", "anthropic").split(".");
    const short = Buffer.from(tag ?? "", "base64url")
      .subarray(0, 4)
      .toString("base64url");
    expect(() => sealer.open(`${iv}.${short}.${body}`, "u1", "anthropic")).toThrow(
      "A stored AI key is damaged.",
    );
  });

  it("refuses a secret of the wrong size", () => {
    expect(() => new KeySealer("short")).toThrow(/32 bytes/);
  });
});

describe("needsWorkspace", () => {
  const ASKED =
    "This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header with the ID of the workspace to use. Add the header, or use an API key that is scoped to a workspace.";
  const refusal = (status: number, type: string, message: string) =>
    Anthropic.APIError.generate(
      status,
      { type: "error", error: { type, message } },
      undefined,
      new Headers(),
    );

  it("knows Anthropic's refusal of a request without a workspace, by type, status, and body", () => {
    expect(needsWorkspace(refusal(400, "invalid_request_error", ASKED))).toBe(true);
    expect(needsWorkspace(refusal(401, "authentication_error", ASKED))).toBe(true);
    expect(needsWorkspace(refusal(403, "permission_error", ASKED))).toBe(true);
  });

  it("takes nothing else for it", () => {
    expect(needsWorkspace(refusal(401, "authentication_error", "invalid x-api-key"))).toBe(false);
    expect(needsWorkspace(refusal(400, "invalid_request_error", "max_tokens is too large"))).toBe(
      false,
    );
    expect(needsWorkspace(refusal(500, "api_error", ASKED))).toBe(false);
    expect(needsWorkspace(refusal(429, "rate_limit_error", ASKED))).toBe(false);
    expect(needsWorkspace(Anthropic.APIError.generate(400, undefined, ASKED, new Headers()))).toBe(
      false,
    );
    expect(needsWorkspace(new Error(ASKED))).toBe(false);
  });
});

describe("anthropicClient", () => {
  it("names the workspace on every request when there is one, and only then", async () => {
    const seen: (string | null)[] = [];
    const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get("anthropic-workspace-id"));
      return new Response(JSON.stringify({ data: [], has_more: false }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    for (const workspaceId of ["wrkspc_01AbC", null]) {
      await anthropicClient({ apiKey: "sk-ant-made-up", workspaceId }, { fetch }).models.list();
    }
    expect(seen).toEqual(["wrkspc_01AbC", null]);
  });
});

describe("KeyStore", () => {
  let database: Awaited<ReturnType<typeof openDatabase>>;
  let store: KeyStore;

  beforeEach(async () => {
    database = await openDatabase();
    store = new KeyStore(database.db, new KeySealer(SECRET));
    for (const id of ["u1", "u2"]) {
      await database.db.insert(user).values({ id, name: id, email: `${id}@example.com` });
    }
  });

  afterEach(async () => {
    await database.close();
  });

  it("stores, replaces, lists, and removes a key per user and provider", async () => {
    await store.put("u1", "anthropic", { apiKey: "sk-ant-first-AAAA", workspaceId: "wrkspc_01a" });
    await store.put("u1", "anthropic", { apiKey: "sk-ant-second-BBBB", workspaceId: null });
    await store.put("u2", "anthropic", { apiKey: "sk-ant-other-CCCC", workspaceId: "wrkspc_02b" });
    expect(await store.get("u1", "anthropic")).toEqual({
      apiKey: "sk-ant-second-BBBB",
      workspaceId: null,
    });
    expect(
      (await store.list("u1")).map((item) => [item.provider, item.last4, item.workspaceId]),
    ).toEqual([["anthropic", "BBBB", null]]);
    expect(await store.get("u1", "openai")).toBeNull();
    expect(await store.remove("u1", "anthropic")).toBe(true);
    expect(await store.get("u1", "anthropic")).toBeNull();
    expect(await store.get("u2", "anthropic")).toEqual({
      apiKey: "sk-ant-other-CCCC",
      workspaceId: "wrkspc_02b",
    });
    expect(await store.remove("u1", "anthropic")).toBe(false);
  });
});

describe("PlanEditor", () => {
  it("adds proposed parts made by the AI, numbered after existing matches", () => {
    const edit = editor();
    edit.setMainDataset("cases");
    edit.addMatch({
      left: { datasetId: "cases", column: "gvkey" },
      right: { datasetId: "firms", column: "gvkey" },
      kind: "normalized_id",
      normalize: { trim: true, stripPunctuation: false, case: "keep", padZerosTo: 6 },
      confirmWith: null,
      note: "",
      unmatched: "keep",
      multiple: "first",
    });
    edit.addOutputColumn({
      name: "firm",
      from: { datasetId: "firms", column: "name" },
      formula: null,
    });
    const [match] = edit.plan.matches;
    expect(match).toMatchObject({ number: 1, status: "proposed", createdBy: "ai" });
    expect(edit.plan.output.columns[0]).toMatchObject({
      status: "proposed",
      source: { kind: "column", viaMatch: match?.id },
    });
    expect(edit.changed).toBe(true);
  });

  it("refuses confirming columns that are not on the two datasets the match joins", () => {
    const edit = editor();
    const attempt = (confirmWith: Plan["matches"][number]["confirmWith"]) =>
      edit.addMatch({
        left: { datasetId: "cases", column: "gvkey" },
        right: { datasetId: "firms", column: "gvkey" },
        kind: "normalized_id",
        normalize: { trim: true, stripPunctuation: false, case: "keep", padZerosTo: 6 },
        confirmWith,
        note: "",
        unmatched: "keep",
        multiple: "all",
      });
    const refused =
      "The confirming columns must be on the two datasets the match joins: confirmWith.left on the left key's dataset and confirmWith.right on the right key's.";
    expect(() =>
      attempt({
        left: { datasetId: "firms", column: "name" },
        right: { datasetId: "cases", column: "case_id" },
      }),
    ).toThrow(refused);
    expect(() =>
      attempt({
        left: { datasetId: "cases", column: "case_id" },
        right: { datasetId: "cases", column: "gvkey" },
      }),
    ).toThrow(refused);
    expect(edit.changed).toBe(false);
    attempt({
      left: { datasetId: "cases", column: "case_id" },
      right: { datasetId: "firms", column: "name" },
    });
    expect(edit.plan.matches).toHaveLength(1);
  });

  it("refuses names that are not on the canvas exactly", () => {
    const edit = editor();
    expect(() =>
      edit.addOutputColumn({
        name: "x",
        from: { datasetId: "firms", column: "Name" },
        formula: null,
      }),
    ).toThrow(EditRefused);
    expect(() => edit.setMainDataset("nowhere")).toThrow(EditRefused);
    expect(edit.changed).toBe(false);
  });

  it("never changes what the user confirmed", () => {
    const edit = editor((plan) => {
      plan.output.mainDatasetId = "firms";
      plan.output.rowUnit = "one firm";
      plan.output.columns.push({
        id: "c1",
        status: "confirmed",
        createdBy: "user",
        name: "name",
        source: { kind: "column", from: { datasetId: "firms", column: "name" }, viaMatch: null },
      });
    });
    expect(() => edit.setMainDataset("cases")).toThrow(/Ask them/);
    expect(() => edit.setRowUnit("one case")).toThrow(EditRefused);
    expect(() => edit.withdraw("c1")).toThrow(/Only the user/);
    expect(() => edit.addOutputColumn({ name: "NAME", from: null, formula: "1" })).toThrow(
      /already has/,
    );
  });

  it("only proposes a main dataset and a row unit, and only while none is chosen", () => {
    const edit = editor();
    expect(edit.setMainDataset("cases")).toBe(
      "Proposed starting the output from every row of cases.csv. Nothing starts from it until the researcher accepts.",
    );
    expect(edit.setRowUnit("  one case  ")).toBe(
      'Proposed "one case" as what one row of the output is. It is not set until the researcher accepts.',
    );
    expect(edit.plan.output).toMatchObject({
      mainDatasetId: null,
      rowUnit: "",
      proposedMainDataset: { status: "proposed", createdBy: "ai", datasetId: "cases" },
      proposedRowUnit: { status: "proposed", createdBy: "ai", rowUnit: "one case" },
    });
    // A later proposal replaces the earlier one.
    edit.setMainDataset("firms");
    expect(edit.plan.output.proposedMainDataset).toMatchObject({ datasetId: "firms" });
    expect(() => edit.setRowUnit("   ")).toThrow(EditRefused);

    // A column the chat brings across a proposed match is routed from the proposed main dataset.
    edit.setMainDataset("cases");
    edit.addMatch({
      left: { datasetId: "cases", column: "gvkey" },
      right: { datasetId: "firms", column: "gvkey" },
      kind: "exact",
      normalize: null,
      confirmWith: null,
      note: "",
      unmatched: "keep",
      multiple: "all",
    });
    edit.addOutputColumn({
      name: "firm",
      from: { datasetId: "firms", column: "name" },
      formula: null,
    });
    expect(edit.plan.output.columns[0]?.source).toMatchObject({
      viaMatch: edit.plan.matches[0]?.id,
    });
  });

  it("only proposes a file name and format, and never writes over the ones chosen", () => {
    const edit = editor((plan) => {
      plan.output.fileName = "my_panel";
      plan.output.format = "dta";
    });
    expect(edit.setFile("cases_panel", "xlsx")).toBe(
      "Proposed writing the output as cases_panel.xlsx. It stays my_panel.dta until the researcher accepts.",
    );
    expect(edit.plan.output).toMatchObject({
      fileName: "my_panel",
      format: "dta",
      proposedFile: {
        status: "proposed",
        createdBy: "ai",
        fileName: "cases_panel",
        format: "xlsx",
      },
    });
    edit.setFile("firms", "csv");
    expect(edit.plan.output.proposedFile).toMatchObject({ fileName: "firms", format: "csv" });
    expect(() => edit.setFile("my_panel", "dta")).toThrow(/already written as my_panel.dta/);
    expect(() => edit.setFile("a/b", "csv")).toThrow(EditRefused);
  });

  it("refuses an exact match that cleans keys, and a duplicate match", () => {
    const edit = editor();
    const match = {
      left: { datasetId: "cases", column: "gvkey" },
      right: { datasetId: "firms", column: "gvkey" },
      kind: "exact" as const,
      normalize: null,
      confirmWith: null,
      note: "",
      unmatched: "keep" as const,
      multiple: "all" as const,
    };
    expect(() =>
      edit.addMatch({
        ...match,
        normalize: { trim: true, stripPunctuation: true, case: "keep", padZerosTo: null },
      }),
    ).toThrow(/normalized_id/);
    edit.addMatch(match);
    expect(() => edit.addMatch({ ...match, left: match.right, right: match.left })).toThrow(
      /already links/,
    );
  });

  it("passes formula problems back in plain words", () => {
    const edit = new PlanEditor(emptyPlan(), DATASETS, () => ["Unknown function launch."]);
    expect(() => edit.addOutputColumn({ name: "x", from: null, formula: "launch(1)" })).toThrow(
      "The formula has problems: Unknown function launch.",
    );
  });

  it("checks a row rule's formula as a row rule, and a new column's as an output column", () => {
    const uses: string[] = [];
    const edit = new PlanEditor(emptyPlan(), DATASETS, (_expression, _plan, use) => {
      uses.push(use);
      return [];
    });
    edit.addRowRule({ formula: "1 = 1", column: null, listedIn: null, negate: false });
    edit.addOutputColumn({ name: "one", from: null, formula: "1" });
    expect(uses).toEqual(["row rule", "output column"]);
  });

  it("withdraws its own proposals", () => {
    const edit = editor();
    edit.addRowRule({ formula: '[gvkey] <> ""', column: null, listedIn: null, negate: false });
    const id = edit.plan.output.rows[0]?.id ?? "";
    expect(edit.withdraw(id)).toBe("Withdrawn.");
    expect(edit.plan.output.rows).toEqual([]);
  });

  it("describes datasets by shape, never by value", () => {
    const description = JSON.parse(editor().describe()) as { datasets: { columns: object[] }[] };
    expect(description.datasets[0]?.columns[1]).toEqual({
      name: "gvkey",
      type: "text",
      looks_like: "6 digits, some with leading zeros",
      empty: 0,
      unique: 0.4,
    });
  });
});

describe("runChat", () => {
  it("runs the model's tool calls on a copy of the plan and streams the reply", async () => {
    const requests: Record<string, unknown>[] = [];
    const replies = [
      sse(
        [
          {
            type: "tool_use",
            id: "toolu_1",
            name: "set_main_dataset",
            input: { datasetId: "cases" },
          },
        ],
        "tool_use",
      ),
      sse([{ type: "text", text: "I started the output from cases.csv." }], "end_turn"),
    ];
    const client = new Anthropic({
      apiKey: "sk-ant-test",
      maxRetries: 0,
      fetch: async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        const next = replies.shift();
        if (next === undefined) {
          throw new Error("More requests than the test expected.");
        }
        return next;
      },
    });
    const original = emptyPlan();
    const plans: Plan[] = [];
    let streamed = "";

    const result = await runChat({
      client,
      plan: original,
      datasets: DATASETS,
      history: [
        { role: "user", text: "Hello" },
        { role: "assistant", text: "Hi." },
      ],
      message: "Start from the cases.",
      checkFormula: noFormulaProblems,
      onText: (delta) => {
        streamed += delta;
      },
      onPlan: (plan) => plans.push(structuredClone(plan)),
    });

    expect(result.reply).toBe("I started the output from cases.csv.");
    expect(streamed).toBe(result.reply);
    expect(result.changed).toBe(true);
    expect(result.plan.output.mainDatasetId).toBeNull();
    expect(result.plan.output.proposedMainDataset).toMatchObject({ datasetId: "cases" });
    expect(original.output.proposedMainDataset).toBeUndefined();
    expect(plans).toHaveLength(1);

    const first = requests[0] as { model: string; messages: { role: string; content: unknown }[] };
    expect(first.model).toBe(CHAT_MODEL);
    expect(first.messages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    const second = requests[1] as {
      messages: { role: string; content: { type: string; content?: unknown }[] }[];
    };
    const toolResult = second.messages.at(-1)?.content[0];
    expect(toolResult).toMatchObject({ type: "tool_result" });
    expect(JSON.stringify(toolResult)).toContain("every row of cases.csv");
  });

  /** A stream that sends these events, then breaks off with malformed data, as a dropped stream can. */
  function brokenStream(text: string | null): Response {
    const events: object[] = [
      {
        type: "message_start",
        message: {
          id: "msg_broken",
          type: "message",
          role: "assistant",
          model: CHAT_MODEL,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      },
    ];
    if (text !== null) {
      events.push(
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
      );
    }
    const body = `${events
      .map((data) => `event: ${(data as { type: string }).type}\ndata: ${JSON.stringify(data)}\n\n`)
      .join("")}event: content_block_delta\ndata: {"type": "content_bl\n\n`;
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  }

  async function chatWith(replies: Response[]) {
    let requests = 0;
    const client = new Anthropic({
      apiKey: "sk-ant-test",
      maxRetries: 0,
      fetch: async () => {
        requests += 1;
        const next = replies.shift();
        if (next === undefined) {
          throw new Error("More requests than the test expected.");
        }
        return next;
      },
    });
    let streamed = "";
    const outcome = await runChat({
      client,
      plan: emptyPlan(),
      datasets: DATASETS,
      history: [],
      message: "x",
      checkFormula: noFormulaProblems,
      onText: (delta) => {
        streamed += delta;
      },
      onPlan: () => {},
    }).then(
      (result) => ({ result, error: null }),
      (error: unknown) => ({ result: null, error }),
    );
    return { ...outcome, streamed, requests };
  }

  it("tries the turn again when the stream breaks before any text was streamed", async () => {
    const { result, error, streamed, requests } = await chatWith([
      brokenStream(null),
      sse([{ type: "text", text: "Done." }], "end_turn"),
    ]);
    expect(error).toBeNull();
    expect(requests).toBe(2);
    expect(result?.reply).toBe("Done.");
    expect(streamed).toBe("Done.");
  });

  it("does not try again once text was streamed, so the browser never sees it twice", async () => {
    const { result, error, streamed, requests } = await chatWith([
      brokenStream("I will start "),
      sse([{ type: "text", text: "I will start from cases.csv." }], "end_turn"),
    ]);
    expect(result).toBeNull();
    expect(error).toBeInstanceOf(Error);
    expect(requests).toBe(1);
    expect(streamed).toBe("I will start ");
  });

  it("reports a refusal without running that turn's tools", async () => {
    const client = new Anthropic({
      apiKey: "sk-ant-test",
      maxRetries: 0,
      fetch: async () =>
        sse(
          [
            {
              type: "tool_use",
              id: "toolu_1",
              name: "set_main_dataset",
              input: { datasetId: "cases" },
            },
          ],
          "refusal",
        ),
    });
    const result = await runChat({
      client,
      plan: emptyPlan(),
      datasets: DATASETS,
      history: [],
      message: "x",
      checkFormula: noFormulaProblems,
      onText: () => {},
      onPlan: () => {},
    });
    expect(result.refused).toBe(true);
    expect(result.changed).toBe(false);
  });
});
