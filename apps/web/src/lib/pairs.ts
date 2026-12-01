import type { PairsAnswer } from "@crosswalk/contract/folder";
import { formatCount } from "./format";

/**
 * What the button says once the command has drawn sample pairs: how many it
 * opened, or wrote when it could not open them, out of how many the pairing
 * makes, and in which file, and that it is text, opened in a text editor, when
 * a cell begins like a spreadsheet formula; `short` is the lead without how many
 * there are, for a card, and `advice` is what a card adds when a text sample
 * could not be opened. Null for an answer that says why there are none.
 */
export function pairsResult(
  answer: PairsAnswer,
): { lead: string; short: string; fileName: string; tail: string; advice: string | null } | null {
  if (!answer.ok) {
    return null;
  }
  const pairs = `${formatCount(answer.pairs)} ${answer.pairs === 1 ? "pair" : "pairs"}`;
  const of =
    answer.pairs === answer.total ? "every pair there is" : `of ${formatCount(answer.total)}`;
  const verb = answer.opened ? "Opened" : "Wrote";
  const why = "since some cells begin like a spreadsheet formula";
  const opened = answer.asText
    ? `in a text editor on your computer. It is text, ${why}, so every value stays as written.`
    : "on your computer.";
  const written = answer.asText
    ? `on your computer. Open it in a text editor, not a spreadsheet, from the canvas's sample-pairs folder, ${why}.`
    : "on your computer. Open it from the canvas's sample-pairs folder.";
  return {
    lead: `${verb} ${pairs}, ${of}, in`,
    short: `${verb} ${pairs} in`,
    fileName: answer.fileName,
    tail: answer.opened ? opened : written,
    advice: answer.asText && !answer.opened ? "Open it in a text editor, not a spreadsheet." : null,
  };
}
