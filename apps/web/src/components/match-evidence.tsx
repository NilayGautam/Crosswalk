"use client";

import type { MatchRule, Pairing } from "@crosswalk/contract";
import {
  type Cleaning,
  type MeasureCount,
  type MeasuredCleaning,
  suggestCleaning,
} from "@crosswalk/contract/folder";
import { applyCleaning, cleaningInUse, cleaningWords, evidencePairing } from "@/lib/evidence";
import { formatCount } from "@/lib/format";
import { useMeasure } from "@/lib/measure";
import { usePlan, useWorkspace } from "@/lib/workspace";
import { MeasuredNote, Question } from "./panel";
import { SmallButton } from "./plan-ui";
import { Skeleton } from "./ui";

type Measured = MeasureCount & { cleaning: MeasuredCleaning };

/**
 * Match evidence: how many near rows find a partner under each cleaning, as
 * the folder's command measured them, with the cleaning that fits best
 * suggested and applied with one click. Counts only.
 *
 * `pairing` is the match as it stands, by its own columns; `rule` its rule,
 * and `onApply` takes the rule cleaned as the chosen cleaning says.
 */
export function MatchEvidence({
  near,
  far,
  pairing,
  rule,
  onApply,
  disabled = false,
}: {
  near: string;
  far: string;
  pairing: Pairing | null;
  rule: MatchRule;
  onApply: (rule: MatchRule) => void;
  disabled?: boolean;
}) {
  const { sessionId } = useWorkspace();
  const plan = usePlan((state) => state.plan);
  const base = evidencePairing(pairing);
  const measured = useMeasure(sessionId, plan, near, far, base === null ? null : [base], true);
  if (base === null) {
    return null;
  }
  const counts =
    measured.status === "done"
      ? measured.counts.filter((count): count is Measured => count.cleaning !== undefined)
      : [];
  const suggestion = suggestCleaning(counts);
  const byCleaning = new Map<Cleaning, Measured>(
    counts.map((count) => [count.cleaning.cleaning, count]),
  );
  const best = suggestion.best === null ? undefined : byCleaning.get(suggestion.best);
  const passedOver =
    suggestion.passedOver === null ? undefined : byCleaning.get(suggestion.passedOver);
  const merging = new Set(suggestion.merging);
  const what = base.kind === "columns" && base.rule.kind === "name_match" ? "names" : "keys";
  const nearRows = counts[0]?.nearRows;

  return (
    <Question
      title="Which cleaning fits best?"
      hint={`Each cleaning is measured on both columns in full. Rows paired are the rows that find a partner; merged are the ${what} that meet more than one ${what === "names" ? "name" : "key"} written apart on the other side.`}
    >
      {measured.status === "failed" ? (
        <p className="text-xs font-medium text-rubric-deep">{measured.error}</p>
      ) : (
        <div className="border border-hair px-3 py-2" aria-busy={measured.status !== "done"}>
          <table className="w-full text-xs tabular-nums">
            <caption className="sr-only">Rows with a partner under each cleaning</caption>
            <thead>
              <tr className="text-mute">
                <th scope="col" className="pb-1 text-left font-semibold">
                  Cleaning
                </th>
                <th scope="col" className="pb-1 pl-2 text-right font-semibold whitespace-nowrap">
                  Rows paired
                </th>
                <th scope="col" className="pb-1 pl-2 text-right font-semibold whitespace-nowrap">
                  Merged
                </th>
              </tr>
            </thead>
            <tbody>
              {counts.length === 0
                ? [0, 1, 2, 3, 4].map((row) => (
                    <tr key={row}>
                      <td className="py-0.5">
                        <Skeleton className="h-3 w-24" />
                      </td>
                      <td className="py-0.5 pl-2">
                        <Skeleton className="ml-auto h-3 w-10" />
                      </td>
                      <td className="py-0.5 pl-2">
                        <Skeleton className="ml-auto h-3 w-6" />
                      </td>
                    </tr>
                  ))
                : counts.map((count) => {
                    const name = count.cleaning.cleaning;
                    const suggested = name === suggestion.best;
                    return (
                      <tr
                        key={name}
                        className={suggested ? "bg-wash font-semibold" : undefined}
                        aria-current={cleaningInUse(rule, count.cleaning) ? "true" : undefined}
                      >
                        <th
                          scope="row"
                          className={`py-0.5 pr-2 text-left ${suggested ? "font-semibold" : "font-normal"}`}
                        >
                          {cleaningWords(count.cleaning)}
                          {cleaningInUse(rule, count.cleaning) && (
                            <span className="ml-1.5 font-normal whitespace-nowrap text-mute">
                              in use
                            </span>
                          )}
                        </th>
                        {count.error === null ? (
                          <>
                            <td className="py-0.5 pl-2 text-right">
                              {formatCount(count.matchedRows)}
                            </td>
                            <td
                              className={`py-0.5 pl-2 text-right ${merging.has(name) ? "font-semibold text-rubric-deep" : ""}`}
                            >
                              {formatCount(count.multipleKeys ?? count.multipleRows)}
                            </td>
                          </>
                        ) : (
                          <td colSpan={2} className="py-0.5 pl-2 text-right text-rubric-deep">
                            {count.error}
                          </td>
                        )}
                      </tr>
                    );
                  })}
            </tbody>
          </table>
          {measured.status === "done" && nearRows !== undefined && (
            <p className="mt-1.5 text-xs text-mute">Of {formatCount(nearRows)} rows.</p>
          )}
          {measured.status === "done" &&
            (best === undefined ? (
              <p className="mt-2 text-xs font-medium">
                No cleaning finds a partner for any row, so none is suggested.
              </p>
            ) : (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <p className="mr-auto text-xs">
                  Suggested: <span className="font-semibold">{cleaningWords(best.cleaning)}</span>.
                  It pairs the most rows without merging {what}, with the fewest cleanings.
                  {cleaningInUse(rule, best.cleaning) && " It is in use."}
                </p>
                {!cleaningInUse(rule, best.cleaning) && (
                  <SmallButton
                    disabled={disabled}
                    onClick={() => onApply(applyCleaning(rule, best.cleaning))}
                  >
                    Use this cleaning
                  </SmallButton>
                )}
              </div>
            ))}
          {passedOver !== undefined && (
            <p
              role="note"
              className="mt-2 border border-rubric bg-rubric-wash px-3 py-2 text-xs font-medium text-ink"
            >
              {cleaningWords(passedOver.cleaning)} pairs{" "}
              {formatCount(passedOver.matchedRows - (best?.matchedRows ?? 0))} more rows, but it
              merges {formatCount(passedOver.multipleKeys ?? passedOver.multipleRows)} {what}{" "}
              written apart, so it is not suggested.
            </p>
          )}
          <MeasuredNote />
        </div>
      )}
    </Question>
  );
}
