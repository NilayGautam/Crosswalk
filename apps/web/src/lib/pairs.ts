import type { PairsAnswer } from "@crosswalk/contract/folder";
import { formatCount } from "./format";

/**
 * What the button says once the command has drawn sample pairs: how many it
 * opened, or wrote when it could not open them, out of how many the pairing
 * makes, and in which file; `short` is the lead without how many there are,
 * for a card. Null for an answer that says why there are none.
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
  return answer.opened
    ? {
        lead: `Opened ${pairs}, ${of}, in`,
        short: `Opened ${pairs} in`,
        fileName: answer.fileName,
        tail: "on your computer.",
      }
    : {
        lead: `Wrote ${pairs}, ${of}, in`,
        short: `Wrote ${pairs} in`,
        fileName: answer.fileName,
        tail: "on your computer. Open it from the canvas's sample-pairs folder.",
      };
}
