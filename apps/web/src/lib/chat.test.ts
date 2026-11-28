import { emptyPlan, type Match, type OutputColumn, type Plan } from "@crosswalk/contract";
import { describe, expect, it } from "vitest";
import { type ChatEvent, historyFor, mergeChatPlan, readEvents } from "./chat";

function match(id: string, number: number, status: Match["status"] = "proposed"): Match {
  return {
    id,
    status,
    createdBy: status === "proposed" ? "ai" : "user",
    number,
    color: (number - 1) % 8,
    left: { datasetId: "cases", column: "gvkey" },
    right: { datasetId: `firms-${id}`, column: "gvkey" },
    kind: "exact",
    normalize: null,
    confirmWith: null,
    note: "",
    unmatched: "keep",
    multiple: "all",
  };
}

function column(
  id: string,
  name: string,
  status: OutputColumn["status"] = "proposed",
): OutputColumn {
  return {
    id,
    status,
    createdBy: status === "proposed" ? "ai" : "user",
    name,
    source: { kind: "formula", expression: "1" },
  };
}

function plan(change: (plan: Plan) => void): Plan {
  const made = emptyPlan();
  change(made);
  return made;
}

describe("mergeChatPlan", () => {
  it("adds the parts the AI made and keeps what the person did meanwhile", () => {
    const base = plan((p) => {
      p.output.columns.push(column("c1", "case_id", "confirmed"));
    });
    const proposed = plan((p) => {
      p.output.columns.push(column("c1", "case_id", "confirmed"), column("c2", "firm"));
      p.matches.push(match("m1", 1));
      p.output.rows.push({
        id: "r1",
        status: "proposed",
        createdBy: "ai",
        kind: "where",
        expression: "1 = 1",
      });
    });
    // While the reply was written, the person renamed a column and added one of their own.
    const current = plan((p) => {
      p.output.columns.push(
        column("c1", "the case", "confirmed"),
        column("u1", "mine", "confirmed"),
      );
    });

    const merged = mergeChatPlan(current, base, proposed);
    expect(merged.output.columns.map((item) => [item.id, item.name, item.status])).toEqual([
      ["c1", "the case", "confirmed"],
      ["u1", "mine", "confirmed"],
      ["c2", "firm", "proposed"],
    ]);
    expect(merged.matches.map((item) => item.id)).toEqual(["m1"]);
    expect(merged.output.rows.map((item) => item.id)).toEqual(["r1"]);
  });

  it("brings a main dataset and row unit from the chat only as proposals", () => {
    const base = emptyPlan();
    const proposed = plan((p) => {
      // Even a reply that sets them outright cannot write over the person's choice.
      p.output.mainDatasetId = "firms";
      p.output.rowUnit = "overwritten";
      p.output.proposedMainDataset = { status: "proposed", createdBy: "ai", datasetId: "cases" };
      p.output.proposedRowUnit = { status: "proposed", createdBy: "ai", rowUnit: "one case" };
    });
    const merged = mergeChatPlan(structuredClone(base), base, proposed);
    expect(merged.output).toMatchObject({
      mainDatasetId: null,
      rowUnit: "",
      proposedMainDataset: { datasetId: "cases" },
      proposedRowUnit: { rowUnit: "one case" },
    });
  });

  it("drops a proposed main dataset or row unit once the person chose one meanwhile", () => {
    const base = emptyPlan();
    const proposed = plan((p) => {
      p.output.proposedMainDataset = { status: "proposed", createdBy: "ai", datasetId: "cases" };
      p.output.proposedRowUnit = { status: "proposed", createdBy: "ai", rowUnit: "one case" };
    });
    const current = plan((p) => {
      p.output.mainDatasetId = "firms";
      p.output.rowUnit = "one firm";
    });
    const merged = mergeChatPlan(current, base, proposed);
    expect(merged.output).toMatchObject({ mainDatasetId: "firms", rowUnit: "one firm" });
    expect(merged.output.proposedMainDataset).toBeUndefined();
    expect(merged.output.proposedRowUnit).toBeUndefined();

    // And keeps how the person settled a proposal that was there when the chat started.
    const pending = plan((p) => {
      p.output.proposedMainDataset = { status: "proposed", createdBy: "ai", datasetId: "cases" };
    });
    const rejected = mergeChatPlan(emptyPlan(), pending, structuredClone(pending));
    expect(rejected.output.proposedMainDataset).toBeUndefined();
  });

  it("brings a file name and format from the chat only as a proposal", () => {
    const base = plan((p) => {
      p.output.fileName = "mine";
    });
    const proposal = {
      status: "proposed",
      createdBy: "ai",
      fileName: "cases_panel",
      format: "xlsx",
    } as const;
    const proposed = plan((p) => {
      // Even a reply that names the file outright cannot write over the person's choice.
      p.output.fileName = "overwritten";
      p.output.format = "dta";
      p.output.proposedFile = proposal;
    });

    const merged = mergeChatPlan(structuredClone(base), base, proposed);
    expect(merged.output).toMatchObject({ fileName: "mine", format: "csv" });
    expect(merged.output.proposedFile).toEqual(proposal);
  });

  it("keeps how the person settled a file proposal while the reply was written", () => {
    const pending = {
      status: "proposed",
      createdBy: "ai",
      fileName: "first",
      format: "csv",
    } as const;
    const base = plan((p) => {
      p.output.proposedFile = pending;
    });
    // The reply leaves the proposal as it was sent, and the person rejected it meanwhile.
    const merged = mergeChatPlan(emptyPlan(), base, structuredClone(base));
    expect(merged.output.proposedFile).toBeUndefined();
  });

  it("gives a new match the next free number when the person took its number meanwhile", () => {
    const base = emptyPlan();
    const proposed = plan((p) => {
      p.matches.push(match("ai", 1));
    });
    const current = plan((p) => {
      p.matches.push(match("mine", 1, "confirmed"));
    });
    const merged = mergeChatPlan(current, base, proposed);
    expect(merged.matches.map((item) => [item.id, item.number, item.color])).toEqual([
      ["mine", 1, 0],
      ["ai", 2, 1],
    ]);
  });

  it("leaves out a new match on two columns the person matched meanwhile, in either direction", () => {
    const mine = { ...match("mine", 1, "confirmed"), right: { datasetId: "firms", column: "id" } };
    const theirs = { ...match("ai", 1), left: mine.right, right: mine.left };
    const other = match("other", 2);
    const brought: OutputColumn = {
      id: "c1",
      status: "proposed",
      createdBy: "ai",
      name: "firm",
      source: { kind: "column", from: { datasetId: "firms", column: "name" }, viaMatch: "ai" },
    };
    const base = plan((p) => {
      p.output.mainDatasetId = "cases";
    });
    const proposed = plan((p) => {
      p.output.mainDatasetId = "cases";
      p.matches.push(theirs, other);
      p.output.columns.push(brought);
    });
    // While the reply streamed, the person drew the same line on the canvas.
    const current = plan((p) => {
      p.output.mainDatasetId = "cases";
      p.matches.push(mine);
    });
    const merged = mergeChatPlan(current, base, proposed);
    expect(merged.matches.map((item) => item.id)).toEqual(["mine", "other"]);
    // A column the chat brought across its own match comes across the person's instead.
    expect(merged.output.columns[0]?.source).toMatchObject({ viaMatch: "mine" });
  });

  it("removes what the AI withdrew unless the person accepted it", () => {
    const base = plan((p) => {
      p.output.columns.push(column("a", "first"), column("b", "second"));
    });
    const proposed = emptyPlan();
    const current = plan((p) => {
      p.output.columns.push(column("a", "first"), column("b", "second", "confirmed"));
    });
    const merged = mergeChatPlan(current, base, proposed);
    expect(merged.output.columns.map((item) => item.id)).toEqual(["b"]);
  });

  it("shows a part the AI proposed in place of one it withdrew", () => {
    const rule = (id: string, expression: string): Plan["output"]["rows"][number] => ({
      id,
      status: "proposed",
      createdBy: "ai",
      kind: "where",
      expression,
    });
    const base = plan((p) => {
      p.output.columns.push(column("x", "old"));
      p.output.rows.push(rule("rx", "1 = 1"));
    });
    const proposed = plan((p) => {
      p.output.columns.push(column("y", "new"));
      p.output.rows.push(rule("ry", "2 = 2"));
    });
    const merged = mergeChatPlan(structuredClone(base), base, proposed);
    expect(merged.output.columns.map((item) => item.id)).toEqual(["y"]);
    expect(merged.output.rows.map((item) => item.id)).toEqual(["ry"]);
  });

  it("points a column at the match that is left when the AI withdraws the one it came through", () => {
    const brought = (viaMatch: string | null): OutputColumn => ({
      id: "c1",
      status: "confirmed",
      createdBy: "user",
      name: "firm name",
      source: { kind: "column", from: { datasetId: "firms-old", column: "name" }, viaMatch },
    });
    const replacement = { ...match("new", 2), right: { datasetId: "firms-old", column: "id" } };
    const base = plan((p) => {
      p.output.mainDatasetId = "cases";
      p.matches.push(match("old", 1));
      p.output.columns.push(brought("old"));
    });
    // The AI withdrew its first match and proposed another way to the same dataset.
    const proposed = plan((p) => {
      p.output.mainDatasetId = "cases";
      p.matches.push(replacement);
      p.output.columns.push(brought("old"));
    });
    const merged = mergeChatPlan(structuredClone(base), base, proposed);
    expect(merged.matches.map((item) => item.id)).toEqual(["new"]);
    expect(merged.output.columns[0]?.source).toMatchObject({ viaMatch: "new" });

    // With no way left to the dataset, the column comes through no match, and planProblems says so.
    const alone = plan((p) => {
      p.output.mainDatasetId = "cases";
      p.output.columns.push(brought("old"));
    });
    const dropped = mergeChatPlan(structuredClone(base), base, alone);
    expect(dropped.matches).toEqual([]);
    expect(dropped.output.columns[0]?.source).toMatchObject({ viaMatch: null });
  });

  it("answers the plan itself when the chat changed nothing", () => {
    const current = plan((p) => {
      p.output.columns.push(column("c1", "case_id", "confirmed"));
    });
    expect(mergeChatPlan(current, current, structuredClone(current))).toBe(current);
  });
});

describe("historyFor", () => {
  it("sends whole exchanges that got a reply, and leaves out declined ones", () => {
    expect(
      historyFor([
        { role: "user", text: "Start from cases." },
        { role: "assistant", text: "Done." },
        { role: "user", text: "Something it declines." },
        { role: "assistant", text: "", refused: true },
        { role: "user", text: "Add the firm." },
        { role: "assistant", text: "Added, then stopped.", stopped: true },
      ]),
    ).toEqual([
      { role: "user", text: "Start from cases." },
      { role: "assistant", text: "Done." },
      { role: "user", text: "Add the firm." },
      { role: "assistant", text: "Added, then stopped." },
    ]);
  });

  it("keeps the newest forty turns, starting with the person", () => {
    const entries = Array.from({ length: 30 }, (_, index) => [
      { role: "user" as const, text: `question ${index}` },
      { role: "assistant" as const, text: `answer ${index}` },
    ]).flat();
    const history = historyFor(entries);
    expect(history).toHaveLength(40);
    expect(history[0]).toEqual({ role: "user", text: "question 10" });
    expect(history.at(-1)).toEqual({ role: "assistant", text: "answer 29" });
  });
});

describe("readEvents", () => {
  it("hands on each event, however the stream is cut into pieces", async () => {
    const text =
      'event: ready\ndata: \n\nevent: text\ndata: {"delta":"Hel"}\n\nevent: text\ndata: {"delta":"lo"}\r\n\r\n' +
      `event: done\ndata: ${JSON.stringify({ plan: emptyPlan(), changed: false, reply: "Hello", refused: false })}\n\n`;
    const bytes = new TextEncoder().encode(text);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < bytes.length; at += 7) {
          controller.enqueue(bytes.slice(at, at + 7));
        }
        controller.close();
      },
    });
    const seen: ChatEvent[] = [];
    await readEvents(body, (event) => seen.push(event));
    expect(seen.map((event) => event.event)).toEqual(["text", "text", "done"]);
    expect(seen.slice(0, 2).map((event) => (event.data as { delta: string }).delta)).toEqual([
      "Hel",
      "lo",
    ]);
  });
});
