import type { PairsAnswer } from "@crosswalk/contract/folder";
import { formatCount } from "./format";

/**
 * What the button says once the command has drawn sample pairs: how many it
 * opened, or wrote when it could not open them, out of how many the pairing
 * makes, and in which file, and that it is text when a cell begins like a
 * spreadsheet formula; `short` is the lead without how many there are, for a
 * card. Null for an answer that says why there are none.
 */
export function pairsResult(
  answer: PairsAnswer,
): { lead: string; short: string; fileName: string; tail: string } | null {
  if (!answer.ok) {
    return null;
  }
  const pairs = `${formatCount(answer.pairs)} ${answer.pairs === 1 ? "pair" : "pairs"}`;
  const of =
    answer.pairs === answer.total ? "every pair there is" : `of ${formatCount(answer.total)}`;
  const asText = answer.asText
    ? " It is text, since some cells begin like a spreadsheet formula, so every value stays as written."
    : "";
  return answer.opened
    ? {
        lead: `Opened ${pairs}, ${of}, in`,
        short: `Opened ${pairs} in`,
        fileName: answer.fileName,
        tail: `on your computer.${asText}`,
      }
    : {
        lead: `Wrote ${pairs}, ${of}, in`,
        short: `Wrote ${pairs} in`,
        fileName: answer.fileName,
        tail: `on your computer. Open it from the canvas's sample-pairs folder.${asText}`,
      };
}
