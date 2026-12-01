import {
  type AiRowStep,
  CLASSIFY_PROMPT_VERSION,
  EXTRACT_PROMPT_VERSION,
  OTHER_CATEGORY,
  type StepOf,
  UNSURE_CATEGORY,
  type ValueType,
} from "./plan";

/**
 * The fixed prompts of Classify and Extract, as the runtime asks them and the
 * step's panel shows them. The person writes only the note, which ends the
 * instructions. The runtime's templates/ai_rows.py builds the same text, and
 * fixtures/ai-steps.json holds the two to it.
 */

/** Bumped when how a row's question is put together changes, though the prompt does not. */
export const AI_ROW_TEMPLATE_VERSION = "1";

export const NOTE_INTRO = "The person who set up this step noted:";

/** The fixed parts of a step's question, the same for every row. */
export interface StepPrompt {
  /** The answer's name, as a provider is asked for it. */
  question: string;
  task: string;
  instructions: string;
  /** Each answer the AI may give and what it means; empty when it writes its own. */
  choices: Record<string, string>;
  /** "choice" for one of `choices`, "text" for an answer the AI writes, as Extract asks. */
  answer: "choice" | "text";
  promptVersion: string;
  templateVersion: string;
}

const READS = "The row holds the columns this step reads, each under its name on the card.";

function withNote(instructions: string, note: string): string {
  const written = note.trim();
  return written === "" ? instructions : `${instructions}\n\n${NOTE_INTRO} ${written}`;
}

/** The categories a Classify step may answer, in order: the person's, then Unsure and Other when allowed. */
export function classifyChoices(step: StepOf<"classify">): string[] {
  return [
    ...step.categories,
    ...(step.allowUnsure ? [UNSURE_CATEGORY] : []),
    ...(step.allowOther ? [OTHER_CATEGORY] : []),
  ];
}

export function classifyPrompt(step: StepOf<"classify">): StepPrompt {
  const parts = [
    READS,
    "Choose the one category, of those listed, that fits the row best, reading every column it holds.",
  ];
  if (step.allowUnsure) {
    parts.push(`Answer ${UNSURE_CATEGORY} when the row does not show enough to tell.`);
  }
  if (step.allowOther) {
    parts.push(`Answer ${OTHER_CATEGORY} when the row fits none of the categories.`);
  }
  if (!step.allowUnsure && !step.allowOther) {
    parts.push("Choose the closest category even when none fits well, and say so in your reason.");
  }
  parts.push("Never answer with a category that is not listed.");
  const choices: Record<string, string> = {};
  for (const category of step.categories) {
    choices[category] = `The row belongs in the category "${category}".`;
  }
  if (step.allowUnsure) {
    choices[UNSURE_CATEGORY] = "The row does not show enough to tell.";
  }
  if (step.allowOther) {
    choices[OTHER_CATEGORY] = "The row fits none of the categories.";
  }
  return {
    question: "category",
    task: "Put the row into the one category that fits it best.",
    instructions: withNote(parts.join(" "), step.note),
    choices,
    answer: "choice",
    promptVersion: CLASSIFY_PROMPT_VERSION,
    templateVersion: AI_ROW_TEMPLATE_VERSION,
  };
}

/** How Extract asks for each type of value to be written. */
export const VALUE_RULES: Record<ValueType, string> = {
  text: "as text, with no words of your own around it",
  number:
    "as a number in digits only, such as 1234.5, with no thousands separators, units, or currency signs",
  date: "as a date written YYYY-MM-DD, such as 2019-03-01",
};

export function extractPrompt(step: StepOf<"extract">): StepPrompt {
  const field = step.field.trim();
  const ends = /[.!?]$/.test(field) ? "" : ".";
  const instructions = [
    READS,
    `Write the field as the row gives it, ${VALUE_RULES[step.valueType]}.`,
    "Leave the answer empty when the row does not hold the field, and never guess a value the row does not show.",
  ].join(" ");
  return {
    question: "value",
    task: `Find one field in the row: ${field}${ends}`,
    instructions: withNote(instructions, step.note),
    choices: {},
    answer: "text",
    promptVersion: EXTRACT_PROMPT_VERSION,
    templateVersion: AI_ROW_TEMPLATE_VERSION,
  };
}

export function stepPrompt(step: AiRowStep): StepPrompt {
  return step.tool === "classify" ? classifyPrompt(step) : extractPrompt(step);
}

/** The prompt version this version of Crosswalk asks for each AI row step. */
export function knownPromptVersion(step: AiRowStep): string {
  return step.tool === "classify" ? CLASSIFY_PROMPT_VERSION : EXTRACT_PROMPT_VERSION;
}

/** A column an AI row step makes: its id after the step's, its name, and what its values are. */
export interface MadeColumn {
  suffix: "category" | "value" | "confidence" | "reason";
  /** The name it asks for; a confidence or reason column takes the next free name. */
  name: string;
  valueType: ValueType;
}

/**
 * The columns an AI row step makes, in order: Classify's category or
 * Extract's value under the step's name, then, when the step keeps its
 * decisions in the output, each row's confidence and reason.
 */
export function madeColumns(step: AiRowStep): MadeColumn[] {
  const main: MadeColumn =
    step.tool === "classify"
      ? { suffix: "category", name: step.name, valueType: "text" }
      : { suffix: "value", name: step.name, valueType: step.valueType };
  if (step.keepDecisions !== "output") {
    return [main];
  }
  return [
    main,
    { suffix: "confidence", name: `${step.name} confidence`, valueType: "number" },
    { suffix: "reason", name: `${step.name} reason`, valueType: "text" },
  ];
}
