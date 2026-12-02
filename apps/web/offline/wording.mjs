// Sentences of the shared contract that name an AI, and what the staged copy
// says instead. They are checks of a plan with an AI step, which the offline
// page opens but cannot run. A line that no longer matches fails the build,
// so a reworded sentence cannot slip into the offline page unnoticed.
export const WORDING = [
  ["audit.ts", '"Matches the AI made"', '"Matches the online-only step made"'],
  ["audit.ts", '"Rows the AI put in a category"', '"Rows an online-only step put in a category"'],
  ["audit.ts", '"Rows the AI found a value for"', '"Rows an online-only step found a value for"'],
  ["audit.ts", "and no AI judge may see them", "and no judge may see them"],
  [
    "audit.ts",
    "has no AI step, so no AI judge has columns",
    "has no online-only step, so no judge has columns",
  ],
  ["ai.ts", "in the Claude Console.", "in the console."],
  [
    "cards.ts",
    "asks the AI with a prompt this version of Crosswalk does not know. Make the step again.",
    "asks an online-only step with a prompt this version of Crosswalk does not know. Make the step again.",
  ],
  ["cards.ts", "for an AI step it does not have", "for an online-only step it does not have"],
  [
    "cards.ts",
    "} has an AI step, which chooses among",
    "} has an online-only step, which chooses among",
  ],
  [
    "cards.ts",
    "} has an AI step, which decides every row",
    "} has an online-only step, which decides every row",
  ],
  [
    "cards.ts",
    "asks the AI with a prompt this version of Crosswalk does not know. Choose the AI step again.",
    "asks an online-only step with a prompt this version of Crosswalk does not know. Choose the step again.",
  ],
  ["cards.ts", "(AI match)", "(online-only match)"],
  ["cards.ts", "which the AI can only compare", "which an online-only step can only compare"],
];
