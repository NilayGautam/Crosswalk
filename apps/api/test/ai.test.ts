import { createDecipheriv, randomBytes } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import {
  DEFAULT_FUZZY,
  DEFAULT_NAME_MATCH,
  defaultLexical,
  emptyPlan,
  type Plan,
} from "@crosswalk/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { anthropicClient, needsWorkspace } from "../src/ai/anthropic";
import { CHAT_MODEL, runChat } from "../src/ai/chat";
import { KeySealer, KeyStore } from "../src/ai/keys";
import { type ChatDataset, EditRefused, PlanEditor } from "../src/ai/plan-editor";
import { user } from "../src/db/schema";
import { sse } from "./anthropic";
import { type MemoryDatabase, openMemoryDatabase } from "./memory";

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
  it("opens what it sealed, for the same user and provider only", async () => {
    const sealer = new KeySealer(SECRET);
    const sealed = await sealer.seal("sk-ant-secret-1234", "u1", "anthropic");
    expect(sealed).not.toContain("secret");
    expect(await sealer.open(sealed, "u1", "anthropic")).toBe("sk-ant-secret-1234");
    await expect(sealer.open(sealed, "u2", "anthropic")).rejects.toThrow();
    await expect(sealer.open(sealed, "u1", "openai")).rejects.toThrow();
  });

  it("cannot open with another secret", async () => {
    const sealed = await new KeySealer(SECRET).seal("sk-ant-secret", "u1", "anthropic");
    await expect(
      new KeySealer(randomBytes(32).toString("base64url")).open(sealed, "u1", "anthropic"),
    ).rejects.toThrow();
  });

  it("refuses a seal whose tag was cut short", async () => {
    const sealer = new KeySealer(SECRET);
    const [iv, tag, body] = (await sealer.seal("sk-ant-secret", "u1", "anthropic")).split(".");
    const short = Buffer.from(tag ?? "", "base64url")
      .subarray(0, 4)
      .toString("base64url");
    await expect(sealer.open(`${iv}.${short}.${body}`, "u1", "anthropic")).rejects.toThrow(
      "A stored AI key is damaged.",
    );
  });

  it("refuses a secret of the wrong size", () => {
    expect(() => new KeySealer("short")).toThrow(/32 bytes/);
  });

  it("opens a key the Node server sealed on Azure, with the same secret", async () => {
    // Sealed by the server before the move to Workers, with Node's own crypto.
    const secret = Buffer.alloc(32, 7).toString("base64url");
    const sealedOnAzure = "AAECAwQFBgcICQoL.z-QltbZ-cYAMbC1IozAkKQ.a-rEEXN99DoS04n5hnUDlMxdzPtqBw";
    expect(await new KeySealer(secret).open(sealedOnAzure, "user-1", "anthropic")).toBe(
      "sk-ant-sealed-on-azure",
    );
  });

  it("seals a key Node's own crypto opens, so the two are the same seal", async () => {
    const secret = randomBytes(32);
    const sealed = await new KeySealer(secret.toString("base64url")).seal(
      "sk-ant-sealed-on-workers",
      "user-1",
      "openrouter",
    );
    const [iv, tag, body] = sealed.split(".").map((part) => Buffer.from(part, "base64url"));
    const decipher = createDecipheriv("aes-256-gcm", secret, iv as Buffer, { authTagLength: 16 });
    decipher.setAAD(Buffer.from("user-1:openrouter"));
    decipher.setAuthTag(tag as Buffer);
    expect(Buffer.concat([decipher.update(body as Buffer), decipher.final()]).toString()).toBe(
      "sk-ant-sealed-on-workers",
    );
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
  let database: MemoryDatabase;
  let store: KeyStore;

  beforeEach(async () => {
    database = openMemoryDatabase();
    store = new KeyStore(database.db, new KeySealer(SECRET));
    for (const id of ["u1", "u2"]) {
      await database.db.insert(user).values({ id, name: id, email: `${id}@example.com` });
    }
  });

  afterEach(() => {
    database.close();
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

const EXACT = {
  kind: "exact",
  normalize: null,
  confirmWith: null,
  nameMatch: null,
  window: null,
} as const;

/** A plan with one confirmed file of cases.csv, made by the user. */
function withFile(plan: Plan): void {
  plan.outputs.push({
    id: "file1",
    status: "confirmed",
    createdBy: "user",
    fileName: "my_panel",
    format: "dta",
    cardId: "cases",
    columns: [
      { id: "col1", status: "confirmed", createdBy: "user", columnId: "case_id", name: null },
    ],
    order: [],
  });
}

describe("PlanEditor", () => {
  it("adds every part as proposed by the AI, numbered after existing links", () => {
    const edit = editor(withFile);
    edit.addLink({
      left: { cardId: "cases", columnId: "gvkey" },
      right: { cardId: "firms", columnId: "gvkey" },
      rule: {
        ...EXACT,
        kind: "normalized_id",
        normalize: { trim: true, stripPunctuation: false, case: "keep", padZerosTo: 6 },
      },
      note: "",
    });
    const [link] = edit.plan.links;
    expect(link).toMatchObject({ number: 1, status: "proposed", createdBy: "ai" });
    edit.addStep("cases", {
      tool: "bring_over",
      far: "firms",
      columns: ["name"],
      pairing: { kind: "link", linkId: link?.id ?? "" },
      multiple: "first",
      allRows: null,
    });
    const step = edit.plan.cards.find((card) => card.id === "cases")?.steps[0];
    expect(step).toMatchObject({
      tool: "bring_over",
      status: "proposed",
      createdBy: "ai",
      number: 1,
      pairing: { kind: "link" },
    });
    // The brought column goes on the file, under the step's id.
    edit.addOutputColumn({
      outputId: "file1",
      cardId: "cases",
      columnId: `${step?.id}:0`,
      name: "firm",
    });
    expect(edit.plan.outputs[0]?.columns[1]).toMatchObject({ status: "proposed", name: "firm" });
    expect(edit.changed).toBe(true);
  });

  it("asks where every partner's rows go, and makes a new card when told to", () => {
    const edit = editor();
    const bring = {
      tool: "bring_over" as const,
      far: "firms",
      columns: ["name"],
      pairing: { kind: "columns" as const, left: "gvkey", right: "gvkey", rule: EXACT },
      multiple: "all" as const,
      allRows: null,
    };
    expect(() => edit.addStep("cases", bring)).toThrow(/in_place.*new_card/);
    edit.addStep("cases", { ...bring, allRows: "new_card" });
    const made = edit.plan.cards.find((card) => card.origin.kind === "bring_over");
    expect(made).toMatchObject({
      status: "proposed",
      createdBy: "ai",
      origin: { from: { cardId: "cases", afterStep: null }, multiple: "all", number: 1 },
    });
    // The near card itself is unchanged.
    expect(edit.plan.cards.find((card) => card.id === "cases")).toBeUndefined();
    edit.addStep("cases", { ...bring, allRows: "in_place" });
    expect(edit.plan.cards.find((card) => card.id === "cases")?.steps).toHaveLength(1);
  });

  it("makes derived cards that start after their source's last step", () => {
    const edit = editor();
    edit.addStep("cases", { tool: "dedupe", columns: ["case_id"] });
    const dedupe = edit.plan.cards[0]?.steps[0]?.id;
    edit.addDerivedCard("cases by firm", {
      tool: "count",
      from: "cases",
      groupBy: ["gvkey"],
      summaries: [{ kind: "rows", column: null, name: "cases" }],
    });
    edit.addDerivedCard("both", { tool: "stack", from: ["cases", "firms"] });
    const [, count, stack] = edit.plan.cards;
    expect(count).toMatchObject({
      name: "cases by firm",
      status: "proposed",
      origin: { kind: "count", from: { cardId: "cases", afterStep: dedupe } },
    });
    expect(stack?.origin).toMatchObject({
      kind: "stack",
      from: [
        { cardId: "cases", afterStep: dedupe },
        { cardId: "firms", afterStep: null },
      ],
    });
    expect(() => edit.addDerivedCard("one", { tool: "stack", from: ["cases"] })).toThrow(
      /two or more/,
    );
  });

  it("names a new card's columns with their ids, so later calls in the turn can use them", () => {
    const edit = editor();
    const said = edit.addDerivedCard("cases by firm", {
      tool: "count",
      from: "cases",
      groupBy: ["gvkey"],
      summaries: [{ kind: "rows", column: null, name: "cases" }],
    });
    const count = edit.plan.cards.find((card) => card.name === "cases by firm");
    const summary = count?.origin.kind === "count" ? count.origin.summaries[0]?.id : undefined;
    expect(said).toContain('Its columns: "gvkey" (column id gvkey)');
    expect(said).toContain(`"cases" (column id ${summary})`);
  });

  it("refuses cards and columns that are not on the canvas, and changes nothing", () => {
    const edit = editor();
    expect(() => edit.addStep("nowhere", { tool: "dedupe", columns: ["case_id"] })).toThrow(
      /no card with the id nowhere/,
    );
    expect(() => edit.addStep("cases", { tool: "dedupe", columns: ["Case_ID"] })).toThrow(
      /has no column with the id "Case_ID"/,
    );
    expect(() =>
      edit.addDerivedCard("x", {
        tool: "split",
        from: "firms",
        column: "gone",
        alongWith: [],
        separator: null,
      }),
    ).toThrow(EditRefused);
    expect(edit.changed).toBe(false);
    expect(edit.plan).toEqual(emptyPlan());
  });

  it("refuses an edit that would leave the plan with a new problem", () => {
    const edit = editor();
    expect(() =>
      edit.addStep("cases", { tool: "formula", name: "gvkey", expression: "1" }),
    ).toThrow(/That would leave the plan with problems: .*already has/);
    expect(edit.plan.cards).toEqual([]);
  });

  it("proposes Classify and Extract with the prompt version this Crosswalk asks", () => {
    const edit = editor();
    edit.addStep("cases", {
      tool: "classify",
      name: "kind",
      columns: ["case_id", "gvkey"],
      categories: [" civil ", "criminal"],
      allowUnsure: true,
      allowOther: false,
      note: "Bankruptcy is civil.",
      keepDecisions: "run_folder",
    });
    edit.addStep("cases", {
      tool: "extract",
      name: "year filed",
      columns: ["case_id"],
      field: "the year the case was filed",
      valueType: "number",
      note: "",
      keepDecisions: "output",
    });
    expect(edit.plan.cards[0]?.steps).toMatchObject([
      {
        tool: "classify",
        status: "proposed",
        createdBy: "ai",
        categories: ["civil", "criminal"],
        columns: ["case_id", "gvkey"],
        note: "Bankruptcy is civil.",
        promptVersion: "1",
      },
      { tool: "extract", status: "proposed", valueType: "number", promptVersion: "1" },
    ]);
  });

  it("refuses a Classify that would offer a category twice or clash with a column", () => {
    const step = {
      tool: "classify" as const,
      name: "gvkey",
      columns: ["case_id"],
      categories: ["civil"],
      allowUnsure: false,
      allowOther: false,
      note: "",
      keepDecisions: "run_folder" as const,
    };
    expect(() => editor().addStep("cases", step)).toThrow(/already has/);
    expect(() =>
      editor().addStep("cases", { ...step, name: "kind", categories: ["Other"], allowOther: true }),
    ).toThrow(/offers the category "Other" twice/);
  });

  it("never changes or removes what the user confirmed", () => {
    const edit = editor(withFile);
    expect(() => edit.withdraw("col1")).toThrow(/Only the researcher/);
    expect(() =>
      edit.addOutputColumn({ outputId: "file1", cardId: "firms", columnId: "name", name: null }),
    ).toThrow(/Bring the column over onto cases.csv first/);
    expect(() =>
      edit.addOutputColumn({ outputId: "file1", cardId: "cases", columnId: "case_id", name: null }),
    ).toThrow(/already has that column/);
  });

  it("only proposes a file name and format, and never writes over the ones chosen", () => {
    const edit = editor(withFile);
    expect(edit.setOutputFile({ outputId: "file1", fileName: "cases_panel", format: "xlsx" })).toBe(
      "Proposed writing it as cases_panel.xlsx. It stays my_panel.dta until the researcher accepts.",
    );
    expect(edit.plan.outputs[0]).toMatchObject({
      fileName: "my_panel",
      format: "dta",
      proposedFile: {
        status: "proposed",
        createdBy: "ai",
        fileName: "cases_panel",
        format: "xlsx",
      },
    });
    expect(() =>
      edit.setOutputFile({ outputId: "file1", fileName: "my_panel", format: "dta" }),
    ).toThrow(/already written as my_panel.dta/);
    expect(() => edit.setOutputFile({ outputId: "file1", fileName: "a/b", format: "csv" })).toThrow(
      EditRefused,
    );
  });

  it("makes new files, with names of their own, filled from one card", () => {
    const edit = editor(withFile);
    expect(() => edit.addOutputFile({ fileName: "MY_PANEL", format: "csv", cardId: null })).toThrow(
      /already a file called MY_PANEL/,
    );
    edit.addOutputFile({ fileName: "firms_out", format: "csv", cardId: null });
    const file = edit.plan.outputs[1];
    expect(file).toMatchObject({ status: "proposed", cardId: null, columns: [] });
    // The first column sets the file's card.
    edit.addOutputColumn({
      outputId: file?.id ?? "",
      cardId: "firms",
      columnId: "name",
      name: null,
    });
    expect(edit.plan.outputs[1]?.cardId).toBe("firms");
  });

  it("marks a column or a card confidential, and can never take a mark away", () => {
    const edit = editor();
    edit.markConfidential("firms", "name");
    edit.markConfidential("cases", null);
    expect(edit.plan.marks.map((mark) => [mark.cardId, mark.columnId, mark.status])).toEqual([
      ["firms", "name", "proposed"],
      ["cases", null, "proposed"],
    ]);
    expect(() => edit.markConfidential("firms", "name")).toThrow(/already marked/);
    const confirmed = editor((plan) => {
      plan.marks.push({
        id: "m1",
        status: "confirmed",
        createdBy: "user",
        cardId: "cases",
        columnId: null,
      });
    });
    expect(() => confirmed.withdraw("m1")).toThrow(/Only the researcher/);
  });

  // The lexical matching plan: new links get the lexical stage, the chat's among them.
  it("gives a name match it proposes the lexical stage, as the settings give a new one", () => {
    const edit = editor();
    const { lexical: _none, ...older } = DEFAULT_FUZZY;
    const rule = {
      ...EXACT,
      kind: "name_match",
      nameMatch: { ...DEFAULT_NAME_MATCH, depth: { fuzzy: older, ai: null } },
    } as const;
    edit.addLink({
      left: { cardId: "cases", columnId: "case_id" },
      right: { cardId: "firms", columnId: "name" },
      rule,
      note: "",
    });
    expect(edit.plan.links[0]?.rule.nameMatch?.depth?.fuzzy?.lexical).toEqual(
      defaultLexical("other"),
    );
    edit.addStep("cases", {
      tool: "bring_over",
      far: "firms",
      columns: ["gvkey"],
      pairing: { kind: "columns", left: "case_id", right: "name", rule },
      multiple: "first",
      allRows: null,
    });
    const step = edit.plan.cards.find((card) => card.id === "cases")?.steps[0];
    const pairing = step?.tool === "bring_over" ? step.pairing : null;
    expect(pairing?.kind === "columns" && pairing.rule.nameMatch?.depth?.fuzzy?.lexical).toEqual(
      defaultLexical("other"),
    );
  });

  it("refuses an exact link that cleans keys, and a duplicate link", () => {
    const edit = editor();
    const link = {
      left: { cardId: "cases", columnId: "gvkey" },
      right: { cardId: "firms", columnId: "gvkey" },
      rule: EXACT,
      note: "",
    };
    expect(() =>
      edit.addLink({
        ...link,
        rule: {
          ...EXACT,
          normalize: { trim: true, stripPunctuation: true, case: "keep", padZerosTo: null },
        },
      }),
    ).toThrow(/is exact/);
    edit.addLink(link);
    expect(() => edit.addLink({ ...link, left: link.right, right: link.left })).toThrow(
      /already joins/,
    );
  });

  it("checks formulas against the card's columns and their profiles", () => {
    const seen: string[][] = [];
    const edit = new PlanEditor(emptyPlan(), DATASETS, (_expression, card) => {
      seen.push([card.name, ...card.columns.map((column) => `${column.name}:${column.shape}`)]);
      return card.name === "firms.xlsx" ? ["Unknown function launch."] : [];
    });
    edit.addStep("cases", { tool: "keep", rule: { kind: "where", expression: "1 = 1" } });
    expect(() =>
      edit.addStep("firms", { tool: "formula", name: "x", expression: "launch(1)" }),
    ).toThrow("The formula has problems: Unknown function launch.");
    expect(seen[0]).toEqual([
      "cases.csv",
      "case_id:text",
      "gvkey:6 digits, some with leading zeros",
    ]);
  });

  it("leaves which card a file the researcher made is from to them", () => {
    const edit = editor((plan) => {
      plan.outputs.push({
        id: "empty",
        status: "confirmed",
        createdBy: "user",
        fileName: "blank",
        format: "csv",
        cardId: null,
        columns: [],
        order: [],
      });
    });
    expect(() =>
      edit.addOutputColumn({ outputId: "empty", cardId: "cases", columnId: "case_id", name: null }),
    ).toThrow(/theirs to choose/);
    expect(edit.plan.outputs[0]).toMatchObject({ cardId: null, columns: [] });
  });

  it("does not withdraw a proposed card a confirmed file is made from", () => {
    const edit = editor((plan) => {
      plan.cards.push({
        id: "both",
        status: "proposed",
        createdBy: "ai",
        name: "both",
        origin: {
          kind: "stack",
          from: [
            { cardId: "cases", afterStep: null },
            { cardId: "firms", afterStep: null },
          ],
        },
        steps: [],
      });
      plan.outputs.push({
        id: "f",
        status: "confirmed",
        createdBy: "user",
        fileName: "stacked",
        format: "csv",
        cardId: "both",
        columns: [
          {
            id: "c",
            status: "confirmed",
            createdBy: "user",
            columnId: "both:name:gvkey",
            name: null,
          },
        ],
        order: [],
      });
    });
    expect(() => edit.withdraw("both")).toThrow(/That would leave the plan with problems/);
    expect(edit.plan.cards.map((card) => card.id)).toEqual(["both"]);
  });

  it("does not withdraw a proposed card or file that holds a part the researcher confirmed", () => {
    const edit = editor((plan) => {
      plan.cards.push({
        id: "mine",
        status: "proposed",
        createdBy: "ai",
        name: "mine",
        origin: { kind: "stack", from: [{ cardId: "cases", afterStep: null }] },
        steps: [
          {
            id: "s1",
            status: "confirmed",
            createdBy: "ai",
            tool: "sample",
            size: { kind: "rows", rows: 5 },
            seed: 1,
          } as never,
        ],
      });
      plan.outputs.push({
        id: "pf",
        status: "proposed",
        createdBy: "ai",
        fileName: "out",
        format: "csv",
        cardId: "cases",
        columns: [
          { id: "pc", status: "confirmed", createdBy: "user", columnId: "case_id", name: null },
        ],
        order: [],
      });
    });
    expect(() => edit.withdraw("mine")).toThrow(/Only the researcher/);
    expect(() => edit.withdraw("pf")).toThrow(/Only the researcher/);
    expect(edit.plan.cards.map((card) => card.id)).toEqual(["mine"]);
    expect(edit.plan.outputs.map((file) => file.id)).toEqual(["pf"]);
  });

  it("withdraws its own proposals", () => {
    const edit = editor();
    edit.addStep("cases", { tool: "sample", size: { kind: "rows", rows: 10 }, seed: 7 });
    const id = edit.plan.cards[0]?.steps[0]?.id ?? "";
    expect(edit.withdraw(id)).toBe("Withdrawn.");
    expect(edit.plan.cards[0]?.steps).toEqual([]);
  });

  it("describes cards by their columns' ids and shapes, never by value", () => {
    const description = JSON.parse(editor().describe()) as {
      cards: { id: string; name: string; columns: object[] }[];
    };
    expect(description.cards.map((item) => [item.id, item.name])).toEqual([
      ["cases", "cases.csv"],
      ["firms", "firms.xlsx"],
    ]);
    expect(description.cards[0]?.columns[1]).toEqual({
      id: "gvkey",
      name: "gvkey",
      type: "text",
      looks_like: "6 digits, some with leading zeros",
      empty: 0,
      unique: 0.4,
    });
  });
});

describe("match evidence in the canvas JSON", () => {
  const counted = (cleaning: "as_is" | "trim_case", matchedRows: number) => ({
    nearRows: 100,
    farRows: 10,
    pairs: matchedRows,
    matchedRows,
    multipleRows: 0,
    unmatchedRows: 100 - matchedRows,
    rowsWithAll: 100,
    cleaning: { cleaning, normalize: null, names: null },
    error: null,
  });
  const evidence = {
    near: "cases",
    far: "firms",
    left: "gvkey",
    right: "gvkey",
    kind: "normalized_id" as const,
    counts: [counted("as_is", 5), { ...counted("trim_case", 0), error: "No key." }],
  };

  it("names the links and Bring overs that pair by the measured columns", () => {
    const edit = new PlanEditor(emptyPlan(), DATASETS, noFormulaProblems, [
      evidence,
      { ...evidence, near: "gone" },
    ]);
    edit.addLink({
      left: { cardId: "firms", columnId: "gvkey" },
      right: { cardId: "cases", columnId: "gvkey" },
      rule: EXACT,
      note: "",
    });
    edit.addStep("cases", {
      tool: "bring_over",
      far: "firms",
      columns: ["name"],
      pairing: { kind: "columns", left: "gvkey", right: "gvkey", rule: EXACT },
      multiple: "first",
      allRows: null,
    });
    const linkId = edit.plan.links[0]?.id;
    const stepId = edit.plan.cards.find((card) => card.id === "cases")?.steps[0]?.id;
    const described = JSON.parse(edit.describe()) as { match_evidence: object[] };
    // Evidence for a card no longer on the canvas is left out.
    expect(described.match_evidence).toEqual([
      {
        near_card: "cases",
        near_column: "gvkey",
        far_card: "firms",
        far_column: "gvkey",
        kind: "normalized_id",
        used_by: [linkId, stepId],
        cleanings: [
          {
            cleaning: "as_is",
            near_rows: 100,
            matched_rows: 5,
            rows_with_several_partners: 0,
            unmatched_rows: 95,
            near_keys: null,
            far_keys: null,
            matched_keys: null,
            keys_meeting_several_far_keys: null,
          },
          { cleaning: "trim_case", error: "No key." },
        ],
        suggested: "as_is",
        merges_names: [],
      },
    ]);
  });

  it("is left out when nothing was measured", () => {
    expect("match_evidence" in JSON.parse(editor().describe())).toBe(false);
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
            name: "add_output_file",
            input: { fileName: "cases_out", format: "csv", cardId: "cases" },
          },
        ],
        "tool_use",
      ),
      sse([{ type: "text", text: "I proposed a file of cases.csv." }], "end_turn"),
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

    expect(result.reply).toBe("I proposed a file of cases.csv.");
    expect(streamed).toBe(result.reply);
    expect(result.changed).toBe(true);
    expect(result.plan.outputs).toMatchObject([
      { fileName: "cases_out", cardId: "cases", status: "proposed", createdBy: "ai" },
    ]);
    expect(original.outputs).toEqual([]);
    expect(plans).toHaveLength(1);

    const first = requests[0] as { model: string; messages: { role: string; content: unknown }[] };
    expect(first.model).toBe(CHAT_MODEL);
    expect(first.messages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    const second = requests[1] as {
      messages: { role: string; content: { type: string; content?: unknown }[] }[];
    };
    const toolResult = second.messages.at(-1)?.content[0];
    expect(toolResult).toMatchObject({ type: "tool_result" });
    expect(JSON.stringify(toolResult)).toContain("Proposed the file cases_out.csv");
    const tools = (first as unknown as { tools: { name: string }[] }).tools.map(
      (tool) => tool.name,
    );
    expect(tools).toEqual([
      "add_link",
      "add_step",
      "add_derived_card",
      "mark_confidential",
      "add_output_file",
      "add_output_column",
      "set_output_file",
      "request_template",
      "withdraw",
    ]);
  });

  it("takes Classify and Extract through the add_step tool, and its schema refuses a bad type", async () => {
    const requests: Record<string, unknown>[] = [];
    const call = (id: string, step: Record<string, unknown>) => ({
      type: "tool_use",
      id,
      name: "add_step",
      input: { cardId: "cases", step },
    });
    const classify = {
      tool: "classify",
      name: "kind",
      columns: ["case_id"],
      categories: ["civil", "criminal"],
      allowUnsure: true,
      allowOther: true,
      note: "",
      keepDecisions: "run_folder",
    };
    const extract = {
      tool: "extract",
      name: "judge",
      columns: ["case_id"],
      field: "the judge's name",
      valueType: "text",
      note: "",
      keepDecisions: "output",
    };
    const replies = [
      sse(
        [
          call("toolu_1", classify),
          call("toolu_2", extract),
          call("toolu_3", { ...extract, name: "money", valueType: "currency" }),
        ],
        "tool_use",
      ),
      sse([{ type: "text", text: "I proposed both steps." }], "end_turn"),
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
    const result = await runChat({
      client,
      plan: emptyPlan(),
      datasets: DATASETS,
      history: [],
      message: "Classify each case, and find its judge.",
      checkFormula: noFormulaProblems,
      onText: () => {},
      onPlan: () => {},
    });
    expect(result.plan.cards[0]?.steps.map((step) => step.tool)).toEqual(["classify", "extract"]);
    const sent = JSON.stringify(
      (requests[0] as { tools: { name: string; input_schema: unknown }[] }).tools.find(
        (tool) => tool.name === "add_step",
      )?.input_schema,
    );
    expect(sent).toContain('"const":"classify"');
    expect(sent).toContain('"const":"extract"');
    const results = JSON.stringify(
      (requests[1] as { messages: { content: unknown }[] }).messages.at(-1)?.content,
    );
    expect(results).toContain("Proposed a Classify step");
    expect(results).toContain("Proposed an Extract step");
    expect(results).toMatch(/is_error|valueType/);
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
              name: "add_output_file",
              input: { fileName: "x", format: "csv", cardId: null },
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
