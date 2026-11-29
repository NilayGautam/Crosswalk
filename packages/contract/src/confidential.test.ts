import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AI_PROVIDERS } from "./ai";
import { type AiStepColumns, aiStepProblems, aiStepsOf, PlanReader, planProblems } from "./cards";
import { emptyPlan, type Plan, planSchema, RUN_PROVIDERS } from "./plan";

interface ConfidentialCase {
  name: string;
  datasets: { id: string; name: string; columns: string[]; confidential?: boolean }[];
  plan: unknown;
  confidential: Record<string, string[]>;
}

// The runtime works these cases out on their rows; the contract reads them from the Plan alone.
const fixtures = JSON.parse(
  readFileSync(new URL("../fixtures/confidential.json", import.meta.url), "utf8"),
) as { cases: ConfidentialCase[] };

describe("confidentiality follows the data", () => {
  for (const item of fixtures.cases) {
    it(item.name, () => {
      const plan = planSchema.parse(item.plan);
      expect(planProblems(plan, item.datasets)).toEqual([]);
      const reader = new PlanReader(plan, item.datasets);
      const found = Object.fromEntries(
        plan.outputs.map((file) => {
          const state = reader.final(file.cardId ?? "");
          const names = file.columns.flatMap((chosen) => {
            const column = state.columns.find(
              (each) => each.id === chosen.columnId && each.replacedBy === null,
            );
            return column?.confidential ? [column.name] : [];
          });
          return [file.id, names];
        }),
      );
      expect(found).toEqual(item.confidential);
    });
  }
});

const datasets = [{ id: "firms", name: "firms.csv", columns: ["firm", "sector"] }];

/** A plan with a Classify step on firms reading both its columns, with the firm column marked. */
function classifying(choices?: Plan["runChoices"]): Plan {
  return {
    ...emptyPlan(),
    cards: [
      {
        id: "firms",
        status: "confirmed",
        createdBy: "user",
        name: null,
        origin: { kind: "dataset", datasetId: "firms" },
        steps: [
          {
            id: "c1",
            status: "confirmed",
            createdBy: "user",
            tool: "classify",
            name: "industry",
            categories: ["bank", "other"],
            columns: ["firm", "sector"],
          },
        ],
      },
    ],
    marks: [
      { id: "m1", status: "confirmed", createdBy: "user", cardId: "firms", columnId: "firm" },
    ],
    ...(choices === undefined ? {} : { runChoices: choices }),
  };
}

describe("the columns each AI step would send", () => {
  it("lists a Classify step's columns, saying which are confidential", () => {
    expect(aiStepsOf(classifying(), datasets)).toEqual([
      {
        stepId: "c1",
        cardId: "firms",
        label: "Step 1 on firms.csv (Classify)",
        comparesNames: false,
        columns: [
          { columnId: "firm", name: "firm", confidential: true },
          { columnId: "sector", name: "sector", confidential: false },
        ],
      },
    ]);
  });

  it("lists nothing for a plan with no AI step", () => {
    expect(aiStepsOf(emptyPlan(), datasets)).toEqual([]);
  });

  it("refuses a confidential column sent as values, naming the step and the column", () => {
    const plan = classifying({
      aiSteps: {
        c1: {
          provider: "anthropic",
          model: "a-model",
          columns: [
            { columnId: "firm", send: "value" },
            { columnId: "sector", send: "value" },
          ],
        },
      },
    });
    expect(planSchema.safeParse(plan).success).toBe(true);
    expect(planProblems(plan, datasets)).toContain(
      "Step 1 on firms.csv (Classify) would send the values of firm, which is confidential. Send it as tokens, or do not send it.",
    );
  });

  it("takes a confidential column sent as tokens, or not sent", () => {
    for (const columns of [[{ columnId: "firm", send: "tokens" as const }], []]) {
      const plan = classifying({ aiSteps: { c1: { provider: null, model: null, columns } } });
      expect(planProblems(plan, datasets).join(" ")).not.toContain("confidential");
    }
  });

  const comparing: AiStepColumns = {
    stepId: "b1",
    cardId: "cases",
    label: "Bring over 1 onto cases.csv",
    comparesNames: true,
    columns: [
      { columnId: "party", name: "party", confidential: true },
      { columnId: "state", name: "state", confidential: false },
    ],
  };

  it("refuses a name compare on a confidential column with no token choice", () => {
    const words =
      "Bring over 1 onto cases.csv compares names in party, which is confidential, so their values cannot be sent. Choose to send it as tokens, which the AI can only compare for being equal, or match it by the rules alone.";
    expect(aiStepProblems([comparing], undefined)).toEqual([words]);
    expect(
      aiStepProblems([comparing], {
        aiSteps: { b1: { provider: null, model: null, columns: [] } },
      }),
    ).toEqual([words]);
    expect(
      aiStepProblems([comparing], {
        aiSteps: {
          b1: { provider: null, model: null, columns: [{ columnId: "party", send: "tokens" }] },
        },
      }),
    ).toEqual([]);
  });

  it("offers the providers the AI keys page takes keys for", () => {
    expect([...RUN_PROVIDERS]).toEqual([...AI_PROVIDERS]);
  });
});
