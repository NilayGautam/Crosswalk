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
