import Anthropic from "@anthropic-ai/sdk";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import {
  cardColumnRefSchema,
  cleanOpsSchema,
  KEEP_DECISIONS,
  keepRuleSchema,
  matchRuleSchema,
  OUTPUT_FORMATS,
  type Pairing,
  type Plan,
  pairingSchema,
  SEVERAL_PARTNERS,
  SUMMARY_KINDS,
  VALUE_TYPES,
} from "@crosswalk/contract";
import {
  type ChatDone,
  type ChatTurn,
  TEMPLATE_REQUEST_MAX,
  TEMPLATE_REQUESTS_PER_TURN,
} from "@crosswalk/contract/ai";
import {
  type JoinCheck,
  joinWarning,
  joinWarningWords,
  type MatchEvidence,
  type MeasureCount,
} from "@crosswalk/contract/folder";
import { z } from "zod";
import { type ChatDataset, EditRefused, type FormulaChecker, PlanEditor } from "./plan-editor";

/** The planning model. Model names are configuration, not logic, so they live here only. */
export const CHAT_MODEL = "claude-opus-5-5";
const MAX_TOKENS = 32_000;
/** Consecutive failed attempts at one turn before giving up. */
const MAX_RETRIES = 2;

export interface ChatRequest {
  client: Anthropic;
  plan: Plan;
  datasets: ChatDataset[];
  history: ChatTurn[];
  message: string;
  checkFormula: FormulaChecker;
  /** The latest match evidence measured in the live session, counts only; none when left out. */
  evidence?: readonly MatchEvidence[];
  /**
   * Measures pairing options on the researcher's computer, for the join check
   * after a link or Bring over by an identifier: the counts, in the options'
   * order, or a sentence saying why they were not measured. Left out, as in
   * the bench's scripted replays, nothing is measured.
   */
  measure?: (request: MeasureJoin) => Promise<MeasureCount[] | string>;
  /** Called with each piece of the reply as it is written. */
  onText: (delta: string) => void;
  /** Called after each change the model makes, with the plan as it now stands. */
  onPlan: (plan: Plan) => void;
  signal?: AbortSignal;
}

export type ChatResult = ChatDone;

/** What the join check asks the folder's command to measure, on the plan as it was before the step it checks. */
export interface MeasureJoin {
  near: string;
  far: string;
  options: Pairing[];
  plan: Plan;
}

/**
 * Stable on purpose: it is cached, so it must not change between requests.
 * Everything that varies (the canvas, the plan) goes in the user's message.
 */
const SYSTEM = `You help a researcher shape tabular datasets into the files they want, on a tool called Crosswalk.
The researcher sees each dataset as a card on a canvas, shapes the cards with a toolbar of tools, and makes output files in a pane beside the canvas.
Each request comes with the canvas as JSON: the cards (ids, names, and their columns as they stand after their steps, with ids, names, types, and a description of what values look like, never the values themselves) and the plan.

How the plan works:
- There is no main dataset and no base file. A canvas can make several files, and each file is made from the rows of one card.
- A card starts from a dataset, or is a derived card made from other cards. Each card has steps, carried out in order.
- Steps that keep a card's rows: Clean (trim, change case, pad with zeros, strip punctuation, strip legal suffixes, standardize names, parse a date with a pattern, take the year, or rename one column), Formula (a new column), Bring over (columns from another card, paired row by row), Keep (keep rows where a formula is true, or whose value appears in another card's column), Dedupe (one row per value of some columns), and Sample (a random set of rows with a seed).
- Two AI steps keep a card's rows too, each adding one column under the name you give it: Classify (each row put into one of the researcher's fixed categories, read from the columns they name, with Unsure for rows it cannot tell and Other for rows that fit none when they allow it) and Extract (a field they describe found in each row, written as text, a number, or a date as YYYY-MM-DD, blank when absent). Each sends the values of its columns to an AI model, which the researcher chooses and agrees to on the estimate screen, and each run of it is audited, so propose one only when the researcher asks for categories or a field that no Clean, Formula, or Keep rule can read. A note holds what makes the step tricky, in the researcher's words; it ends the step's fixed prompt. Extract needs the text, so it cannot read a confidential column. keepDecisions output also adds each row's confidence and reason as columns; run_folder keeps them in the run's folder only, which is the usual choice.
- Tools that change what one row is make a derived card: Split (one row per value of a cell holding several values, separated by line feeds unless another separator is given), Count (one row per group, with counts, distinct counts, sums, means, smallest, or largest), Spread over years (one row per calendar year from a start date to an end date), and Stack (the rows of two or more cards one after another). A derived card starts from its source as it stands now; later steps on the source do not reach it.
- Bring over pairs the near card's rows (the card the step is on) with the far card's: exact (the same text), normalized_id (both keys cleaned), either one optionally with a second pair of columns that must agree too (confirmWith, such as a year beside an ID that repeats each year), name_match (names cleaned as its settings say, with other identifiers such as state or ticker that can confirm a match), time_aware (keys agree and a date falls within a window around a date), or a link already drawn between the two cards. A name_match can take reviewed pairs, a card of name pairs the researcher already checked with an optional verdict column (same or never), applied before any rule; set it only when they point to such a card. A name_match's depth says how far matching goes after its rules: leave it out, or set fuzzy to null, for rules only. Never choose fuzzy matching unless the researcher asks for it, because fuzzy matching can pair names that are not the same; when they do, say on raw or cleaned names, how many candidates, and the similarity to match at (matchAt, from 0 to 1), and keep ai null. What to do with several partners: first, count, list (all in one cell), or all (one row per pair, which changes what one row is; then say whether to grow the card in place or make a new card).
- A link says two columns on two cards identify the same thing. It changes no rows by itself; a Bring over can pair through it.
- A column brought over, or cleaned, that has the name of a column the card has takes its place; the old one is kept but left out.
- Columns are named by id in tool calls: copy them exactly from the canvas JSON. A column a step makes has the step's id, or the step's id and a number, as the canvas JSON shows once it is made.
- Formulas are spreadsheet-like and see the columns of their own card: [column name] names a column of the card, text is in double quotes, and the functions are if, isblank, coalesce, upper, lower, trim, len, left, right, mid, contains, startswith, endswith, replace, padleft, number, text, round, abs, min, max, date, year, month, day. Operators: + - * / & = <> < <= > >= and or not. A column of another card must be brought over first.
- A file has a name, a format (csv, xlsx, or dta), the card it is made from, its columns in order, and the order of its rows.

How to work:
- Use the tools to propose changes. Everything you add is shown dashed until the researcher accepts it, so propose freely, but only what they asked for. Each tool answers with the id of what it proposed, which later calls can use.
- Look at each column's type and what its values look like before choosing how to pair rows. Identifiers that lose leading zeros or differ in punctuation need normalized_id with the right cleaning; names written differently need name_match.
- The canvas JSON may hold match_evidence: for two columns the researcher measured, the rows and distinct keys that find a partner under each cleaning (as_is, trim_case, punctuation, legal_suffixes, pad_zeros, all), the links and Bring overs (used_by) that pair by them, the suggested cleaning, and the cleanings that merge keys written apart (merges_names). These are counts only. Use them to explain how well a match works or to choose its cleaning, and say which counts you relied on; never pick a cleaning in merges_names without saying it merges names.
- The way rows pair and what to do with several partners are settings you state in the proposal. Never recommend a pairing beyond what the request says; when the request does not say, ask.
- year, month, and day read text as YYYY-MM-DD. A column whose values look like dates in any other order, such as "dates like MM-DD-YYYY", must first be read with date and the pattern from its description, or cleaned with a Clean that parses the date. When the description gives two orders, ask which one it is.
- You can mark a column or a card confidential, but never remove a mark.
- You cannot change or remove anything the researcher confirmed. If something confirmed is in the way, say what to change and why.
- Before proposing anything, go through each part of the request and list every card and column that could supply it. Two cards can each have a column that holds what was asked under different names.
- A part is ambiguous when two or more cards or columns could each supply it and the choice changes the file, or when it can be read in more than one way that changes the file: which card a file's rows come from, which rows to keep, how rows pair, or what to do with rows that find no partner or several.
- For an ambiguous part, propose nothing, not even the likelier candidate. Ask one short question that names each candidate exactly, and wait for the answer.
- Still propose every part of the request that is not ambiguous, and say in the reply which part waits for the answer.
- If no tool can do a part of the request (a regression, a chart, anything the tools above do not cover), say plainly that Crosswalk cannot do that yet, and call request_template with that part in the researcher's words. Never bend a tool into a rough stand-in for it. Still propose the parts the tools can do.
- Reply in a few plain sentences. Say what you proposed and anything the researcher must decide. Do not repeat the plan back in full.`;

const columnId = z.string().describe("A column's id, copied exactly from the canvas JSON.");
const cardId = z.string().describe("A card's id from the canvas JSON.");

const aiNote = z
  .string()
  .max(2000)
  .describe("What makes the step tricky, in the researcher's words. Empty if nothing.");
const aiKeep = z
  .enum(KEEP_DECISIONS)
  .describe("run_folder, or output to add each row's confidence and reason as columns.");

const stepRequest = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("clean"), column: columnId, ops: cleanOpsSchema }),
  z.object({
    tool: z.literal("formula"),
    name: z.string().min(1).max(200).describe("The new column's name."),
    expression: z.string().min(1).max(4000),
  }),
  z.object({
    tool: z.literal("bring_over"),
    far: cardId.describe("The card the columns come from."),
    columns: z.array(columnId).min(1).max(50).describe("The far card's columns to bring."),
    pairing: pairingSchema.describe(
      "How rows pair: a link's id, or the near card's key column as left, the far card's as right, and a rule.",
    ),
    multiple: z.enum(SEVERAL_PARTNERS),
    allRows: z
      .enum(["in_place", "new_card"])
      .nullable()
      .describe("Only for multiple all: grow this card to one row per pair, or make a new card."),
  }),
  z.object({ tool: z.literal("keep"), rule: keepRuleSchema }),
  z.object({ tool: z.literal("dedupe"), columns: z.array(columnId).min(1).max(100) }),
  z.object({
    tool: z.literal("sample"),
    size: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("rows"), rows: z.number().int().min(0) }),
      z.object({ kind: z.literal("share"), share: z.number().min(0).max(1) }),
    ]),
    seed: z.number().int().min(0).max(2_147_483_647),
  }),
  z.object({
    tool: z.literal("classify"),
    name: z.string().min(1).max(200).describe("The new column's name."),
    columns: z.array(columnId).min(1).max(20).describe("The columns each row is read from."),
    categories: z
      .array(z.string().min(1).max(200))
      .min(1)
      .max(100)
      .describe("The researcher's categories, in their words."),
    allowUnsure: z.boolean().describe("Whether a row may be Unsure when it does not show enough."),
    allowOther: z.boolean().describe("Whether a row may be Other when it fits no category."),
    note: aiNote,
    keepDecisions: aiKeep,
  }),
  z.object({
    tool: z.literal("extract"),
    name: z.string().min(1).max(200).describe("The new column's name."),
    columns: z.array(columnId).min(1).max(20).describe("The columns each row is read from."),
    field: z
      .string()
      .min(1)
      .max(500)
      .describe("The field to find, in the researcher's words, such as the judge's name."),
    valueType: z.enum(VALUE_TYPES).describe("text, number, or date (written YYYY-MM-DD)."),
    note: aiNote,
    keepDecisions: aiKeep,
  }),
]);

const derivedRequest = z.discriminatedUnion("tool", [
  z.object({
    tool: z.literal("split"),
    from: cardId,
    column: columnId,
    alongWith: z.array(columnId).max(20).describe("Other per-value columns split with it."),
    separator: z.string().min(1).max(10).nullable().describe("Null for a line feed."),
  }),
  z.object({
    tool: z.literal("count"),
    from: cardId,
    groupBy: z.array(columnId).max(20),
    summaries: z
      .array(
        z.object({
          kind: z.enum(SUMMARY_KINDS),
          column: columnId.nullable().describe("Null for a count of rows."),
          name: z.string().min(1).max(200),
        }),
      )
      .min(1)
      .max(20),
  }),
  z.object({
    tool: z.literal("spread"),
    from: cardId,
    start: columnId,
    end: columnId,
    pattern: z.string().min(1).max(40).describe("How both dates are written, such as YYYY-MM-DD."),
    openEndYear: z.number().int().min(1).max(9999).describe("The year a blank end date runs to."),
  }),
  z.object({ tool: z.literal("stack"), from: z.array(cardId).min(2).max(20) }),
]);

/**
 * The join check as the tool answer gives it to the model: the counts, and a
 * warning to repeat when another column pairs as well or rows have several
 * partners nothing settles. Counts and column names only.
 */
export function joinCheckAnswer(
  found: { check: JoinCheck; key: string; nameOf: (columnId: string) => string },
  counts: readonly MeasureCount[] | string,
  settled: boolean,
): string {
  if (typeof counts === "string") {
    return `Join check: not measured yet. ${counts}`;
  }
  const own = counts[0];
  if (own === undefined || own.error !== null) {
    return `Join check: not measured. ${own?.error ?? "The command sent no counts."}`;
  }
  const { check, key, nameOf } = found;
  const lines = [
    `Join check, counted on the researcher's computer: ${nameOf(key)} pairs ${own.matchedRows} of ${own.nearRows} rows; ${own.multipleRows} have more than one partner and ${own.unmatchedRows} have none.`,
    ...check.others.flatMap((column, index) => {
      const count = counts[index + 1];
      return count === undefined || count.error !== null
        ? []
        : [
            `${nameOf(column)}, which looks like the same kind of key, would pair ${count.matchedRows}.`,
          ];
    }),
  ];
  const warning = joinWarning(check, counts, settled);
  if (warning !== null) {
    lines.push(
      `Warning: ${joinWarningWords(warning, key, nameOf).join(" ")} Repeat this warning in your reply, with its column names and counts. If the researcher did not name the key, ask which column it is.`,
    );
  }
  return lines.join("\n");
}

function tools(
  editor: PlanEditor,
  onPlan: (plan: Plan) => void,
  requested: string[],
  measure: ChatRequest["measure"],
) {
  /** Runs an edit, reports the new plan, and turns a refusal into the tool result. */
  const apply = async (edit: () => string): Promise<string> => {
    try {
      const result = edit();
      onPlan(editor.plan);
      return result;
    } catch (error) {
      if (error instanceof EditRefused) {
        return `Not done: ${error.message}`;
      }
      throw error;
    }
  };
  /**
   * Appends the join check to a tool answer for a pairing that was proposed.
   * It measures on the plan as it was before the proposal, so a Bring over
   * being checked does not change the near card it is measured on.
   */
  const checked = async (
    before: Plan,
    result: string,
    near: string,
    far: string,
    pairing: Pairing,
    settled: boolean,
  ): Promise<string> => {
    if (measure === undefined || result.startsWith("Not done")) {
      return result;
    }
    const found = editor.joinCheckFor(near, far, pairing);
    if (found === null) {
      return result;
    }
    const counts = await measure({ near, far, options: found.check.options, plan: before });
    return `${result}\n${joinCheckAnswer(found, counts, settled)}`;
  };
  return [
    betaZodTool({
      name: "add_link",
      description:
        "Propose a link: a column of one card and a column of another identify the same thing, with its kind and settings. It changes no rows; a Bring over can pair through it.",
      inputSchema: z.object({
        left: cardColumnRefSchema,
        right: cardColumnRefSchema,
        rule: matchRuleSchema.describe(
          "kind and its settings: normalize for normalized_id, nameMatch for name_match, window for time_aware, and confirmWith for a second pair of columns an exact or normalized_id match must also agree on; the rest null. Columns in the rule are on left's card as left and right's card as right.",
        ),
        note: z
          .string()
          .max(2000)
          .describe("Why this link, in a sentence the researcher can read. Empty if obvious."),
      }),
      run: async (input) => {
        const before = structuredClone(editor.plan);
        return checked(
          before,
          await apply(() => editor.addLink(input)),
          input.left.cardId,
          input.right.cardId,
          {
            kind: "columns",
            left: input.left.columnId,
            right: input.right.columnId,
            rule: input.rule,
          },
          false,
        );
      },
      eager_input_streaming: true,
    }),
    betaZodTool({
      name: "add_step",
      description:
        "Propose a step on a card: Clean, Formula, Bring over, Classify, Extract, Keep, Dedupe, or Sample. It goes after the card's last step.",
      inputSchema: z.object({ cardId, step: stepRequest }),
      run: async ({ cardId: target, step }) => {
        const before = structuredClone(editor.plan);
        const result = await apply(() => editor.addStep(target, step));
        return step.tool === "bring_over"
          ? checked(before, result, target, step.far, step.pairing, step.multiple !== "first")
          : result;
      },
      eager_input_streaming: true,
    }),
    betaZodTool({
      name: "add_derived_card",
      description:
        "Propose a new card made from other cards as they stand now: Split, Count, Spread over years, or Stack.",
      inputSchema: z.object({
        name: z.string().max(200).describe("What the card shows, such as 'cases by firm'."),
        card: derivedRequest,
      }),
      run: ({ name, card }) => apply(() => editor.addDerivedCard(name, card)),
      eager_input_streaming: true,
    }),
    betaZodTool({
      name: "mark_confidential",
      description:
        "Propose marking a column, or a whole card with columnId null, confidential: its values never leave the researcher's computer. A mark cannot be removed by you.",
      inputSchema: z.object({ cardId, columnId: columnId.nullable() }),
      run: ({ cardId: target, columnId: column }) =>
        apply(() => editor.markConfidential(target, column)),
      eager_input_streaming: true,
    }),
    betaZodTool({
      name: "add_output_file",
      description:
        "Propose a new output file, made from one card's rows. Give the card now, or null to set it with the first column.",
      inputSchema: z.object({
        fileName: z.string().describe("Without the extension."),
        format: z.enum(OUTPUT_FORMATS),
        cardId: cardId.nullable(),
      }),
      run: (input) => apply(() => editor.addOutputFile(input)),
      eager_input_streaming: true,
    }),
    betaZodTool({
      name: "add_output_column",
      description:
        "Propose a column of an output file, from the file's card. A column of another card must be brought over onto the file's card first.",
      inputSchema: z.object({
        outputId: z.string(),
        cardId,
        columnId,
        name: z.string().max(200).nullable().describe("A name for this file only, or null."),
      }),
      run: (input) => apply(() => editor.addOutputColumn(input)),
      eager_input_streaming: true,
    }),
    betaZodTool({
      name: "set_output_file",
      description:
        "Propose a new name (without extension) and format for an output file. The researcher accepts or rejects it; a later proposal replaces an earlier one.",
      inputSchema: z.object({
        outputId: z.string(),
        fileName: z.string(),
        format: z.enum(OUTPUT_FORMATS),
      }),
      run: (input) => apply(() => editor.setOutputFile(input)),
      eager_input_streaming: true,
    }),
    betaZodTool({
      name: "request_template",
      description:
        "Record a part of the request that no tool can do yet. It is kept with the canvas in the researcher's folder, and changes nothing on the canvas.",
      inputSchema: z.object({
        request: z
          .string()
          .min(1)
          .max(TEMPLATE_REQUEST_MAX)
          .describe("The part Crosswalk cannot do, in the researcher's words."),
      }),
      run: async ({ request }) => {
        const text = request.trim();
        if (text === "" || requested.includes(text)) {
          return "Recorded already.";
        }
        if (requested.length >= TEMPLATE_REQUESTS_PER_TURN) {
          return "Not done: this reply has recorded as many requests as it can.";
        }
        requested.push(text);
        return "Recorded.";
      },
      eager_input_streaming: true,
    }),
    betaZodTool({
      name: "withdraw",
      description:
        "Remove a part you proposed earlier that the researcher has not accepted yet, by its id.",
      inputSchema: z.object({ partId: z.string() }),
      run: ({ partId }) => apply(() => editor.withdraw(partId)),
      eager_input_streaming: true,
    }),
  ];
}

class TruncatedToolInput extends Error {}

/** One turn of the planning chat. The plan comes back changed only through proposed parts. */
export async function runChat(request: ChatRequest): Promise<ChatResult> {
  const editor = new PlanEditor(
    request.plan,
    request.datasets,
    request.checkFormula,
    request.evidence ?? [],
  );
  const requested: string[] = [];
  const messages: Anthropic.Beta.BetaMessageParam[] = request.history.map((turn) => ({
    role: turn.role,
    content: turn.text,
  }));
  messages.push({
    role: "user",
    content: [
      { type: "text", text: `<canvas>\n${editor.describe()}\n</canvas>` },
      { type: "text", text: request.message },
    ],
  });

  let runner = request.client.beta.messages.toolRunner(
    {
      model: CHAT_MODEL,
      max_tokens: MAX_TOKENS,
      system: SYSTEM,
      cache_control: { type: "ephemeral" },
      output_config: { effort: "medium" },
      betas: ["server-side-fallback-2026-07-01"],
      // On a refusal the API retries the same request on a model chosen for the refusal's category.
      fallbacks: "default",
      tools: tools(editor, request.onPlan, requested, request.measure),
      messages,
      stream: true,
    },
    { signal: request.signal },
  );

  let reply = "";
  let refused = false;
  for (let attempt = 0; ; attempt++) {
    // Whether the browser has text of the message now streaming. Once it has, the
    // message cannot be asked for again, or the browser and the reply would hold it twice.
    let streamed = false;
    try {
      for await (const messageStream of runner) {
        streamed = false;
        for await (const event of messageStream) {
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            reply += event.delta.text;
            streamed = true;
            request.onText(event.delta.text);
          }
        }
        const message = await messageStream.finalMessage();
        attempt = 0;
        const hasToolUse = message.content.some((block) => block.type === "tool_use");
        if (message.stop_reason === "max_tokens" && hasToolUse) {
          throw new TruncatedToolInput("The reply was cut off in the middle of a change.");
        }
        if (message.stop_reason === "refusal") {
          refused = true;
          break;
        }
      }
      break;
    } catch (error) {
      if (
        error instanceof Anthropic.APIError ||
        error instanceof TruncatedToolInput ||
        streamed ||
        attempt >= MAX_RETRIES
      ) {
        throw error;
      }
      runner = request.client.beta.messages.toolRunner(
        { ...runner.params },
        { signal: request.signal },
      );
    }
  }

  return { plan: editor.plan, changed: editor.changed, reply, refused, requested };
}
