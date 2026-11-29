import {
  type AiRowStep,
  type CardColumn,
  OTHER_CATEGORY,
  UNSURE_CATEGORY,
} from "@crosswalk/contract";

/** A column's name as the panel shows it. */
function columnName(name: string): string {
  return name === "" ? "(no name)" : name;
}

/** The categories typed one a line, trimmed, with blank lines left out. */
export function readCategories(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/**
 * Why a Classify or Extract step cannot be added yet, in plain words, or
 * null when it can. Extract needs the text of its columns, so it cannot read
 * a confidential one, which can only be sent as tokens.
 */
export function aiStepWaiting(
  tool: AiRowStep["tool"],
  {
    columns,
    name,
    taken,
    categories,
    field,
    allowUnsure,
    allowOther,
  }: {
    columns: CardColumn[];
    name: string;
    taken: readonly string[];
    categories: string[];
    field: string;
    allowUnsure: boolean;
    allowOther: boolean;
  },
): string | null {
  if (columns.length === 0) {
    return "Click the columns the AI reads, or choose them here.";
  }
  const secret = columns.find((column) => column.confidential);
  if (tool === "extract" && secret !== undefined) {
    return `${columnName(secret.name)} is confidential, so Extract cannot read it: its values never leave your computer, and a token would hide the text it needs.`;
  }
  if (name.trim() === "") {
    return "Name the new column.";
  }
  if (taken.some((item) => item.trim().toLowerCase() === name.trim().toLowerCase())) {
    return "The card has a column with that name.";
  }
  if (tool === "extract") {
    return field.trim() === "" ? "Say what to find in each row." : null;
  }
  if (categories.length === 0) {
    return "Write at least one category.";
  }
  const all = [
    ...categories,
    ...(allowUnsure ? [UNSURE_CATEGORY] : []),
    ...(allowOther ? [OTHER_CATEGORY] : []),
  ].map((category) => category.toLowerCase());
  const twice = all.find((category, index) => all.indexOf(category) !== index);
  return twice === undefined ? null : `"${twice}" is offered twice. Keep one.`;
}
