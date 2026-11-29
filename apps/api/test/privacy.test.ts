import { emptyPlan } from "@crosswalk/contract";
import type { RunRecord } from "@crosswalk/contract/folder";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sse } from "./anthropic";
import { card, EventReader, openCanvas, startTestServer, type TestServer } from "./harness";

let server: TestServer;

afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
});

/** Words that appear only in this canvas, so finding one anywhere means it was kept. */
const MARKS = [
  "zebrafinch_cases.csv",
  "okapi_column",
  "Narwhal canvas",
  "axolotl request",
  "quokka reply",
  "pangolin_rows",
  "capybara_card",
  "wombat measure error",
];

describe("what the server keeps of a canvas", () => {
  it("is nothing: not in its database, and not in its logs", async () => {
    const logged: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => {
        logged.push(parts.map((part) => String(part)).join(" "));
      });
    }
    server = await startTestServer({
      anthropicFetch: async (url) =>
        new URL(url).pathname === "/v1/models"
          ? new Response(JSON.stringify({ data: [], has_more: false }), {
              headers: { "content-type": "application/json" },
            })
          : sse([{ type: "text", text: "quokka reply" }], "end_turn"),
    });
    const { browser, command, sessionId, ids } = await openCanvas(
      server,
      [card("zebrafinch_cases.csv", ["okapi_column", "year"])],
      { name: "Narwhal canvas" },
    );
    const datasetId = ids["zebrafinch_cases.csv"] ?? "";
    expect(command.canvas?.name).toBe("Narwhal canvas");

    const plan = emptyPlan();
    plan.cards.push({
      id: "capybara_card",
      status: "confirmed",
      createdBy: "user",
      name: "capybara_card",
      origin: {
        kind: "count",
        from: { cardId: datasetId, afterStep: null },
        groupBy: ["okapi_column"],
        summaries: [{ id: "n", kind: "rows", column: null, name: "rows" }],
      },
      steps: [],
    });
    plan.outputs.push({
      id: "f1",
      status: "confirmed",
      createdBy: "user",
      fileName: "pangolin_rows",
      format: "csv",
      cardId: datasetId,
      columns: [
        { id: "c1", status: "confirmed", createdBy: "user", columnId: "okapi_column", name: null },
      ],
      order: [],
    });
    expect(
      (await browser.json(`/api/sessions/${sessionId}/plan`, "PUT", { plan, revision: 0 })).status,
    ).toBe(200);
    expect(
      (
        await browser.json(`/api/sessions/${sessionId}/cards/${datasetId}`, "PATCH", {
          x: 10,
          y: 10,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await browser.json(`/api/sessions/${sessionId}/cards/capybara_card`, "PATCH", {
          x: 400,
          y: 10,
        })
      ).status,
    ).toBe(200);
    // A measure carries the plan to the command and only counts back, and leaves nothing.
    const measuring = browser.json(`/api/sessions/${sessionId}/measure`, "POST", {
      plan,
      near: datasetId,
      far: "capybara_card",
      options: [
        {
          kind: "columns",
          left: "okapi_column",
          right: "okapi_column",
          rule: {
            kind: "exact",
            normalize: null,
            confirmWith: null,
            nameMatch: null,
            window: null,
          },
        },
      ],
    });
    const measure = await command.nextCommand(0);
    if (measure.type !== "measure") {
      throw new Error("Expected a measure.");
    }
    await command.answerMeasure(measure.measureId, {
      ok: false,
      error: "wombat measure error",
    });
    expect((await measuring).status).toBe(200);
    expect(
      (
        await browser.json("/api/ai-keys/anthropic", "PUT", {
          key: "sk-ant-api03-made-up-key-for-tests-WXYZ",
        })
      ).status,
    ).toBe(200);
    const reply = await browser.json(`/api/sessions/${sessionId}/chat`, "POST", {
      message: "axolotl request",
      plan,
      revision: 1,
    });
    const reader = new EventReader(reply);
    await reader.until("done");
    await command.until(() => command.changes.some((change) => change.kind === "chat"));
    const started = await browser.json(`/api/sessions/${sessionId}/runs`, "POST", {
      kind: "estimate",
      plan,
    });
    const { run } = (await started.json()) as { run: RunRecord };
    await command.report({
      runId: run.id,
      state: "failed",
      step: "Reading zebrafinch_cases.csv",
      result: null,
      error: "zebrafinch_cases.csv could not be opened.",
    });
    // A request the server refuses says why, and keeps nothing of what it held.
    const refused = await browser.json(`/api/sessions/${sessionId}/plan`, "PUT", {
      plan: "Narwhal canvas",
    });
    expect(refused.status).toBe(400);

    // The canvas did happen, in memory, while the command is connected.
    const chat = (await (await browser.fetch(`/api/sessions/${sessionId}/chat`)).json()) as {
      entries: { text: string }[];
    };
    expect(chat.entries.map((entry) => entry.text)).toEqual(["axolotl request", "quokka reply"]);

    const tables = await server.db.execute<{ tablename: string }>(
      sql`select tablename from pg_tables where schemaname = 'public'`,
    );
    const names = tables.rows.map((row) => row.tablename).sort();
    expect(names).toEqual(["account", "ai_key", "device_code", "session", "user", "verification"]);
    const everything: string[] = [];
    for (const name of names) {
      const rows = await server.db.execute(sql.raw(`select * from "${name}"`));
      everything.push(JSON.stringify(rows.rows));
    }
    const stored = everything.join("\n");
    const said = logged.join("\n");
    for (const mark of MARKS) {
      expect(stored, `the database holds ${mark}`).not.toContain(mark);
      expect(said, `the logs hold ${mark}`).not.toContain(mark);
    }
  });
});
