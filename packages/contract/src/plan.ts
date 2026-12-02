import { z } from "zod";

/**
 * The Plan: every file a canvas makes, as cards shaped by steps.
 *
 * The canvas draws it, the chat edits it, the command saves it in the
 * canvas's folder, and the command compiles it into a script with tested
 * templates. It says what each file is, never how to build it, and it never
 * holds a cell value. What it means, step by step, is packages/contract/PLAN.md.
 *
 * - A card starts from a dataset, or is a derived card made from other cards
 *   by a tool that changes what one row is. A dataset's card has the
 *   dataset's id, and it is in `cards` only once something is added to it,
 *   so a dataset sent onto the canvas has a card without a change to the Plan.
 * - Each card holds its steps in order.
 * - Columns are named by an id that is stable within their card: a
 *   dataset's column by its name in the file, and a column a step or a
 *   derived card made by the id of what made it.
 * - Links say two columns identify the same thing. They change no rows.
 * - Output files are made from one card each.
 */

export const PLAN_VERSION = 2;

/** Links and Bring overs take their colour from this many slots, in turn. */
export const MATCH_COLOR_COUNT = 8;

export const MATCH_KINDS = ["exact", "normalized_id", "name_match", "time_aware"] as const;
export type MatchKind = (typeof MATCH_KINDS)[number];

export const PART_STATUSES = ["proposed", "confirmed"] as const;
export type PartStatus = (typeof PART_STATUSES)[number];

export const AUTHORS = ["user", "ai"] as const;
export type Author = (typeof AUTHORS)[number];

export const OUTPUT_FORMATS = ["csv", "xlsx", "dta"] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

/** The tools whose step sits on a card and keeps its rows, or only removes some. */
export const STEP_TOOLS = [
  "clean",
  "formula",
  "bring_over",
  "classify",
  "extract",
  "keep",
  "dedupe",
  "sample",
] as const;
export type StepTool = (typeof STEP_TOOLS)[number];

/** The tools that change what one row is, so they make a derived card. */
export const DERIVED_TOOLS = ["split", "count", "spread", "stack", "bring_over"] as const;
export type DerivedTool = (typeof DERIVED_TOOLS)[number];

export const SEVERAL_PARTNERS = ["first", "all", "count", "list"] as const;
/** The answers a link can hold: the two that keep a row a row. */
export const LINK_SEVERAL = ["first", "list"] as const;
export type SeveralPartners = (typeof SEVERAL_PARTNERS)[number];

export const IDENTIFIER_MODES = [
  "name_no_conflict",
  "all_agree",
  "any_agrees",
  "identifiers_only",
] as const;
export type IdentifierMode = (typeof IDENTIFIER_MODES)[number];

/**
 * Where a name match keeps each near row's decision: only in the run's
 * folder, or there and also as two columns on the near card, the match
 * source and the reason.
 */
export const KEEP_DECISIONS = ["run_folder", "output"] as const;
export type KeepDecisions = (typeof KEEP_DECISIONS)[number];

/** Which names a fuzzy step compares: as written and trimmed, or cleaned as the match cleans them. */
export const FUZZY_ON = ["raw", "cleaned"] as const;
export type FuzzyOn = (typeof FUZZY_ON)[number];

export const SUMMARY_KINDS = ["rows", "distinct", "sum", "mean", "min", "max"] as const;
export type SummaryKind = (typeof SUMMARY_KINDS)[number];

const id = z.string().min(1).max(64);
/** A column's id within its card: a dataset column's name, or the id of what made it. */
const columnId = z.string().min(1).max(600);
const columnName = z.string().min(1).max(200);
const note = z.string().max(2000);
const formula = z.string().min(1).max(4000);

/** Who made a part of the plan, and whether the user has accepted it. */
const part = {
  id,
  status: z.enum(PART_STATUSES),
  createdBy: z.enum(AUTHORS),
};

export const cardColumnRefSchema = z.object({ cardId: id, columnId });
export type CardColumnRef = z.infer<typeof cardColumnRefSchema>;

/**
 * How a key is cleaned before it is compared, in this order: trim, strip
 * punctuation, change case, pad with zeros.
 */
export const normalizeSchema = z.object({
  trim: z.boolean(),
  /** Remove everything that is not a letter or a digit. */
  stripPunctuation: z.boolean(),
  case: z.enum(["upper", "lower", "keep"]),
  /** Left-pad with zeros to this many characters, or null to leave as is. */
  padZerosTo: z.number().int().min(1).max(64).nullable(),
});
export type Normalize = z.infer<typeof normalizeSchema>;

/** Two columns, one on each side of a match: left is a link's left card, or a Bring over's near card. */
const pairOfColumns = z.object({ left: columnId, right: columnId });

/**
 * A card of pairs the user has already checked, applied before any rule:
 * each row says a near name is the far name, or is never it. `nearColumn`
 * holds names like the near card's, a link's left card or a Bring over's
 * near card, and `farColumn` names like the far card's.
 */
export const reviewedPairsSchema = z.object({
  cardId: id,
  nearColumn: columnId,
  farColumn: columnId,
  /**
   * "same", "yes", "true", or "1", or "never", "no", "false", or "0", read
   * ignoring case. Null, or a blank cell, means "same".
   */
  verdictColumn: columnId.nullable(),
});
export type ReviewedPairs = z.infer<typeof reviewedPairsSchema>;

/**
 * The version of the lexical matching stage, as the runtime scores it. A plan
 * names the version it was made with, so a changed stage is never used on a
 * plan that was measured with the old one.
 */
export const LEXICAL_VERSION = "1";

/**
 * What kind of names a name match compares, which says how the lexical stage
 * standardizes them: a person's "Last, First", a company's legal form, a
 * drug's salt and dose, a place's County. "other" uses the rules shared by all.
 */
export const NAME_KINDS = ["people", "organizations", "drugs", "places", "other"] as const;
export type NameKind = (typeof NAME_KINDS)[number];

/**
 * The lexical stage's scorers a person can turn off or weigh, in the order
 * the settings list them. Each gives credit to two words that agree only
 * through it: an accent or another script, another word order, an initial,
 * a nickname, or a typo.
 */
export const SCORERS = ["accents", "wordOrder", "initials", "nicknames", "typos"] as const;
export type ScorerName = (typeof SCORERS)[number];

/** A scorer's switch, and its weight: the credit, from 0 to 1, of two words it makes agree. */
export const scorerSchema = z.object({
  on: z.boolean(),
  weight: z.number().min(0).max(1),
});
export type Scorer = z.infer<typeof scorerSchema>;

/** The lexical matching stage of a close-name step: its version, the kind of names, and its scorers. */
export const lexicalSchema = z.object({
  version: z.string().min(1).max(20),
  kind: z.enum(NAME_KINDS),
  scorers: z.object({
    accents: scorerSchema,
    wordOrder: scorerSchema,
    initials: scorerSchema,
    nicknames: scorerSchema,
    typos: scorerSchema,
  }),
});
export type Lexical = z.infer<typeof lexicalSchema>;

/**
 * Each scorer as it is first offered, on, with the weight the stage was
 * measured with. Accents and word order count in full; an initial, a
 * nickname, and a typo count a little less than the same word.
 */
export const DEFAULT_SCORERS: Lexical["scorers"] = {
  accents: { on: true, weight: 1 },
  wordOrder: { on: true, weight: 1 },
  initials: { on: true, weight: 0.9 },
  nicknames: { on: true, weight: 0.95 },
  typos: { on: true, weight: 0.92 },
};

/** The lexical stage as it is first offered, for names of a kind. */
export function defaultLexical(kind: NameKind = "other"): Lexical {
  return { version: LEXICAL_VERSION, kind, scorers: DEFAULT_SCORERS };
}

const words = (text: string): string[] => text.split(" ");

/**
 * The words of a column's name that say what kind of names it holds, by kind,
 * in the order the kinds are tried when two say different things.
 */
const KIND_WORDS: [NameKind, readonly string[]][] = [
  ["drugs", words("drug drugs generic medication medicine ingredient rxnorm substance")],
  [
    "places",
    words(
      "country countries county counties city cities place places municipality town " +
        "region province district parish borough nation territory location",
    ),
  ],
  [
    "people",
    words(
      "person people member members candidate author inventor judge attorney lawyer " +
        "senator legislator politician ceo director executive officer employee patient " +
        "student physician doctor surname firstname lastname fullname first last given " +
        "respondent",
    ),
  ],
  [
    "organizations",
    words(
      "company companies firm firms org organization organisation employer " +
        "institution university college school agency department bank issuer assignee " +
        "corp corporation business conm comnam lender vendor supplier hospital insurer " +
        "fund subsidiary parent",
    ),
  ],
];

/**
 * Crosswalk's guess at what kind of names two columns hold, from their names
 * alone, never a cell: the kind whose words the names use most, the first in
 * KIND_WORDS on a tie, or "other" when no name says.
 */
export function guessNameKind(columnNames: readonly string[]): NameKind {
  const used = columnNames.flatMap((name) =>
    name
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word !== ""),
  );
  let best: NameKind = "other";
  let most = 0;
  for (const [kind, known] of KIND_WORDS) {
    const count = used.filter((word) => known.includes(word)).length;
    if (count > most) {
      best = kind;
      most = count;
    }
  }
  return best;
}

/**
 * A fuzzy step: the rows the rules left with no match get the far names
 * closest to theirs, `candidates` of them, compared on raw or cleaned names.
 * With no AI step, `matchAt` must be set: the closest name at least that
 * similar, from 0 to 1, is a match, unless another is just as close. With an
 * AI step, `matchAt` must be null: the fuzzy step only finds candidates, and
 * the AI decides every row the rules left.
 */
export const fuzzySchema = z.object({
  on: z.enum(FUZZY_ON),
  candidates: z.number().int().min(1).max(10),
  matchAt: z.number().min(0).max(1).nullable(),
  /**
   * How close names are scored and found. Left out or null, as in a plan
   * saved before it, by today's one score, the Sorensen-Dice similarity of
   * the names' three-letter pieces, so a saved canvas keeps its decisions.
   */
  lexical: lexicalSchema.nullable().optional(),
});
export type Fuzzy = z.infer<typeof fuzzySchema>;

/**
 * The version of the AI matcher's fixed prompt, as the runtime asks it. A
 * plan names the version it was made with, so a new prompt is never used
 * on a plan that was estimated with the old one.
 */
export const AI_MATCH_PROMPT_VERSION = "1";

/**
 * The version of the instructions writer: the prompt that turns a link's note
 * into a matcher's instructions. Written instructions name the version that
 * wrote them, and it joins the matcher's cache key whenever they are sent.
 */
export const MATCH_WRITER_VERSION = "1";

/**
 * Who reads written instructions, which decides how they are written: a
 * System 1 model decides fast from a short, concrete definition, and a
 * smarter model can follow a fuller one with its exceptions.
 */
export const MATCH_AUDIENCES = ["system1", "smarter"] as const;
export type MatchAudience = (typeof MATCH_AUDIENCES)[number];

/** The audience a matcher of this tier is written for. */
export function audienceOfTier(tier: string): MatchAudience {
  return tier === "system1" ? "system1" : "smarter";
}

/** The key a matcher's written instructions are kept under. */
export function matcherKey(provider: string, model: string): string {
  return `${provider}/${model}`;
}

/**
 * What a model wrote from a link's note to define "the same" for one matcher.
 * `note` is the note it was written from, so an edited note is seen to have
 * left the instructions out of date.
 */
export const writtenMatchSchema = z.object({
  writerVersion: z.string().min(1).max(20),
  /** The model that wrote them. */
  model: z.string().min(1).max(100),
  audience: z.enum(MATCH_AUDIENCES),
  note,
  sameWhen: z.string().min(1).max(400),
  notSame: z.array(z.string().min(1).max(200)).max(5),
  identifiers: z.string().max(400),
  unsure: z.string().max(300),
});
export type WrittenMatch = z.infer<typeof writtenMatchSchema>;

/**
 * An AI step at the end of a name match: the model chooses among the close
 * names the fuzzy step found, for the rows still without a partner. The
 * model, and what each column sends, are the Bring over's run choices
 * (`runChoices.aiSteps`, by the Bring over's id), not part of the match.
 */
export const aiMatchSchema = z.object({
  promptVersion: z.string().min(1).max(20),
  /**
   * Instructions written from the link's note, one for each matcher that
   * will read them (by `matcherKey`). Left out in a plan saved before they
   * existed, which keeps sending the note as written.
   */
  written: z.record(z.string().min(1).max(200), writtenMatchSchema).optional(),
});
export type AiMatch = z.infer<typeof aiMatchSchema>;

/**
 * How far a name match goes after its rules: no further (`fuzzy` null), a
 * fuzzy step, or a fuzzy step and then an AI step (`ai`), which chooses
 * among the fuzzy step's candidates and so needs one.
 */
export const depthSchema = z.object({
  fuzzy: fuzzySchema.nullable(),
  ai: aiMatchSchema.nullable(),
});
export type Depth = z.infer<typeof depthSchema>;

/** An AI step as it is first offered, with the prompt this version asks. */
export const DEFAULT_AI_MATCH: AiMatch = { promptVersion: AI_MATCH_PROMPT_VERSION };

/** A name match by its rules only, as a plan saved before depths means. */
export const RULES_ONLY: Depth = { fuzzy: null, ai: null };

/**
 * A fuzzy step as it is first offered: on cleaned names, five candidates,
 * matching at 0.9, and scored by the lexical stage for names of no kind in
 * particular. The settings fill in the kind they guess from the columns.
 */
export const DEFAULT_FUZZY: Fuzzy = {
  on: "cleaned",
  candidates: 5,
  matchAt: 0.9,
  lexical: defaultLexical(),
};

/**
 * The versions of the fixed prompts Classify and Extract ask, as the runtime
 * asks them. A step names the version it was made with, so a new prompt is
 * never used on a step that was estimated with the old one.
 */
export const CLASSIFY_PROMPT_VERSION = "1";
export const EXTRACT_PROMPT_VERSION = "1";

/** The categories Classify adds when the person allows them, for rows it cannot tell and rows that fit none. */
export const UNSURE_CATEGORY = "Unsure";
export const OTHER_CATEGORY = "Other";

/** What an Extract step writes: text, a number, or a date written YYYY-MM-DD, each blank when absent. */
export const VALUE_TYPES = ["text", "number", "date"] as const;
export type ValueType = (typeof VALUE_TYPES)[number];

/** The name match settings, rules only in v2. */
export const nameMatchSchema = z.object({
  /** Names are compared as read, trimmed, with no further cleaning. */
  expectExact: z.boolean(),
  /** The cleanings applied to both names when exact matches are not expected. */
  clean: z.object({
    case: z.boolean(),
    punctuation: z.boolean(),
    legalSuffixes: z.boolean(),
    spaces: z.boolean(),
  }),
  /** Other identifiers in both cards that can confirm a match, such as state, ticker, or CUSIP. */
  identifiers: z.array(pairOfColumns).max(10),
  identifierMode: z.enum(IDENTIFIER_MODES),
  /** Where each row's match decision is kept. Left out, as in a plan saved before it, it is "run_folder". */
  keepDecisions: z.enum(KEEP_DECISIONS).optional(),
  /** Pairs the user already trusts, applied first. Left out, as in a plan saved before it, there are none. */
  reviewed: reviewedPairsSchema.nullable().optional(),
  /** How far matching goes after the rules. Left out, as in a plan saved before it, rules only. */
  depth: depthSchema.optional(),
});
export type NameMatch = z.infer<typeof nameMatchSchema>;

/** A time-aware match: the right date falls within a window around the left date. */
export const windowSchema = z.object({
  leftDate: columnId,
  rightDate: columnId,
  /** How many days before the left date the window opens. */
  daysBefore: z.number().int().min(0).max(100_000),
  /** How many days after the left date the window closes. */
  daysAfter: z.number().int().min(0).max(100_000),
  /** Whether a date on either end of the window is inside it. */
  includeEnds: z.boolean(),
});
export type MatchWindow = z.infer<typeof windowSchema>;

/**
 * How two key cells agree. The columns it names are on the two sides of the
 * link or Bring over it belongs to: `left` on the left card, `right` on the right.
 */
export const matchRuleSchema = z.object({
  kind: z.enum(MATCH_KINDS),
  /** For normalized_id, and optionally for time_aware keys. Null otherwise. */
  normalize: normalizeSchema.nullable(),
  /** For normalized_id: a second pair of columns that must agree too. Null for none. */
  confirmWith: pairOfColumns.nullable(),
  /** For name_match only. */
  nameMatch: nameMatchSchema.nullable(),
  /** For time_aware only. */
  window: windowSchema.nullable(),
});
export type MatchRule = z.infer<typeof matchRuleSchema>;

/**
 * A match rule as it is newly proposed: a name match whose fuzzy step has no
 * `lexical` gets the lexical stage, its kind guessed from the two key columns'
 * names, as the settings give a new close-name step. Only for new rules: a
 * saved step without `lexical` keeps scoring by spelling alone.
 */
export function withNewLexical(rule: MatchRule, keyNames: readonly string[]): MatchRule {
  const depth = rule.nameMatch?.depth;
  if (!rule.nameMatch || !depth?.fuzzy || depth.fuzzy.lexical !== undefined) {
    return rule;
  }
  const fuzzy = { ...depth.fuzzy, lexical: defaultLexical(guessNameKind(keyNames)) };
  return { ...rule, nameMatch: { ...rule.nameMatch, depth: { ...depth, fuzzy } } };
}

export const linkSchema = z.object({
  ...part,
  /** Shown on the line and on every column brought over through it. Starts at 1. */
  number: z.number().int().min(1).max(999),
  /** Index into the match palette, 0 to MATCH_COLOR_COUNT - 1. */
  color: z
    .number()
    .int()
    .min(0)
    .max(MATCH_COLOR_COUNT - 1),
  left: cardColumnRefSchema,
  right: cardColumnRefSchema,
  rule: matchRuleSchema,
  /**
   * What comes over when a left-card row has more than one partner through
   * this link: the first, or all in one cell. Null or absent until answered.
   * The runtime does not read it. Only first and list Bring overs through the
   * link onto its left card follow it, as their own `multiple`; a counting or
   * every-partner Bring over, or one onto the right card, keeps its own.
   */
  several: z.enum(LINK_SEVERAL).nullable().optional(),
  /** The user's words about what makes this match tricky. Shown, never executed. */
  note,
});
export type Link = z.infer<typeof linkSchema>;

/** How a Bring over pairs the rows of the two cards, chosen by the user every time. */
export const pairingSchema = z.discriminatedUnion("kind", [
  /** Through a link already drawn between the two cards, with its kind and settings. */
  z.object({ kind: z.literal("link"), linkId: id }),
  /** By its own rule: `left` is the near card's key, `right` the far card's. */
  z.object({ kind: z.literal("columns"), left: columnId, right: columnId, rule: matchRuleSchema }),
]);
export type Pairing = z.infer<typeof pairingSchema>;

/** What a Bring over brings: the settings both its step and its derived card have. */
export const bringSettingsSchema = z.object({
  /** The card the columns come from, as it stands after all its steps. */
  far: id,
  /** The far card's columns brought over, in order. */
  columns: z.array(columnId).min(1).max(500),
  pairing: pairingSchema,
  multiple: z.enum(SEVERAL_PARTNERS),
  /**
   * A number and colour of its own, for a Bring over that pairs by its own
   * rule; one paired through a link wears the link's.
   */
  number: z.number().int().min(1).max(999),
  color: z
    .number()
    .int()
    .min(0)
    .max(MATCH_COLOR_COUNT - 1),
});
export type BringSettings = z.infer<typeof bringSettingsSchema>;

export const cleanOpsSchema = z.object({
  trim: z.boolean(),
  case: z.enum(["upper", "lower"]).nullable(),
  padZerosTo: z.number().int().min(1).max(64).nullable(),
  stripPunctuation: z.boolean(),
  stripLegalSuffixes: z.boolean(),
  /** Case, punctuation, legal suffixes, and extra spaces, as the name match cleans names. */
  standardizeNames: z.boolean(),
  /** Read the text as a date with this pattern, written as YYYY-MM-DD, or blank when it does not fit. */
  parseDate: z.string().min(1).max(40).nullable(),
  takeYear: z.boolean(),
  /** The new column's name, or null to keep the old column's. */
  rename: columnName.nullable(),
});
export type CleanOps = z.infer<typeof cleanOpsSchema>;

export const keepRuleSchema = z.discriminatedUnion("kind", [
  /** Keeps a row when the formula is true. */
  z.object({ kind: z.literal("where"), expression: formula }),
  /** Keeps a row when its column's value appears among another card's column. */
  z.object({
    kind: z.literal("in_card"),
    column: columnId,
    other: cardColumnRefSchema,
    negate: z.boolean(),
  }),
]);
export type KeepRule = z.infer<typeof keepRuleSchema>;

const sampleSizeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("rows"), rows: z.number().int().min(0).max(2_147_483_647) }),
  z.object({ kind: z.literal("share"), share: z.number().min(0).max(1) }),
]);

const seed = z.number().int().min(0).max(2_147_483_647);

/**
 * The old columns a step that replaces columns keeps, by their ids: each
 * comes back under its own name, and the new column takes a suffixed name.
 */
const restored = z.array(columnId).max(500);

/**
 * What Classify and Extract share: the new column's name, the columns each
 * row is read from, the person's note, which is the one part of the fixed
 * prompt they write, where each row's confidence and reason are kept, as a
 * name match keeps its decisions, and the version of the prompt.
 */
const aiRowStep = {
  name: columnName,
  columns: z.array(columnId).min(1).max(100),
  note,
  keepDecisions: z.enum(KEEP_DECISIONS),
  promptVersion: z.string().min(1).max(20),
};

export const stepSchema = z.discriminatedUnion("tool", [
  z.object({ ...part, tool: z.literal("clean"), column: columnId, ops: cleanOpsSchema, restored }),
  z.object({ ...part, tool: z.literal("formula"), name: columnName, expression: formula }),
  z.object({
    ...part,
    tool: z.literal("bring_over"),
    ...bringSettingsSchema.shape,
    restored,
  }),
  z.object({
    ...part,
    tool: z.literal("classify"),
    ...aiRowStep,
    /** The person's categories, in the order the prompt offers them. */
    categories: z.array(z.string().min(1).max(200)).min(1).max(100),
    /** Whether the AI may answer "Unsure" when the row does not show enough to tell. */
    allowUnsure: z.boolean(),
    /** Whether the AI may answer "Other" when the row fits none of the categories. */
    allowOther: z.boolean(),
  }),
  z.object({
    ...part,
    tool: z.literal("extract"),
    ...aiRowStep,
    /** The field to find in each row, in the person's words, such as "the judge's name". */
    field: z.string().min(1).max(500),
    valueType: z.enum(VALUE_TYPES),
  }),
  z.object({ ...part, tool: z.literal("keep"), rule: keepRuleSchema }),
  z.object({ ...part, tool: z.literal("dedupe"), columns: z.array(columnId).min(1).max(5000) }),
  z.object({ ...part, tool: z.literal("sample"), size: sampleSizeSchema, seed }),
]);
export type Step = z.infer<typeof stepSchema>;
export type StepOf<T extends StepTool> = Extract<Step, { tool: T }>;

/** The steps that ask an AI about each row of their card, one at a time. */
export const AI_ROW_TOOLS = ["classify", "extract"] as const satisfies readonly StepTool[];
export type AiRowTool = (typeof AI_ROW_TOOLS)[number];
export type AiRowStep = StepOf<AiRowTool>;

export function isAiRowStep(step: Step): step is AiRowStep {
  return step.tool === "classify" || step.tool === "extract";
}

/** Where a derived card starts: a card as it stood just after one of its steps, or before any with null. */
export const startSchema = z.object({ cardId: id, afterStep: id.nullable() });
export type Start = z.infer<typeof startSchema>;

export const summarySchema = z.object({
  id,
  kind: z.enum(SUMMARY_KINDS),
  /** The column summarised; null for a count of rows. */
  column: columnId.nullable(),
  name: columnName,
});
export type Summary = z.infer<typeof summarySchema>;

export const originSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("dataset"), datasetId: id }),
  z.object({
    kind: z.literal("split"),
    from: startSchema,
    column: columnId,
    /** Other per-value columns split with it, slot by slot. */
    alongWith: z.array(columnId).max(100),
    /** What separates the values in a cell; a line feed unless given. */
    separator: z.string().min(1).max(10),
  }),
  z.object({
    kind: z.literal("count"),
    from: startSchema,
    groupBy: z.array(columnId).max(50),
    summaries: z.array(summarySchema).min(1).max(50),
  }),
  z.object({
    kind: z.literal("spread"),
    from: startSchema,
    start: columnId,
    end: columnId,
    /** The pattern both dates are written in, such as YYYY-MM-DD. */
    pattern: z.string().min(1).max(40),
    /** The year a row with a blank end date runs to. */
    openEndYear: z.number().int().min(1).max(9999),
  }),
  z.object({ kind: z.literal("stack"), from: z.array(startSchema).min(2).max(50) }),
  /** A Bring over that keeps every partner, as a new card with one row per pair. */
  z.object({
    kind: z.literal("bring_over"),
    from: startSchema,
    ...bringSettingsSchema.shape,
    multiple: z.literal("all"),
    restored,
  }),
]);
export type CardOrigin = z.infer<typeof originSchema>;
export type DerivedOrigin = Exclude<CardOrigin, { kind: "dataset" }>;

export const cardSchema = z.object({
  ...part,
  /** A derived card's name as the canvas shows it; a dataset's card shows the dataset's name. */
  name: z.string().min(1).max(200).nullable(),
  origin: originSchema,
  steps: z.array(stepSchema).max(500),
});
export type Card = z.infer<typeof cardSchema>;

/** A confidential mark on a whole card, or on one of its columns. */
export const markSchema = z.object({
  ...part,
  cardId: id,
  /** The column marked, or null for the whole card. */
  columnId: columnId.nullable(),
});
export type Mark = z.infer<typeof markSchema>;

/** What a file is called, without its extension. */
export const fileNameSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[^/\\:*?"<>|]+$/, 'A file name cannot contain / \\ : * ? " < > |')
  .refine((value) => !value.includes("\u0000"), "A file name cannot contain a NUL character.");

/**
 * A new name and format for a file that someone else, such as the chat,
 * proposed. It changes nothing until the user accepts it, which writes it
 * into `fileName` and `format` and removes the proposal.
 */
export const fileProposalSchema = z.object({
  status: z.literal("proposed"),
  createdBy: z.enum(AUTHORS),
  fileName: fileNameSchema,
  format: z.enum(OUTPUT_FORMATS),
});
export type FileProposal = z.infer<typeof fileProposalSchema>;

export const outputColumnSchema = z.object({
  ...part,
  /** A column of the file's card. */
  columnId,
  /** A name for this file only, or null for the card's name for the column. */
  name: columnName.nullable(),
});
export type OutputColumn = z.infer<typeof outputColumnSchema>;

export const sortSchema = z.object({
  /** A column of the file's card that the file has. */
  columnId,
  direction: z.enum(["asc", "desc"]),
});
export type Sort = z.infer<typeof sortSchema>;

export const outputFileSchema = z.object({
  ...part,
  fileName: fileNameSchema,
  format: z.enum(OUTPUT_FORMATS),
  /** The one card the file's rows come from, set by the first column put on it. Null until then. */
  cardId: id.nullable(),
  columns: z.array(outputColumnSchema).max(5000),
  /** The order of the file's rows. */
  order: z.array(sortSchema).max(20),
  /** A proposed new name and format, waiting to be accepted. Absent when none is. */
  proposedFile: fileProposalSchema.optional(),
});
export type OutputFile = z.infer<typeof outputFileSchema>;

/**
 * How an AI step may send one of the columns it reads: its values, or
 * tokens, a keyed hash of each value made on the user's machine, so equal
 * values give equal tokens. A column the choices leave out is not sent, and
 * a step that needs it cannot run.
 */
export const SEND_AS = ["value", "tokens"] as const;
export type SendAs = (typeof SEND_AS)[number];

/** Providers a run-time AI step can use; the same list the AI keys page takes keys for. */
export const RUN_PROVIDERS = ["anthropic", "openai", "openrouter"] as const;

/**
 * TypeSafe, a provider Crosswalk called before OpenRouter took its place. A
 * plan saved then may still name it, for an AI step's model or an audit's
 * judge. Such a choice reads as not made yet, so the estimate screen asks
 * for it again, and the saved files' JSON Schema still accepts it, so the
 * command opens a canvas saved then.
 */
const RETIRED_PROVIDER = "typesafe";
const runProviderSchema = z.enum(RUN_PROVIDERS);

function namesRetiredProvider(raw: unknown): raw is { provider: string } {
  return (
    typeof raw === "object" &&
    raw !== null &&
    "provider" in raw &&
    raw.provider === RETIRED_PROVIDER
  );
}

export const aiColumnChoiceSchema = z.object({ columnId, send: z.enum(SEND_AS) });
export type AiColumnChoice = z.infer<typeof aiColumnChoiceSchema>;

/**
 * What the person chose for one AI step on the estimate screen: its provider
 * and model, null until they are chosen, and how each column it reads is sent.
 */
export const aiStepChoiceSchema = z.preprocess(
  (raw) => (namesRetiredProvider(raw) ? { ...raw, provider: null, model: null } : raw),
  z.object({
    provider: runProviderSchema.nullable(),
    model: z.string().min(1).max(200).nullable(),
    columns: z.array(aiColumnChoiceSchema).max(500),
  }),
);
export type AiStepChoice = z.infer<typeof aiStepChoiceSchema>;

/**
 * How a name match's decisions are audited after a run: a larger sample of
 * fewer groups with an expensive judge (`deep`), smaller samples of every
 * group (`wide`), a count per group the person sets (`custom`), a verdict
 * sheet the person fills in (`by_hand`), or not at all (`none`).
 */
export const AUDIT_KINDS = ["deep", "wide", "custom", "by_hand", "none"] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number];

/** The audits an AI model judges, which need a judge. */
export const JUDGED_AUDITS = ["deep", "wide", "custom"] as const satisfies readonly AuditKind[];

/** The most rows an audit samples from one group, and the largest seed it takes. */
export const AUDIT_PER_GROUP_MAX = 500;
export const AUDIT_SEED_MAX = 2_147_483_647;

/** The model that judges an audit's sample: never the model that made the decisions. */
export const judgeSchema = z.object({
  provider: runProviderSchema,
  model: z.string().min(1).max(200),
});
export type Judge = z.infer<typeof judgeSchema>;

/**
 * What the person chose to audit one name match with. `judge` is the model
 * for a judged audit and null otherwise; `perGroup` is the rows sampled from
 * each group for `custom` and `by_hand`; `seed` draws the sample, so the
 * same seed always samples the same rows.
 */
export const auditChoiceSchema = z.object({
  kind: z.enum(AUDIT_KINDS),
  judge: z.preprocess((raw) => (namesRetiredProvider(raw) ? null : raw), judgeSchema.nullable()),
  perGroup: z.number().int().min(1).max(AUDIT_PER_GROUP_MAX).optional(),
  seed: z.number().int().min(0).max(AUDIT_SEED_MAX),
});
export type AuditChoice = z.infer<typeof auditChoiceSchema>;

/**
 * The choices a run is made with. They are part of the Plan, so a run carries
 * exactly the choices that were estimated and agreed to, and any change to
 * them, as to the rest of the plan, voids that agreement until a new estimate.
 */
export const runChoicesSchema = z.object({
  /** By the AI step's id: a step on a card, or the Bring over whose name match it ends. */
  aiSteps: z.record(id, aiStepChoiceSchema),
  /**
   * By the name match's Bring over id: how its decisions are audited. Left
   * out, as in a plan saved before audits, no name match has chosen yet.
   */
  audits: z.record(id, auditChoiceSchema).optional(),
});
export type RunChoices = z.infer<typeof runChoicesSchema>;

export const planSchema = z.object({
  version: z.literal(PLAN_VERSION),
  cards: z.array(cardSchema).max(500),
  links: z.array(linkSchema).max(200),
  outputs: z.array(outputFileSchema).max(100),
  marks: z.array(markSchema).max(5000),
  /** Left out, as in a plan saved before it, no AI step has any choices. */
  runChoices: runChoicesSchema.optional(),
});
export type Plan = z.infer<typeof planSchema>;

/**
 * The Plan as JSON Schema, for tools that do not read Zod. The copy in
 * plan.schema.json is written from this by `pnpm --filter @crosswalk/contract schema`.
 */
export function planJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(planSchema.meta({ title: "Crosswalk Plan" }), {
    override: acceptsRetiredProvider,
  });
}

/**
 * For z.toJSONSchema: lets a saved file name the retired provider wherever
 * a provider is chosen, as the Zod schemas above read it. The schemas'
 * output leaves it out, so without this the JSON Schema would refuse it.
 */
export function acceptsRetiredProvider(context: {
  zodSchema: unknown;
  jsonSchema: { enum?: unknown[] };
}): void {
  if (context.zodSchema === runProviderSchema) {
    context.jsonSchema.enum = [...RUN_PROVIDERS, RETIRED_PROVIDER];
  }
}

export function emptyPlan(): Plan {
  return { version: PLAN_VERSION, cards: [], links: [], outputs: [], marks: [] };
}

/** The plan as the canvas's command saved it: a revision guards against overwriting someone else's change. */
export interface StoredPlan {
  plan: Plan;
  revision: number;
  updatedAt: string;
}

export const putPlanBodySchema = z.object({
  plan: planSchema,
  /** The revision the change was made on. A stale revision is refused with 409. */
  revision: z.number().int().min(0),
});

/** Every part of a plan that has a status, each once. */
export function planParts(plan: Plan): { id: string; status: PartStatus }[] {
  return [
    ...plan.cards.filter((card) => card.origin.kind !== "dataset"),
    ...plan.cards.flatMap((card) => card.steps),
    ...plan.links,
    ...plan.outputs,
    ...plan.outputs.flatMap((file) => file.columns),
    ...plan.marks,
  ];
}

/**
 * How many parts are still waiting to be accepted or rejected: proposed
 * derived cards, steps, links, output files and their columns, marks, and
 * proposed file names. A plan with any cannot run.
 */
export function proposedCount(plan: Plan): number {
  return (
    planParts(plan).filter((item) => item.status === "proposed").length +
    plan.outputs.filter((file) => file.proposedFile !== undefined).length
  );
}

/**
 * How many parts `after` has waiting to be accepted that `before` did not:
 * proposed parts with new ids, and proposed file names that are new. What
 * the chat proposed and then withdrew is not counted.
 */
export function newProposals(before: Plan, after: Plan): number {
  const known = new Set(planParts(before).map((item) => item.id));
  const parts = planParts(after).filter(
    (item) => item.status === "proposed" && !known.has(item.id),
  );
  const files = after.outputs.filter((file) => {
    const earlier = before.outputs.find((other) => other.id === file.id);
    return (
      file.proposedFile !== undefined &&
      JSON.stringify(file.proposedFile) !== JSON.stringify(earlier?.proposedFile ?? null)
    );
  });
  return parts.length + files.length;
}

/** The next free number and colour, shared by links and Bring overs that pair by their own rule. */
export function nextMatchSlot(plan: Plan): { number: number; color: number } {
  const numbers = [
    ...plan.links.map((link) => link.number),
    ...bringOvers(plan).map((bring) => bring.number),
  ];
  const number = numbers.reduce((highest, value) => Math.max(highest, value), 0) + 1;
  return { number, color: (number - 1) % MATCH_COLOR_COUNT };
}

/** Every Bring over of the plan, on a card or as a derived card, with where it is. */
export function bringOvers(
  plan: Plan,
): (BringSettings & { id: string; cardId: string; derived: boolean })[] {
  return plan.cards.flatMap((card) => [
    ...(card.origin.kind === "bring_over"
      ? [{ ...card.origin, id: card.id, cardId: card.id, derived: true }]
      : []),
    ...card.steps.flatMap((step) =>
      step.tool === "bring_over" ? [{ ...step, cardId: card.id, derived: false }] : [],
    ),
  ]);
}

/** Whether two links join the same pair of columns, in either direction. */
export function sameColumns(a: Pick<Link, "left" | "right">, b: Pick<Link, "left" | "right">) {
  const same = (x: CardColumnRef, y: CardColumnRef) =>
    x.cardId === y.cardId && x.columnId === y.columnId;
  return (
    (same(a.left, b.left) && same(a.right, b.right)) ||
    (same(a.left, b.right) && same(a.right, b.left))
  );
}

/** The cards a derived card starts from. */
export function startsOf(origin: CardOrigin): Start[] {
  switch (origin.kind) {
    case "dataset":
      return [];
    case "stack":
      return origin.from;
    default:
      return [origin.from];
  }
}

/**
 * A Bring over's pairing seen from its near card: the near and far key
 * columns and the rule, with `left` meaning near. A link drawn the other way
 * round is turned about, its window mirrored. Null when the link is gone or
 * does not join the two cards.
 */
export function orientedPairing(
  plan: Plan,
  pairing: Pairing,
  nearCardId: string,
  farCardId: string,
): { left: string; right: string; rule: MatchRule; linkId: string | null } | null {
  if (pairing.kind === "columns") {
    return { left: pairing.left, right: pairing.right, rule: pairing.rule, linkId: null };
  }
  const link = plan.links.find((item) => item.id === pairing.linkId);
  if (link === undefined) {
    return null;
  }
  if (link.left.cardId === nearCardId && link.right.cardId === farCardId) {
    return {
      left: link.left.columnId,
      right: link.right.columnId,
      rule: link.rule,
      linkId: link.id,
    };
  }
  if (link.right.cardId === nearCardId && link.left.cardId === farCardId) {
    return {
      left: link.right.columnId,
      right: link.left.columnId,
      rule: flipRule(link.rule),
      linkId: link.id,
    };
  }
  return null;
}

/** The same rule seen from its other side. */
export function flipRule(rule: MatchRule): MatchRule {
  const flip = (pair: { left: string; right: string }) => ({ left: pair.right, right: pair.left });
  return {
    ...rule,
    confirmWith: rule.confirmWith === null ? null : flip(rule.confirmWith),
    nameMatch:
      rule.nameMatch === null
        ? null
        : {
            ...rule.nameMatch,
            identifiers: rule.nameMatch.identifiers.map(flip),
            ...(rule.nameMatch.reviewed === undefined
              ? {}
              : {
                  reviewed:
                    rule.nameMatch.reviewed === null
                      ? null
                      : {
                          ...rule.nameMatch.reviewed,
                          nearColumn: rule.nameMatch.reviewed.farColumn,
                          farColumn: rule.nameMatch.reviewed.nearColumn,
                        },
                }),
          },
    window:
      rule.window === null
        ? null
        : {
            ...rule.window,
            leftDate: rule.window.rightDate,
            rightDate: rule.window.leftDate,
            daysBefore: rule.window.daysAfter,
            daysAfter: rule.window.daysBefore,
          },
  };
}

export const DEFAULT_NORMALIZE: Normalize = {
  trim: true,
  stripPunctuation: true,
  case: "upper",
  padZerosTo: null,
};

export const DEFAULT_NAME_MATCH: NameMatch = {
  expectExact: false,
  clean: { case: true, punctuation: true, legalSuffixes: true, spaces: true },
  identifiers: [],
  identifierMode: "name_no_conflict",
  keepDecisions: "run_folder",
  reviewed: null,
  depth: RULES_ONLY,
};

/** How far a name match goes, rules only when its plan does not say. */
export function matchDepth(settings: NameMatch): Depth {
  return settings.depth ?? RULES_ONLY;
}

/** Where a name match keeps its decisions, "run_folder" when its plan does not say. */
export function keptDecisions(settings: NameMatch): KeepDecisions {
  return settings.keepDecisions ?? "run_folder";
}

/** A rule of the kind given, with the settings that kind needs at their defaults. */
export function defaultRule(
  kind: MatchKind,
  dates: { left: string; right: string } | null = null,
): MatchRule {
  return {
    kind,
    normalize: kind === "normalized_id" ? DEFAULT_NORMALIZE : null,
    confirmWith: null,
    nameMatch: kind === "name_match" ? DEFAULT_NAME_MATCH : null,
    window:
      kind === "time_aware" && dates !== null
        ? {
            leftDate: dates.left,
            rightDate: dates.right,
            daysBefore: 0,
            daysAfter: 365,
            includeEnds: true,
          }
        : null,
  };
}
