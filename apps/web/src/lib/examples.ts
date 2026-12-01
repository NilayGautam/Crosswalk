import { EXAMPLES_MAX, type ExamplesAnswer } from "@crosswalk/contract/folder";
import { formatCount, readWhole } from "./format";

/** How many examples a field asks for, or why it cannot be asked, in plain words. */
export function readExampleCount(text: string): { count: number } | { problem: string } {
  const count = readWhole(text);
  if (count === null) {
    return { problem: "Type a whole number of examples." };
  }
  if (count < 1 || count > EXAMPLES_MAX) {
    return { problem: `Ask for between 1 and ${formatCount(EXAMPLES_MAX)} examples.` };
  }
  return { count };
}

/**
 * What the dialog says once the command has drawn the examples: how many it
 * opened, or wrote when it could not open them, and in which file. Null for
 * an answer that says why there are none, which the dialog shows as a problem.
 */
export function examplesResult(
  answer: ExamplesAnswer,
): { opened: boolean; lead: string; fileName: string; tail: string } | null {
  if (!answer.ok) {
    return null;
  }
  const count = answer.matches + answer.noMatches;
  const examples = `${formatCount(count)} ${count === 1 ? "example" : "examples"}`;
  return answer.opened
    ? {
        opened: true,
        lead: `Opened ${examples} in`,
        fileName: answer.fileName,
        tail: "on your computer.",
      }
    : {
        opened: false,
        lead: `Wrote ${examples} in`,
        fileName: answer.fileName,
        tail: "on your computer. Open it from the run's examples folder.",
      };
}

/** How many of each kind the file holds, when it holds both, in one plain line; null otherwise. */
export function examplesSplit(answer: ExamplesAnswer): string | null {
  if (!answer.ok || answer.matches === 0 || answer.noMatches === 0) {
    return null;
  }
  const matches = `${formatCount(answer.matches)} ${answer.matches === 1 ? "match" : "matches"}`;
  const none = `${formatCount(answer.noMatches)} with no match`;
  return `${matches} and ${none}.`;
}

/** The name of a run's folder in the canvas's runs/, from the run's folder as the result gives it. */
export function runFolderName(folder: string): string {
  return (
    folder
      .split("/")
      .filter((part) => part !== "")
      .at(-1) ?? folder
  );
}
