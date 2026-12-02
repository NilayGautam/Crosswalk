import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AI_PROVIDERS } from "./ai";
import { type AiStepColumns, aiStepProblems, aiStepsOf, PlanReader, planProblems } from "./cards";
import {
  DEFAULT_AI_MATCH,
  DEFAULT_FUZZY,
  DEFAULT_NAME_MATCH,
  emptyPlan,
  type Plan,
  planSchema,
  RUN_PROVIDERS,
} from "./plan";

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
            allowUnsure: false,
            allowOther: false,
            columns: ["firm", "sector"],
            note: "",
            keepDecisions: "run_folder",
            promptVersion: "1",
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
        row: { tool: "classify", shape: { columns: 2, categories: 2 } },
      },
    ]);
  });

  it("refuses Extract on a confidential column, and on a column sent as tokens, since it needs the text", () => {
    const base = classifying();
    const card = base.cards[0];
    const step = card?.steps[0];
    if (card === undefined || step?.tool !== "classify") {
      throw new Error("The plan has its Classify step.");
    }
    const { categories: _categories, allowUnsure: _unsure, allowOther: _other, ...shared } = step;
    const extracting = (choices?: Plan["runChoices"]): Plan => ({
      ...base,
      cards: [
        {
          ...card,
          steps: [
            { ...shared, tool: "extract", name: "city", field: "the city", valueType: "text" },
          ],
        },
      ],
      ...(choices === undefined ? {} : { runChoices: choices }),
    });
    expect(planSchema.safeParse(extracting()).success).toBe(true);
    expect(planProblems(extracting(), datasets)).toContain(
      "Step 1 on firms.csv (Extract) reads the text of firm, which is confidential, so it cannot be sent, and a token would hide the text it needs. Take firm out of the step, or take its confidential mark off.",
    );
    const tokens = extracting({
      aiSteps: {
        c1: {
          provider: "anthropic",
          model: "claude-haiku-5-5",
          columns: [{ columnId: "sector", send: "tokens" }],
        },
      },
    });
    expect(planProblems(tokens, datasets)).toContain(
      "Step 1 on firms.csv (Extract) reads the text of sector, which a token would hide. Send its values, or do not send it.",
    );
    const decider = extracting({
      aiSteps: {
        c1: {
          provider: "openrouter",
          model: "perplexity/pplx-decider-v1.3:free",
          columns: [{ columnId: "sector", send: "value" }],
        },
      },
    });
    expect(planProblems(decider, datasets)).toContain(
      "Step 1 on firms.csv (Extract) finds a field in each row, which Perplexity Decider V1.3 (free) cannot do: it only chooses among answers it is offered. Choose a model that writes its answer.",
    );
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

  const matchDatasets = [
    { id: "cases", name: "cases.csv", columns: ["party", "state"] },
    { id: "firms", name: "firms.csv", columns: ["name", "state", "code"] },
  ];

  /** Cases with a Bring over from firms paired by a name match that ends with an AI step. */
  function matching(
    choices?: Plan["runChoices"],
    options: { link?: boolean; marked?: boolean; ai?: boolean } = {},
  ): Plan {
    const { link = false, marked = false, ai = true } = options;
    const rule = {
      kind: "name_match" as const,
      normalize: null,
      confirmWith: null,
      nameMatch: {
        ...DEFAULT_NAME_MATCH,
        identifiers: [{ left: "state", right: "state" }],
        depth: { fuzzy: { ...DEFAULT_FUZZY, matchAt: null }, ai: ai ? DEFAULT_AI_MATCH : null },
      },
      window: null,
    };
    const dataset = (id: string) => ({
      id,
      status: "confirmed" as const,
      createdBy: "user" as const,
      name: null,
      origin: { kind: "dataset" as const, datasetId: id },
      steps: [],
    });
    return {
      ...emptyPlan(),
      cards: [
        {
          ...dataset("cases"),
          steps: [
            {
              id: "b1",
              status: "confirmed",
              createdBy: "user",
              tool: "bring_over",
              far: "firms",
              columns: ["code"],
              pairing: link
                ? { kind: "link", linkId: "l1" }
                : { kind: "columns", left: "party", right: "name", rule },
              multiple: "first",
              number: 3,
              color: 2,
              restored: [],
            },
          ],
        },
        dataset("firms"),
      ],
      links: link
        ? [
            {
              id: "l1",
              status: "confirmed",
              createdBy: "user",
              number: 4,
              color: 3,
              // Drawn from the far card, so the name match is turned about for the Bring over.
              left: { cardId: "firms", columnId: "name" },
              right: { cardId: "cases", columnId: "party" },
              rule: {
                ...rule,
                nameMatch: { ...rule.nameMatch, identifiers: [{ left: "state", right: "state" }] },
              },
              note: "",
            },
          ]
        : [],
      marks: marked
        ? [{ id: "m1", status: "confirmed", createdBy: "user", cardId: "cases", columnId: "party" }]
        : [],
      ...(choices === undefined ? {} : { runChoices: choices }),
    };
  }

  it("lists an AI name match with its names and its identifiers as evidence, from both cards", () => {
    const expected = {
      stepId: "b1",
      cardId: "cases",
      label: "Bring over 3 from firms.csv onto cases.csv (AI match)",
      comparesNames: true,
      columns: [
        { columnId: "near:party", name: "party", confidential: false, card: "cases.csv" },
        { columnId: "far:name", name: "name", confidential: false, card: "firms.csv" },
        {
          columnId: "near:state",
          name: "state",
          confidential: false,
          evidence: true,
          card: "cases.csv",
        },
        {
          columnId: "far:state",
          name: "state",
          confidential: false,
          evidence: true,
          card: "firms.csv",
        },
      ],
      match: { candidates: DEFAULT_FUZZY.candidates, identifiers: 1 },
    };
    expect(aiStepsOf(matching(), matchDatasets)).toEqual([expected]);
    expect(aiStepsOf(matching(undefined, { link: true }), matchDatasets)).toEqual([
      { ...expected, label: "Bring over 4 from firms.csv onto cases.csv (AI match)" },
    ]);
    expect(aiStepsOf(matching(undefined, { ai: false }), matchDatasets)).toEqual([]);
  });

  it("lets an AI name match run once its confidential names go as tokens", () => {
    expect(planProblems(planSchema.parse(matching()), matchDatasets)).toEqual([
      "Make an output file: nothing would be written.",
    ]);
    const marked = matching(undefined, { marked: true });
    expect(planProblems(marked, matchDatasets)).toContain(
      "Bring over 3 from firms.csv onto cases.csv (AI match) compares names in party, which is confidential, so their values cannot be sent. Choose to send it as tokens, which the AI can only compare for being equal, or match it by the rules alone.",
    );
    const tokens = matching(
      {
        aiSteps: {
          b1: {
            provider: "openrouter",
            model: "perplexity/pplx-decider-v1.3:free",
            columns: [{ columnId: "near:party", send: "tokens" }],
          },
        },
      },
      { marked: true },
    );
    expect(planProblems(tokens, matchDatasets).join(" ")).not.toContain("confidential");
  });

  it("does not ask for tokens for a confidential identifier, which is evidence, not a name", () => {
    const step: AiStepColumns = {
      ...comparing,
      columns: [{ columnId: "near:state", name: "state", confidential: true, evidence: true }],
    };
    expect(aiStepProblems([step], undefined)).toEqual([]);
  });

  it("offers the providers the AI keys page takes keys for", () => {
    expect([...RUN_PROVIDERS]).toEqual([...AI_PROVIDERS]);
  });
});
