import { describe, expect, it } from "vitest";
import { ruleProblems, takesSecondPair } from "./cards";
import { runResultSchema } from "./folder";
import {
  AI_MATCH_PROMPT_VERSION,
  DEFAULT_AI_MATCH,
  DEFAULT_FUZZY,
  DEFAULT_NAME_MATCH,
  DEFAULT_NORMALIZE,
  defaultLexical,
  defaultRule,
  emptyPlan,
  flipRule,
  guessNameKind,
  keptDecisions,
  type Link,
  matchDepth,
  newProposals,
  nextMatchSlot,
  orientedPairing,
  type Plan,
  planSchema,
  proposedCount,
  RULES_ONLY,
  withNewLexical,
} from "./plan";

function link(id: string, number: number, status: Link["status"] = "confirmed"): Link {
  return {
    id,
    status,
    createdBy: "user",
    number,
    color: (number - 1) % 8,
    left: { cardId: "cases", columnId: "gvkey" },
    right: { cardId: "firms", columnId: "gvkey" },
    rule: defaultRule("exact"),
    note: "",
  };
}

function withFile(plan: Plan, status: "proposed" | "confirmed" = "confirmed"): Plan {
  plan.outputs.push({
    id: "f1",
    status,
    createdBy: "user",
    fileName: "out",
    format: "csv",
    cardId: "cases",
    columns: [{ id: "o1", status, createdBy: "user", columnId: "case_id", name: null }],
    order: [],
  });
  return plan;
}

describe("planSchema", () => {
  it("accepts an empty plan, which has no main dataset and no file", () => {
    expect(planSchema.safeParse(emptyPlan()).success).toBe(true);
    expect(emptyPlan()).toEqual({ version: 2, cards: [], links: [], outputs: [], marks: [] });
  });

  it("refuses a file name that could leave the run's folder", () => {
    const plan = withFile(emptyPlan());
    const [file] = plan.outputs;
    if (file !== undefined) {
      file.fileName = "../escape";
    }
    expect(planSchema.safeParse(plan).success).toBe(false);
  });

  it("refuses a step whose tool it does not know", () => {
    const plan = emptyPlan();
    plan.cards.push({
      id: "cases",
      status: "confirmed",
      createdBy: "user",
      name: null,
      origin: { kind: "dataset", datasetId: "cases" },
      steps: [{ id: "s1", status: "confirmed", createdBy: "user", tool: "launch" } as never],
    });
    expect(planSchema.safeParse(plan).success).toBe(false);
  });

  it("refuses a Stack of fewer than two cards", () => {
    const plan = emptyPlan();
    plan.cards.push({
      id: "stacked",
      status: "confirmed",
      createdBy: "user",
      name: "both",
      origin: { kind: "stack", from: [{ cardId: "a", afterStep: null }] },
      steps: [],
    });
    expect(planSchema.safeParse(plan).success).toBe(false);
  });
});

describe("proposedCount and newProposals", () => {
  it("count proposed links, steps, derived cards, files and their columns, marks, and file names", () => {
    const plan = withFile(emptyPlan(), "proposed");
    plan.links.push(link("l1", 1, "proposed"), link("l2", 2));
    plan.cards.push({
      id: "cases",
      status: "confirmed",
      createdBy: "user",
      name: null,
      origin: { kind: "dataset", datasetId: "cases" },
      steps: [
        {
          id: "s1",
          status: "proposed",
          createdBy: "ai",
          tool: "sample",
          size: { kind: "rows", rows: 5 },
          seed: 1,
        },
      ],
    });
    plan.marks.push({
      id: "k1",
      status: "proposed",
      createdBy: "ai",
      cardId: "cases",
      columnId: null,
    });
    const [file] = plan.outputs;
    if (file !== undefined) {
      file.proposedFile = { status: "proposed", createdBy: "ai", fileName: "x", format: "xlsx" };
    }
    // The link, the step, the file, its column, the mark, and the file name.
    expect(proposedCount(plan)).toBe(6);
    expect(newProposals(emptyPlan(), plan)).toBe(6);
    expect(newProposals(plan, plan)).toBe(0);
  });
});

describe("nextMatchSlot", () => {
  it("numbers links and Bring overs from one sequence, colours in turn", () => {
    const plan = emptyPlan();
    expect(nextMatchSlot(plan)).toEqual({ number: 1, color: 0 });
    plan.links.push(link("l1", 8));
    expect(nextMatchSlot(plan)).toEqual({ number: 9, color: 0 });
    plan.cards.push({
      id: "cases",
      status: "confirmed",
      createdBy: "user",
      name: null,
      origin: { kind: "dataset", datasetId: "cases" },
      steps: [
        {
          id: "b1",
          status: "confirmed",
          createdBy: "user",
          tool: "bring_over",
          far: "firms",
          columns: ["name"],
          pairing: { kind: "columns", left: "gvkey", right: "gvkey", rule: defaultRule("exact") },
          multiple: "first",
          number: 12,
          color: 3,
          restored: [],
        },
      ],
    });
    expect(nextMatchSlot(plan)).toEqual({ number: 13, color: 4 });
  });
});

describe("a Bring over card", () => {
  it("keeps every partner, so a card made by a Bring over that keeps only some is refused", () => {
    const card = (multiple: string) => ({
      ...emptyPlan(),
      cards: [
        {
          id: "pairs",
          status: "confirmed",
          createdBy: "user",
          name: "pairs",
          origin: {
            kind: "bring_over",
            from: { cardId: "cases", afterStep: null },
            far: "firms",
            columns: ["name"],
            pairing: { kind: "columns", left: "gvkey", right: "gvkey", rule: defaultRule("exact") },
            multiple,
            number: 1,
            color: 0,
            restored: [],
          },
          steps: [],
        },
      ],
    });
    expect(planSchema.safeParse(card("all")).success).toBe(true);
    for (const multiple of ["first", "count", "list"]) {
      expect(planSchema.safeParse(card(multiple)).success).toBe(false);
    }
  });
});

describe("orientedPairing", () => {
  it("turns a link drawn the other way round, mirroring its window", () => {
    const plan = emptyPlan();
    const drawn = link("l1", 1);
    drawn.rule = {
      ...defaultRule("time_aware", { left: "filed", right: "start" }),
      window: {
        leftDate: "filed",
        rightDate: "start",
        daysBefore: 10,
        daysAfter: 30,
        includeEnds: true,
      },
    };
    plan.links.push(drawn);
    const seen = orientedPairing(plan, { kind: "link", linkId: "l1" }, "firms", "cases");
    expect(seen?.left).toBe("gvkey");
    expect(seen?.rule.window).toEqual({
      leftDate: "start",
      rightDate: "filed",
      daysBefore: 30,
      daysAfter: 10,
      includeEnds: true,
    });
    expect(flipRule(flipRule(drawn.rule))).toEqual(drawn.rule);
  });

  it("is null for a link that is gone or joins other cards", () => {
    const plan = emptyPlan();
    plan.links.push(link("l1", 1));
    expect(orientedPairing(plan, { kind: "link", linkId: "gone" }, "cases", "firms")).toBeNull();
    expect(orientedPairing(plan, { kind: "link", linkId: "l1" }, "cases", "sp500")).toBeNull();
  });
});

describe("where a name match keeps its decisions", () => {
  const withNameMatch = (nameMatch: unknown) => {
    const plan = emptyPlan();
    const drawn = link("l1", 1);
    plan.links.push(drawn);
    return {
      ...plan,
      links: [{ ...drawn, rule: { ...drawn.rule, kind: "name_match", nameMatch } }],
    };
  };

  it("reads a plan saved before the choice as keeping them in the run's folder", () => {
    const { keepDecisions: _kept, ...before } = DEFAULT_NAME_MATCH;
    const parsed = planSchema.parse(withNameMatch(before));
    const settings = parsed.links[0]?.rule.nameMatch;
    expect(settings).not.toHaveProperty("keepDecisions");
    expect(settings === null || settings === undefined ? null : keptDecisions(settings)).toBe(
      "run_folder",
    );
  });

  it("keeps either choice, refuses another, and keeps it when a link is turned about", () => {
    for (const keepDecisions of ["run_folder", "output"] as const) {
      const parsed = planSchema.parse(withNameMatch({ ...DEFAULT_NAME_MATCH, keepDecisions }));
      const rule = parsed.links[0]?.rule;
      expect(rule?.nameMatch?.keepDecisions).toBe(keepDecisions);
      expect(rule === undefined ? null : flipRule(rule).nameMatch?.keepDecisions).toBe(
        keepDecisions,
      );
    }
    const refused = withNameMatch({ ...DEFAULT_NAME_MATCH, keepDecisions: "columns" });
    expect(planSchema.safeParse(refused).success).toBe(false);
  });
});

describe("a name match's reviewed pairs", () => {
  const withNameMatch = (nameMatch: unknown) => {
    const plan = emptyPlan();
    const drawn = link("l1", 1);
    return {
      ...plan,
      links: [{ ...drawn, rule: { ...drawn.rule, kind: "name_match", nameMatch } }],
    };
  };
  const reviewed = {
    cardId: "checked",
    nearColumn: "ours",
    farColumn: "theirs",
    verdictColumn: "verdict",
  };

  it("reads a plan saved before them as having none", () => {
    const { reviewed: _none, ...before } = DEFAULT_NAME_MATCH;
    const settings = planSchema.parse(withNameMatch(before)).links[0]?.rule.nameMatch;
    expect(settings).not.toHaveProperty("reviewed");
    expect(DEFAULT_NAME_MATCH.reviewed).toBeNull();
  });

  it("takes a card with or without a verdict column, and refuses one without its names", () => {
    for (const pairs of [reviewed, { ...reviewed, verdictColumn: null }, null]) {
      const parsed = planSchema.parse(withNameMatch({ ...DEFAULT_NAME_MATCH, reviewed: pairs }));
      expect(parsed.links[0]?.rule.nameMatch?.reviewed).toEqual(pairs);
    }
    const { farColumn: _far, ...short } = reviewed;
    expect(
      planSchema.safeParse(withNameMatch({ ...DEFAULT_NAME_MATCH, reviewed: short })).success,
    ).toBe(false);
  });

  it("swaps the near and far names when a link is turned about", () => {
    const rule = planSchema.parse(withNameMatch({ ...DEFAULT_NAME_MATCH, reviewed })).links[0]
      ?.rule;
    expect(rule === undefined ? null : flipRule(rule).nameMatch?.reviewed).toEqual({
      ...reviewed,
      nearColumn: "theirs",
      farColumn: "ours",
    });
    expect(rule === undefined ? null : flipRule(flipRule(rule))).toEqual(rule);
  });
});

describe("how far a name match goes", () => {
  const withNameMatch = (nameMatch: unknown) => {
    const plan = emptyPlan();
    const drawn = link("l1", 1);
    return {
      ...plan,
      links: [{ ...drawn, rule: { ...drawn.rule, kind: "name_match", nameMatch } }],
    };
  };
  const ruleOf = (nameMatch: unknown) => {
    const rule = planSchema.parse(withNameMatch(nameMatch)).links[0]?.rule;
    if (rule === undefined) {
      throw new Error("no rule");
    }
    return rule;
  };

  it("reads a plan saved before depths as rules only", () => {
    const { depth: _none, ...before } = DEFAULT_NAME_MATCH;
    const settings = ruleOf(before).nameMatch;
    expect(settings).not.toHaveProperty("depth");
    expect(settings === null ? null : matchDepth(settings)).toEqual(RULES_ONLY);
    expect(DEFAULT_NAME_MATCH.depth).toEqual({ fuzzy: null, ai: null });
  });

  it("takes a second pair of columns on an exact match and a cleaned ID, and on no other kind", () => {
    const second = { left: "year", right: "fyear" };
    for (const kind of ["exact", "normalized_id"] as const) {
      const rule = { ...defaultRule(kind), confirmWith: second };
      expect(takesSecondPair(kind)).toBe(true);
      expect(ruleProblems(rule, "Link 1")).toEqual([]);
      expect(flipRule(rule).confirmWith).toEqual({ left: "fyear", right: "year" });
    }
    const dated = {
      ...defaultRule("time_aware", { left: "filed", right: "start" }),
      confirmWith: second,
    };
    expect(takesSecondPair("time_aware")).toBe(false);
    expect(takesSecondPair("name_match")).toBe(false);
    expect(ruleProblems(dated, "Link 1")).toEqual([
      "Link 1 checks a second pair of columns, which only an exact match or a cleaned ID does.",
    ]);
    expect(
      ruleProblems({ ...defaultRule("exact"), normalize: DEFAULT_NORMALIZE }, "Link 1"),
    ).toEqual(["Link 1 is exact, so it cannot clean keys."]);
  });

  it("takes fuzzy matching on raw or cleaned names, and keeps it when a link is turned about", () => {
    for (const fuzzy of [
      DEFAULT_FUZZY,
      { on: "raw", candidates: 1, matchAt: 0 },
      { on: "cleaned", candidates: 10, matchAt: 1 },
    ]) {
      const rule = ruleOf({ ...DEFAULT_NAME_MATCH, depth: { fuzzy, ai: null } });
      expect(rule.nameMatch?.depth?.fuzzy).toEqual(fuzzy);
      expect(flipRule(rule).nameMatch?.depth).toEqual(rule.nameMatch?.depth);
      expect(ruleProblems(rule, "Link 1")).toEqual([]);
    }
  });

  it("refuses candidates or a similarity out of range, and an AI step without its prompt", () => {
    for (const fuzzy of [
      { ...DEFAULT_FUZZY, candidates: 0 },
      { ...DEFAULT_FUZZY, candidates: 11 },
      { ...DEFAULT_FUZZY, candidates: 2.5 },
      { ...DEFAULT_FUZZY, matchAt: 1.1 },
      { ...DEFAULT_FUZZY, matchAt: -0.1 },
      { ...DEFAULT_FUZZY, on: "both" },
    ]) {
      const refused = withNameMatch({ ...DEFAULT_NAME_MATCH, depth: { fuzzy, ai: null } });
      expect(planSchema.safeParse(refused).success).toBe(false);
    }
    const withAi = withNameMatch({
      ...DEFAULT_NAME_MATCH,
      depth: { fuzzy: DEFAULT_FUZZY, ai: {} },
    });
    expect(planSchema.safeParse(withAi).success).toBe(false);
  });

  it("takes an AI step after fuzzy matching that only finds candidates", () => {
    expect(DEFAULT_AI_MATCH).toEqual({ promptVersion: AI_MATCH_PROMPT_VERSION });
    const rule = ruleOf({
      ...DEFAULT_NAME_MATCH,
      depth: { fuzzy: { ...DEFAULT_FUZZY, matchAt: null }, ai: DEFAULT_AI_MATCH },
    });
    expect(rule.nameMatch?.depth?.ai).toEqual(DEFAULT_AI_MATCH);
    expect(flipRule(rule).nameMatch?.depth).toEqual(rule.nameMatch?.depth);
    expect(ruleProblems(rule, "Link 1")).toEqual([]);
  });

  it("says fuzzy matching makes no match of its own before an AI step", () => {
    const fuzzyFirst = ruleOf({
      ...DEFAULT_NAME_MATCH,
      depth: { fuzzy: { ...DEFAULT_FUZZY, matchAt: 0.95 }, ai: DEFAULT_AI_MATCH },
    });
    expect(ruleProblems(fuzzyFirst, "Link 1")).toEqual([
      "Link 1 has an AI step, which decides every row the rules left, so its fuzzy step only finds close names and takes no similarity to match at.",
    ]);
  });

  it("says an AI step needs fuzzy matching, and a prompt this version knows", () => {
    const alone = ruleOf({ ...DEFAULT_NAME_MATCH, depth: { fuzzy: null, ai: DEFAULT_AI_MATCH } });
    expect(ruleProblems(alone, "Link 1")).toEqual([
      "Link 1 has an AI step, which chooses among close names, so it needs fuzzy matching to find them.",
    ]);
    const newer = ruleOf({
      ...DEFAULT_NAME_MATCH,
      depth: { fuzzy: { ...DEFAULT_FUZZY, matchAt: null }, ai: { promptVersion: "99" } },
    });
    expect(ruleProblems(newer, "Link 1")).toEqual([
      "Link 1 asks the AI with a prompt this version of Crosswalk does not know. Choose the AI step again.",
    ]);
  });

  it("says a fuzzy step needs its similarity without an AI step, and names to compare", () => {
    const candidatesOnly = ruleOf({
      ...DEFAULT_NAME_MATCH,
      depth: { fuzzy: { ...DEFAULT_FUZZY, matchAt: null }, ai: null },
    });
    expect(ruleProblems(candidatesOnly, "Link 1")).toEqual([
      "Link 1 finds close names for an AI step it does not have, so it needs the similarity to match at.",
    ]);
    const byIdentifiers = ruleOf({
      ...DEFAULT_NAME_MATCH,
      identifiers: [{ left: "a", right: "b" }],
      identifierMode: "identifiers_only",
      depth: { fuzzy: DEFAULT_FUZZY, ai: null },
    });
    expect(ruleProblems(byIdentifiers, "Link 1")).toEqual([
      "Link 1 pairs by identifiers only, so it cannot compare names for close ones.",
    ]);
  });

  // The lexical matching plan: close names are scored by a lexical stage whose plan fields carry a
  // version, a kind of names asked with Crosswalk's guess filled in, and a switch
  // and a weight for each scorer; a plan saved before them keeps today's score.
  describe("the lexical stage's plan fields", () => {
    it("takes a stage with its kind and scorers, and a fuzzy step saved before it", () => {
      const { lexical: _none, ...older } = DEFAULT_FUZZY;
      for (const fuzzy of [
        DEFAULT_FUZZY,
        older,
        { ...DEFAULT_FUZZY, lexical: null },
        {
          ...DEFAULT_FUZZY,
          lexical: {
            ...DEFAULT_FUZZY.lexical,
            kind: "drugs",
            scorers: { ...DEFAULT_FUZZY.lexical?.scorers, typos: { on: false, weight: 0 } },
          },
        },
      ]) {
        const rule = ruleOf({ ...DEFAULT_NAME_MATCH, depth: { fuzzy, ai: null } });
        expect(rule.nameMatch?.depth?.fuzzy).toEqual(fuzzy);
        expect(ruleProblems(rule, "Link 1")).toEqual([]);
      }
    });

    it("refuses an unknown kind, a missing scorer, or a weight out of range", () => {
      const lexical = DEFAULT_FUZZY.lexical;
      const scorers = lexical?.scorers;
      const { typos: _gone, ...fourScorers } = scorers ?? {};
      for (const changed of [
        { ...lexical, kind: "ships" },
        { ...lexical, scorers: fourScorers },
        { ...lexical, scorers: { ...scorers, initials: { on: true, weight: 1.2 } } },
        { ...lexical, scorers: { ...scorers, initials: { on: true, weight: -0.1 } } },
        { ...lexical, version: "" },
      ]) {
        const refused = withNameMatch({
          ...DEFAULT_NAME_MATCH,
          depth: { fuzzy: { ...DEFAULT_FUZZY, lexical: changed }, ai: null },
        });
        expect(planSchema.safeParse(refused).success).toBe(false);
      }
    });

    it("says a stage version this Crosswalk does not know must be chosen again", () => {
      const newer = ruleOf({
        ...DEFAULT_NAME_MATCH,
        depth: {
          fuzzy: {
            ...DEFAULT_FUZZY,
            lexical: { ...defaultLexical(), version: "99" },
          },
          ai: null,
        },
      });
      expect(ruleProblems(newer, "Link 1")).toEqual([
        "Link 1 scores close names in a way this version of Crosswalk does not know. Choose close names again.",
      ]);
    });

    it("gives a newly proposed name match the stage, and leaves every other rule as it is", () => {
      const { lexical: _none, ...older } = DEFAULT_FUZZY;
      const proposed = ruleOf({ ...DEFAULT_NAME_MATCH, depth: { fuzzy: older, ai: null } });
      expect(
        withNewLexical(proposed, ["employer", "firm_name"]).nameMatch?.depth?.fuzzy?.lexical,
      ).toEqual(defaultLexical("organizations"));
      for (const kept of [
        ruleOf(DEFAULT_NAME_MATCH),
        ruleOf({ ...DEFAULT_NAME_MATCH, depth: { fuzzy: DEFAULT_FUZZY, ai: null } }),
        ruleOf({ ...DEFAULT_NAME_MATCH, depth: { fuzzy: { ...older, lexical: null }, ai: null } }),
      ]) {
        expect(withNewLexical(kept, ["employer", "firm_name"])).toEqual(kept);
      }
    });

    it("guesses the kind of names from the two columns' names", () => {
      expect(guessNameKind(["member_name", "candidate_name"])).toBe("people");
      expect(guessNameKind(["firm_name", "conm"])).toBe("organizations");
      expect(guessNameKind(["drugName", "generic"])).toBe("drugs");
      expect(guessNameKind(["county", "NAME"])).toBe("places");
      expect(guessNameKind(["employer", "name"])).toBe("organizations");
      expect(guessNameKind(["name", "label"])).toBe("other");
      // The kind more of the words say wins.
      expect(guessNameKind(["company_city", "company"])).toBe("organizations");
    });
  });
});

describe("runResultSchema", () => {
  const result = {
    files: [],
    bringOvers: [],
    rowsAfter: [],
    seconds: 0.1,
    folder: null,
  };

  it("reads a result made before name match decisions as having none", () => {
    expect(runResultSchema.parse(result).decisions).toEqual([]);
  });

  it("takes each name match's counts by source, and refuses a count that is not one", () => {
    const decided = {
      stepId: "b1",
      cardId: "cases",
      bySource: { exact: 2, cleaned: 5, identifier: 0, reviewed: 3, fuzzy: 4, ai: 6, none: 1 },
    };
    expect(runResultSchema.parse({ ...result, decisions: [decided] }).decisions).toEqual([decided]);
    const negative = { ...decided, bySource: { ...decided.bySource, none: -1 } };
    expect(runResultSchema.safeParse({ ...result, decisions: [negative] }).success).toBe(false);
    const { none: _none, ...short } = decided.bySource;
    expect(
      runResultSchema.safeParse({ ...result, decisions: [{ ...decided, bySource: short }] })
        .success,
    ).toBe(false);
  });

  it("reads counts made before reviewed pairs as none decided by them", () => {
    const { reviewed: _reviewed, ...before } = {
      exact: 1,
      cleaned: 0,
      identifier: 0,
      reviewed: 0,
      none: 2,
    };
    const parsed = runResultSchema.parse({
      ...result,
      decisions: [{ stepId: "b1", cardId: "cases", bySource: before }],
    });
    expect(parsed.decisions[0]?.bySource.reviewed).toBe(0);
    expect(parsed.decisions[0]?.bySource.fuzzy).toBe(0);
    expect(parsed.decisions[0]?.bySource.ai).toBe(0);
    expect(parsed.aiMatches).toEqual([]);
  });

  it("takes what each AI name match asked, in counts and money only", () => {
    const asked = {
      stepId: "b1",
      cardId: "cases",
      provider: "openrouter",
      model: "perplexity/pplx-decider-v1.3:free",
      questions: 12,
      asked: 10,
      cached: 2,
      inputTokens: 5000,
      outputTokens: 0,
      cost: null,
      estimated: false,
    };
    expect(runResultSchema.parse({ ...result, aiMatches: [asked] }).aiMatches).toEqual([asked]);
    expect(
      runResultSchema.safeParse({ ...result, aiMatches: [{ ...asked, cost: -1 }] }).success,
    ).toBe(false);
  });
});
