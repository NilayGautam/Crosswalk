/**
 * The toolbar's tools, in the order the toolbar shows them, with their
 * shortcut, what they do in a few words, and what the cursor says while
 * one is in hand. The names are the ones Mission.md gives.
 */

export type ToolId =
  | "move"
  | "link"
  | "bring"
  | "clean"
  | "split"
  | "stack"
  | "keep"
  | "formula"
  | "count"
  | "spread"
  | "dedupe"
  | "sample"
  | "classify"
  | "extract"
  | "confidential"
  | "output";

export interface Tool {
  id: ToolId;
  name: string;
  /** The one-letter shortcut, as the key reads it. */
  key: string;
  /** What to do with the tool in hand, in one sentence. */
  hint: string;
  /** False for a tool shown but switched off. */
  enabled: boolean;
  /** Which group of the toolbar it sits in. */
  group: "hand" | "join" | "shape" | "rows" | "file";
}

export const TOOLS: readonly Tool[] = [
  {
    id: "move",
    name: "Move",
    key: "V",
    hint: "Drag cards to arrange them, and point at a column to read its profile.",
    enabled: true,
    group: "hand",
  },
  {
    id: "link",
    name: "Link",
    key: "L",
    hint: "Click a column, then a column of another card, to say they identify the same thing.",
    enabled: true,
    group: "join",
  },
  {
    id: "bring",
    name: "Bring over",
    key: "B",
    hint: "Drag a column onto another card, then choose how their rows pair.",
    enabled: true,
    group: "join",
  },
  {
    id: "clean",
    name: "Clean",
    key: "E",
    hint: "Click a column to trim it, change its case, pad it, read its dates, or rename it.",
    enabled: true,
    group: "shape",
  },
  {
    id: "formula",
    name: "Formula",
    key: "F",
    hint: "Click columns to build a computed column from them.",
    enabled: true,
    group: "shape",
  },
  {
    id: "classify",
    name: "Classify",
    key: "I",
    hint: "Click the columns an AI reads to put each row into categories you name.",
    enabled: true,
    group: "shape",
  },
  {
    id: "extract",
    name: "Extract",
    key: "X",
    hint: "Click the columns an AI reads to find a field you describe in each row.",
    enabled: true,
    group: "shape",
  },
  {
    id: "keep",
    name: "Keep",
    key: "K",
    hint: "Click a column to set a rule for which rows stay.",
    enabled: true,
    group: "rows",
  },
  {
    id: "dedupe",
    name: "Dedupe",
    key: "D",
    hint: "Click the columns whose values each row must not repeat.",
    enabled: true,
    group: "rows",
  },
  {
    id: "sample",
    name: "Sample",
    key: "R",
    hint: "Click a card to keep a random set of its rows, with a fixed seed.",
    enabled: true,
    group: "rows",
  },
  {
    id: "split",
    name: "Split",
    key: "S",
    hint: "Click a column whose cells hold several values to make one row per value.",
    enabled: true,
    group: "rows",
  },
  {
    id: "count",
    name: "Count",
    key: "G",
    hint: "Click the columns to group by, for one row per group with its counts.",
    enabled: true,
    group: "rows",
  },
  {
    id: "spread",
    name: "Spread over years",
    key: "Y",
    hint: "Click a start date to make one row per year until the end date.",
    enabled: true,
    group: "rows",
  },
  {
    id: "stack",
    name: "Stack",
    key: "A",
    hint: "Click two or more cards with the same columns to put them on top of each other.",
    enabled: true,
    group: "rows",
  },
  {
    id: "confidential",
    name: "Confidential",
    key: "C",
    hint: "Click a column, or a card's name, to mark it confidential, or to take the mark off.",
    enabled: true,
    group: "file",
  },
  {
    id: "output",
    name: "Output",
    key: "O",
    hint: "Click columns, or the strip above a card's columns for all of them, to put them in a file.",
    enabled: true,
    group: "file",
  },
];

export function toolOf(id: ToolId): Tool {
  const tool = TOOLS.find((item) => item.id === id);
  if (tool === undefined) {
    throw new Error(`No tool ${id}.`);
  }
  return tool;
}

/** The tool a key press picks up, or null. Shortcuts are single letters, without a modifier. */
export function toolForKey(key: string): Tool | null {
  const upper = key.toUpperCase();
  return TOOLS.find((tool) => tool.key === upper) ?? null;
}
