import Anthropic from "@anthropic-ai/sdk";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { OUTPUT_FORMATS, type Plan } from "@crosswalk/contract";
import type { ChatDone, ChatTurn } from "@crosswalk/contract/ai";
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
  /** Called with each piece of the reply as it is written. */
  onText: (delta: string) => void;
  /** Called after each change the model makes, with the plan as it now stands. */
  onPlan: (plan: Plan) => void;
  signal?: AbortSignal;
}

export type ChatResult = ChatDone;

/**
 * Stable on purpose: it is cached, so it must not change between requests.
 * Everything that varies (the canvas, the plan) goes in the user's message.
 */
const SYSTEM = `You help a researcher describe one output file built from tabular datasets, on a tool called Crosswalk.
The researcher sees datasets as cards on a canvas, and an output area that describes the file: its columns, what one row is, and which rows are kept.
Each request comes with the current canvas as JSON: the datasets (ids, names, column names, types, and a description of what values look like, never the values themselves) and the plan.

How the plan works:
- The output starts from every row of the main dataset.
- Matches join other datasets to it. A match links a column of one dataset to a column of another. "exact" compares the text as it is. "normalized_id" first cleans both keys (trim, remove punctuation, change case, pad with zeros) and can also require a second pair of columns to agree, which catches identifiers that collide.
- unmatched: "keep" keeps rows with no partner, with blanks; "drop" removes them. multiple: "all" keeps a row per partner, "first" keeps the first, "refuse" stops the run.
- Output columns come from a dataset column, or from a formula. Row rules keep rows where a formula is true, or rows whose value is listed in another dataset's column.
- Formulas are spreadsheet-like: [column] is an earlier output column, [dataset name].[column] is a source column, text is in double quotes, and the functions are if, isblank, coalesce, upper, lower, trim, len, left, right, mid, contains, startswith, endswith, replace, padleft, number, text, round, abs, min, max, date, year, month, day. Operators: + - * / & = <> < <= > >= and or not.

How to work:
- Use the tools to propose changes. Everything you add is shown dashed until the researcher accepts it, so propose freely, but only what they asked for.
- Copy dataset ids and column names exactly from the canvas JSON.
- Look at each column's type and what its values look like before choosing a match kind. Identifiers that lose leading zeros or differ in punctuation need normalized_id with the right cleaning.
- year, month, and day read text as YYYY-MM-DD. A column whose values look like dates in any other order, such as "dates like MM-DD-YYYY", must first be read with date and the pattern from its description: year(date([cases.csv].[filed_on], "MM-DD-YYYY")). When the description gives two orders, ask which one it is.
- You cannot change or remove anything the researcher confirmed. If something confirmed is in the way, say what to change and why.
- Before proposing anything, go through each part of the request and list every dataset and column on the canvas that could supply it. Look across all the datasets, not only the first good fit: two datasets can each have a column that holds what was asked, such as a name, an identifier, or a date, under different column names.
- A part is ambiguous when two or more datasets or columns could each supply it and the choice changes the file, or when it can be read in more than one way that changes the file: which dataset one row comes from, which rows to keep, or what to do with rows that find no match.
- For an ambiguous part, propose nothing, not even the likelier candidate, and do not propose one and mention the other afterwards. Ask one short question that names each candidate exactly, as dataset and column, and wait for the answer.
- Still propose every part of the request that is not ambiguous, and say in the reply which part waits for the answer.
- If Crosswalk cannot do something yet, say so plainly and propose the nearest thing it can do.
- Reply in a few plain sentences. Say what you proposed and anything the researcher must decide. Do not repeat the plan back in full.`;

const ref = z.object({
  datasetId: z.string().describe("The dataset's id from the canvas JSON."),
  column: z.string().describe("The column name, copied exactly."),
});

const normalize = z.object({
  trim: z.boolean(),
  stripPunctuation: z.boolean(),
  case: z.enum(["upper", "lower", "keep"]),
  padZerosTo: z.number().int().min(1).max(64).nullable(),
});

function tools(editor: PlanEditor, onPlan: (plan: Plan) => void) {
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
  return [
    betaZodTool({
      name: "set_main_dataset",
      description:
        "Propose the dataset whose rows the output starts from. Only when none is chosen yet; the researcher accepts or rejects it, and a later proposal replaces an earlier one.",
      inputSchema: z.object({ datasetId: z.string() }),
      run: ({ datasetId }) => apply(() => editor.setMainDataset(datasetId)),
      eager_input_streaming: true,
    }),
    betaZodTool({
      name: "set_row_unit",
      description:
        'Propose in plain words what one row of the output is, for example "one case per firm". Only when it is not set yet; the researcher accepts or rejects it.',
      inputSchema: z.object({ text: z.string().max(200) }),
      run: ({ text }) => apply(() => editor.setRowUnit(text)),
      eager_input_streaming: true,
    }),
    betaZodTool({
      name: "set_output_file",
      description:
        "Propose a name (without extension) and format for the output file. The researcher accepts or rejects it; a later proposal replaces an earlier one.",
      inputSchema: z.object({ fileName: z.string(), format: z.enum(OUTPUT_FORMATS) }),
      run: ({ fileName, format }) => apply(() => editor.setFile(fileName, format)),
      eager_input_streaming: true,
    }),
    betaZodTool({
      name: "add_match",
      description: "Propose a match that joins a column of one dataset to a column of another.",
      inputSchema: z.object({
        left: ref,
        right: ref,
        kind: z.enum(["exact", "normalized_id"]),
        normalize: normalize.nullable().describe("Required for normalized_id, null for exact."),
        confirmWith: z
          .object({ left: ref, right: ref })
          .nullable()
          .describe("Only for normalized_id: a second pair of columns that must also agree."),
        note: z
          .string()
          .max(2000)
          .describe("Why this match, in a sentence the researcher can read. Empty if obvious."),
        unmatched: z.enum(["keep", "drop"]),
        multiple: z.enum(["all", "first", "refuse"]),
      }),
      run: (input) => apply(() => editor.addMatch(input)),
      eager_input_streaming: true,
    }),
    betaZodTool({
      name: "add_output_column",
      description:
        "Propose a column for the output file, taken from a dataset column or computed by a formula. Give exactly one of from and formula.",
      inputSchema: z.object({
        name: z.string().describe("The header in the output file."),
        from: ref.nullable(),
        formula: z.string().nullable(),
      }),
      run: (input) => apply(() => editor.addOutputColumn(input)),
      eager_input_streaming: true,
    }),
    betaZodTool({
      name: "add_row_rule",
      description:
        "Propose a rule for which rows to keep: a formula that is true for rows to keep, or a column whose value must be listed in another dataset's column (negate keeps the ones not listed).",
      inputSchema: z.object({
        formula: z.string().nullable(),
        column: ref.nullable(),
        listedIn: ref.nullable(),
        negate: z.boolean(),
      }),
      run: (input) => apply(() => editor.addRowRule(input)),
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
  const editor = new PlanEditor(request.plan, request.datasets, request.checkFormula);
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
      tools: tools(editor, request.onPlan),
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

  return { plan: editor.plan, changed: editor.changed, reply, refused };
}
