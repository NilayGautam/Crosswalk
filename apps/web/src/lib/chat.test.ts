import { defaultRule, emptyPlan, type Link, type Plan, type Step } from "@crosswalk/contract";
import { describe, expect, it } from "vitest";
import { type ChatEvent, mergeChatPlan, readEvents } from "./chat";

const merge = (current: Plan, base: Plan, proposed: Plan) =>
  mergeChatPlan(current, base, proposed, new Set(["cases", "firms"]));

function link(
  id: string,
  number: number,
  right = `firms-${id}`,
  status: Link["status"] = "proposed",
): Link {
  return {
    id,
    status,
    createdBy: status === "proposed" ? "ai" : "user",
    number,
    color: (number - 1) % 8,
    left: { cardId: "cases", columnId: "gvkey" },
    right: { cardId: right, columnId: "gvkey" },
    rule: defaultRule("exact"),
    note: "",
  };
}

function sample(id: string, status: Step["status"] = "proposed"): Step {
  return {
    id,
    status,
    createdBy: status === "proposed" ? "ai" : "user",
    tool: "sample",
    size: { kind: "rows", rows: 10 },
    seed: 1,
  };
}

/** A plan whose cases card holds these steps. */
function withSteps(plan: Plan, steps: Step[]): Plan {
  return {
    ...plan,
    cards: [
      {
        id: "cases",
        status: "confirmed",
        createdBy: "user",
        name: null,
        origin: { kind: "dataset", datasetId: "cases" },
        steps,
      },
    ],
  };
}

function withFile(plan: Plan, change: Partial<Plan["outputs"][number]> = {}): Plan {
  return {
    ...plan,
    outputs: [
      {
        id: "f1",
        status: "confirmed",
        createdBy: "user",
        fileName: "out",
        format: "csv",
        cardId: "cases",
        columns: [],
        order: [],
        ...change,
      },
    ],
  };
}

describe("mergeChatPlan", () => {
  it("adds the steps and links the AI made, and keeps the steps the person added meanwhile", () => {
    const base = withSteps(emptyPlan(), [sample("mine", "confirmed")]);
    const current = withSteps(base, [sample("mine", "confirmed"), sample("later", "confirmed")]);
    const proposed = {
      ...withSteps(base, [sample("mine", "confirmed"), sample("ai")]),
      links: [link("l1", 1)],
    };
    const merged = merge(current, base, proposed);
    expect(merged.cards[0]?.steps.map((step) => step.id)).toEqual(["mine", "later", "ai"]);
    expect(merged.links.map((item) => item.id)).toEqual(["l1"]);
  });

  it("adds a step to a dataset's card that had no entry in the plan", () => {
    const proposed = withSteps(emptyPlan(), [sample("ai")]);
    const merged = merge(emptyPlan(), emptyPlan(), proposed);
    expect(merged.cards.map((card) => card.id)).toEqual(["cases"]);
  });

  it("adds a step to a dataset's card whose steps the person undid while the reply was written", () => {
    const base = withSteps(emptyPlan(), [sample("mine", "confirmed")]);
    const proposed = withSteps(emptyPlan(), [sample("mine", "confirmed"), sample("ai")]);
    const merged = merge(emptyPlan(), base, proposed);
    expect(merged.cards.map((card) => [card.id, card.steps.map((step) => step.id)])).toEqual([
      ["cases", ["ai"]],
    ]);
    expect(mergeChatPlan(emptyPlan(), base, proposed, new Set()).cards).toEqual([]);
  });

  it("leaves out a step on a card the person removed while the reply was written", () => {
    const base: Plan = {
      ...emptyPlan(),
      cards: [
        {
          id: "count",
          status: "confirmed",
          createdBy: "user",
          name: "count",
          origin: {
            kind: "count",
            from: { cardId: "cases", afterStep: null },
            groupBy: [],
            summaries: [{ id: "n", kind: "rows", column: null, name: "n" }],
          },
          steps: [],
        },
      ],
    };
    const proposed: Plan = {
      ...base,
      cards: base.cards.map((card) => ({ ...card, steps: [sample("ai")] })),
    };
    expect(merge(emptyPlan(), base, proposed).cards).toEqual([]);
  });

  it("brings a file name and format from the chat only as a proposal, while the person has not settled one", () => {
    const base = withFile(emptyPlan());
    const proposal = {
      status: "proposed" as const,
      createdBy: "ai" as const,
      fileName: "panel",
      format: "xlsx" as const,
    };
    const proposed = withFile(emptyPlan(), { proposedFile: proposal });
    const merged = merge(base, base, proposed);
    expect(merged.outputs[0]?.fileName).toBe("out");
    expect(merged.outputs[0]?.proposedFile).toEqual(proposal);
    // The person accepted another proposal meanwhile, so this one is not taken.
    const settled = withFile(emptyPlan(), { fileName: "theirs" });
    const before = withFile(emptyPlan(), {
      proposedFile: { ...proposal, fileName: "earlier" },
    });
    const after = merge(settled, before, proposed);
    expect(after.outputs[0]?.proposedFile).toBeUndefined();
  });

  it("gives a proposed file the card the chat chose for it when it adds its first column", () => {
    const column = { id: "c1", status: "proposed", createdBy: "ai", columnId: "gvkey", name: null };
    const proposedFile = (cardId: string | null, columns: unknown[]) =>
      withFile(emptyPlan(), {
        id: "p",
        status: "proposed",
        createdBy: "ai",
        cardId,
        columns: columns as Plan["outputs"][number]["columns"],
      });
    const base = proposedFile(null, []);
    const proposed = proposedFile("cases", [column]);
    const merged = merge(base, base, proposed);
    expect(merged.outputs[0]).toMatchObject({ cardId: "cases" });
    expect(merged.outputs[0]?.columns).toHaveLength(1);
    // The person pointed the file at another card meanwhile: theirs stays, the chat's column is left out.
    const moved = proposedFile("firms", []);
    const kept = merge(moved, base, proposed);
    expect(kept.outputs[0]).toMatchObject({ cardId: "firms" });
    expect(kept.outputs[0]?.columns).toHaveLength(0);
  });

  it("points a Bring over at the link the person drew on the same columns", () => {
    const bring = (linkId: string): Step => ({
      id: "b1",
      status: "proposed",
      createdBy: "ai",
      tool: "bring_over",
      far: "firms",
      columns: ["name"],
      pairing: { kind: "link", linkId },
      multiple: "first",
      restored: [],
      number: 1,
      color: 0,
    });
    const base = withSteps(emptyPlan(), []);
    const proposed = { ...withSteps(emptyPlan(), [bring("L")]), links: [link("L", 1, "firms")] };
    const current = { ...base, links: [link("U", 1, "firms", "confirmed")] };
    const merged = merge(current, base, proposed);
    expect(merged.links.map((item) => item.id)).toEqual(["U"]);
    const step = merged.cards[0]?.steps[0];
    expect(step?.tool === "bring_over" && step.pairing).toEqual({ kind: "link", linkId: "U" });
  });

  it("renumbers a new link or Bring over whose number a Bring over by its own rule already has", () => {
    const own = (id: string, number: number): Step => ({
      id,
      status: id === "mine" ? "confirmed" : "proposed",
      createdBy: id === "mine" ? "user" : "ai",
      tool: "bring_over",
      far: "firms",
      columns: ["name"],
      pairing: { kind: "columns", left: "gvkey", right: "gvkey", rule: defaultRule("exact") },
      multiple: "first",
      restored: [],
      number,
      color: number - 1,
    });
    const base = withSteps(emptyPlan(), []);
    const current = withSteps(emptyPlan(), [own("mine", 1)]);
    const proposed = {
      ...withSteps(emptyPlan(), [own("ai", 1)]),
      links: [link("l1", 1)],
    };
    const merged = merge(current, base, proposed);
    const numbers = [
      ...merged.links.map((item) => item.number),
      ...(merged.cards[0]?.steps ?? []).map((step) =>
        step.tool === "bring_over" ? step.number : 0,
      ),
    ];
    expect(new Set(numbers).size).toBe(3);
  });

  it("adds files and columns on a file the AI proposed", () => {
    const base = withFile(emptyPlan());
    const proposed = {
      ...withFile(emptyPlan(), {
        columns: [{ id: "c1", status: "proposed", createdBy: "ai", columnId: "gvkey", name: null }],
      }),
    };
    proposed.outputs.push({
      ...(proposed.outputs[0] as Plan["outputs"][number]),
      id: "f2",
      status: "proposed",
      createdBy: "ai",
      columns: [],
    });
    const merged = merge(base, base, proposed);
    expect(merged.outputs.map((file) => [file.id, file.columns.length])).toEqual([
      ["f1", 1],
      ["f2", 0],
    ]);
  });

  it("gives a new link the next free number when the person took its number meanwhile", () => {
    const current = { ...emptyPlan(), links: [link("mine", 1, "a", "confirmed")] };
    const proposed = { ...emptyPlan(), links: [link("ai", 1, "b")] };
    const merged = merge(current, emptyPlan(), proposed);
    expect(merged.links.map((item) => [item.id, item.number, item.color])).toEqual([
      ["mine", 1, 0],
      ["ai", 2, 1],
    ]);
  });

  it("leaves out a new link on two columns the person linked meanwhile, in either direction", () => {
    const mine = link("mine", 1, "firms", "confirmed");
    const reversed = { ...link("ai", 2, "firms"), left: mine.right, right: mine.left };
    const current = { ...emptyPlan(), links: [mine] };
    expect(merge(current, emptyPlan(), { ...emptyPlan(), links: [reversed] })).toBe(current);
  });

  it("removes what the AI withdrew unless the person accepted it", () => {
    const base = { ...emptyPlan(), links: [link("a", 1), link("b", 2)] };
    const current = {
      ...emptyPlan(),
      links: [link("a", 1), { ...link("b", 2), status: "confirmed" as const }],
    };
    const merged = merge(current, base, emptyPlan());
    expect(merged.links.map((item) => item.id)).toEqual(["b"]);
  });

  it("never brings back a part the person removed that the chat's plan still had", () => {
    // The chat worked on a saved plan from before the person removed step s and link l.
    const proposed = {
      ...withSteps(emptyPlan(), [sample("s", "confirmed"), sample("ai")]),
      links: [link("l", 1, "firms", "confirmed")],
    };
    const merged = merge(emptyPlan(), emptyPlan(), proposed);
    expect(merged.cards.map((card) => [card.id, card.steps.map((step) => step.id)])).toEqual([
      ["cases", ["ai"]],
    ]);
    expect(merged.links).toEqual([]);
  });

  it("keeps a withdrawn card or file the person built on while the reply was written", () => {
    const card = (steps: Step[]): Plan["cards"][number] => ({
      id: "few",
      status: "proposed",
      createdBy: "ai",
      name: "few",
      origin: {
        kind: "count",
        from: { cardId: "cases", afterStep: null },
        groupBy: ["gvkey"],
        summaries: [{ id: "n", kind: "rows", column: null, name: "cases" }],
      },
      steps,
    });
    const column = (status: "proposed" | "confirmed") => ({
      id: "c1",
      status,
      createdBy: "ai" as const,
      columnId: "n",
      name: null,
    });
    const file = (status: "proposed" | "confirmed") =>
      withFile(emptyPlan(), {
        status: "proposed",
        createdBy: "ai",
        cardId: "few",
        columns: [column(status)],
      }).outputs;
    const base: Plan = { ...emptyPlan(), cards: [card([sample("s1")])], outputs: file("proposed") };
    const current: Plan = {
      ...emptyPlan(),
      cards: [card([sample("s1", "confirmed")])],
      outputs: file("confirmed"),
    };
    const merged = merge(current, base, emptyPlan());
    expect(merged.cards.map((item) => item.id)).toEqual(["few"]);
    expect(merged.outputs.map((item) => item.id)).toEqual(["f1"]);
    const untouched = merge(base, base, emptyPlan());
    expect(untouched.cards).toEqual([]);
    expect(untouched.outputs).toEqual([]);
  });

  it("answers the plan itself when the chat changed nothing", () => {
    const plan = withFile(withSteps(emptyPlan(), [sample("s", "confirmed")]));
    expect(merge(plan, plan, plan)).toBe(plan);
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
