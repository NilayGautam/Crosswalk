"use client";

import type { Dataset, Plan } from "@crosswalk/contract";
import type { RunProgress, RunRecord, RunResult } from "@crosswalk/contract/folder";
import { useEffect, useRef } from "react";
import { formatBytes, formatCount, formatDuration, formatShare, plural } from "@/lib/format";
import { type RunFlow, staleReason } from "@/lib/run-flow";
import { columnName, usePlan, useWorkspace } from "@/lib/workspace";
import { Chip } from "./plan-ui";
import { RuleText } from "./row-rules";
import { Button, Leader, Problem, Skeleton } from "./ui";

/** Why the shown estimate no longer describes the plan and its datasets, or null while it does. */
function useStale(flow: RunFlow, run: RunRecord, reason: string | null): string | null {
  const plan = usePlan((state) => state.plan);
  const { datasets } = useWorkspace();
  return staleReason({
    estimated: flow.estimated,
    estimatedAt: run.createdAt,
    plan,
    reason,
    datasets,
  });
}

const HEADINGS: Record<RunRecord["state"], (run: RunRecord) => string> = {
  estimating: () => "Estimating",
  estimated: () => "The estimate",
  running: () => "Writing the file",
  succeeded: () => "The file is written",
  failed: (run) => (run.kind === "estimate" ? "The estimate stopped" : "The run stopped"),
};

/**
 * The estimate or run in the output area, in place of the plan: what the
 * folder's command is doing, then what the file will hold or what it holds.
 */
export function RunView({
  flow,
  run,
  reason,
}: {
  flow: RunFlow;
  run: RunRecord;
  /** Why the plan cannot be estimated now, or null when it can. */
  reason: string | null;
}) {
  const { datasets } = useWorkspace();
  const stale = useStale(flow, run, reason);
  const heading = useRef<HTMLHeadingElement>(null);
  const title = HEADINGS[run.state](run);

  // The button that opened this view is gone, so focus goes to what replaced it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new estimate or run moves focus
  useEffect(() => {
    heading.current?.focus();
  }, [run.id]);

  return (
    <section aria-labelledby="run-title" className="px-4 pt-5 sm:px-6">
      <h3
        id="run-title"
        ref={heading}
        tabIndex={-1}
        className="double-rule pb-1.5 text-sm font-bold outline-offset-4"
      >
        {title}
      </h3>
      <p className="sr-only" aria-live="polite">
        {title}.
      </p>
      {(run.state === "estimating" || run.state === "running") && (
        <div className="mt-4 flex flex-col gap-2">
          {/* Only the step is announced; the figures change too often to be read out each time. */}
          <div className="flex flex-col gap-2" role="status">
            <p className="text-sm">
              {run.state === "estimating"
                ? "The crosswalk command is trying the plan on your files. Nothing is written yet."
                : "The crosswalk command is building the file in your folder."}
            </p>
            <p className="text-sm text-mute">{run.step === "" ? "Starting" : run.step}.</p>
          </div>
          {run.progress === null ? (
            <Skeleton className="h-1.5 w-full" />
          ) : (
            <Going progress={run.progress} />
          )}
        </div>
      )}
      {run.state === "estimated" && run.result !== null && (
        <>
          {stale !== null ? (
            <div className="mt-4">
              <Problem>{stale}</Problem>
            </div>
          ) : (
            <p className="mt-4 text-sm">
              Nothing is written yet. Written now, the file would hold:
            </p>
          )}
          <Figures result={run.result} plan={run.plan} datasets={datasets} />
          <p className="mt-5 text-sm">
            This run has no AI steps, so no data leaves your computer. The file is written in your
            folder by the crosswalk command.
          </p>
        </>
      )}
      {run.state === "succeeded" && run.result !== null && (
        <>
          <p className="mt-4 text-sm">The file is in the folder where crosswalk is running:</p>
          <p className="mt-2 border border-ink bg-paper px-3 py-2 font-mono text-sm font-bold break-all">
            {run.result.outputPath}
          </p>
          <p className="mt-2 text-xs text-mute">
            The same folder holds the script that made it and a record of the run.
          </p>
          <Figures result={run.result} plan={run.plan} datasets={datasets} />
        </>
      )}
      {run.state === "failed" && (
        <div className="mt-4 flex flex-col gap-2">
          <Problem>{run.error ?? "It stopped without saying why."}</Problem>
          {run.result !== null && (
            <Figures result={run.result} plan={run.plan} datasets={datasets} />
          )}
        </div>
      )}
    </section>
  );
}

/**
 * How far the folder's command has got, as it last reported: its steps,
 * rows, times, and what it has written.
 */
function Going({ progress }: { progress: RunProgress }) {
  const { stepsDone, stepsTotal } = progress;
  const steps = `${formatCount(stepsDone)} of ${formatCount(stepsTotal)}`;
  return (
    <>
      <div
        role="progressbar"
        aria-label="Steps done"
        aria-valuemin={0}
        aria-valuemax={stepsTotal}
        aria-valuenow={stepsDone}
        aria-valuetext={`${steps} steps`}
        className="h-1.5 w-full bg-hair"
      >
        <span
          className="block h-full bg-ink transition-[width] duration-300 motion-reduce:transition-none"
          style={{ width: `${stepsTotal === 0 ? 0 : (100 * stepsDone) / stepsTotal}%` }}
        />
      </div>
      <dl className="mt-1 flex flex-col gap-1 text-sm" aria-label="Progress">
        <Leader label="Steps done">{steps}</Leader>
        {progress.rows !== null && (
          <Leader label="Rows so far">{formatCount(progress.rows)}</Leader>
        )}
        <Leader label="Time so far">{formatDuration(progress.seconds)}</Leader>
        <Leader label="Time left">
          {progress.secondsLeft === null
            ? "Working it out"
            : `About ${formatDuration(progress.secondsLeft)}`}
        </Leader>
        {progress.outputBytes !== null && (
          <Leader label="Written so far">{formatBytes(progress.outputBytes)}</Leader>
        )}
        {progress.cachedSteps > 0 && (
          <Leader label="Reused from the cache">{plural(progress.cachedSteps, "step")}</Leader>
        )}
      </dl>
    </>
  );
}

/**
 * The counts of an estimate or a run: the file's size, each match, and each
 * row rule, named from the plan the run was made from.
 */
function Figures({
  result,
  plan,
  datasets,
}: {
  result: RunResult;
  plan: Plan;
  datasets: Dataset[];
}) {
  const nameOf = (id: string) =>
    datasets.find((item) => item.id === id)?.name ?? "a removed dataset";
  return (
    <>
      <dl className="mt-3 flex flex-col gap-1 text-sm" aria-label="The file">
        <Leader label="Rows">{formatCount(result.rows)}</Leader>
        <Leader label="Columns">{formatCount(result.columns)}</Leader>
        <Leader label="Took">{formatDuration(result.seconds)}</Leader>
      </dl>
      {result.matches.length > 0 && (
        <>
          <h4 className="double-rule mt-5 pb-1.5 text-sm font-bold">Matches</h4>
          <ul aria-label="Matches" className="flex flex-col">
            {result.matches.map((report) => {
              const match = plan.matches.find((item) => item.id === report.matchId);
              const label = match === undefined ? "A match" : `Match ${match.number}`;
              return (
                <li key={report.matchId} className="border-b border-hair py-2.5">
                  <div className="flex items-baseline gap-2 text-sm">
                    {match !== undefined && (
                      <Chip
                        chip={{ kind: "match", number: match.number, color: match.color }}
                        label={label}
                      />
                    )}
                    <span className="min-w-0 break-words">
                      {match === undefined ? (
                        label
                      ) : (
                        <>
                          <span className="font-mono">{columnName(match.left.column)}</span> of{" "}
                          <span className="font-mono">{nameOf(match.left.datasetId)}</span> with{" "}
                          <span className="font-mono">{columnName(match.right.column)}</span> of{" "}
                          <span className="font-mono">{nameOf(match.right.datasetId)}</span>
                        </>
                      )}
                    </span>
                  </div>
                  <dl className="mt-1.5 flex flex-col gap-0.5 text-sm" aria-label={label}>
                    <Leader label="Matched">{plural(report.matchedRows, "row")}</Leader>
                    <Leader label="No match">{plural(report.unmatchedRows, "row")}</Leader>
                    {report.multipleRows > 0 && (
                      <Leader label="More than one match">
                        {plural(report.multipleRows, "row")}
                      </Leader>
                    )}
                    <Leader label="Match rate">
                      {report.nearRows === 0
                        ? "No rows to match"
                        : formatShare(report.matchedRows / report.nearRows)}
                    </Leader>
                  </dl>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {result.rowsAfterRules.length > 0 && (
        <>
          <h4 className="double-rule mt-5 pb-1.5 text-sm font-bold">Rows kept</h4>
          <ol aria-label="Rows kept by each rule" className="flex flex-col">
            {result.rowsAfterRules.map((rows, index) => {
              const rule = plan.output.rows[index];
              return (
                // The rules are reported in order, and the order is all that tells them apart.
                // biome-ignore lint/suspicious/noArrayIndexKey: see above
                <li key={index} className="border-b border-hair py-2.5 text-sm">
                  <p className="break-words">
                    {index + 1}.{" "}
                    {rule === undefined ? (
                      "A row rule"
                    ) : (
                      <RuleText rule={rule} datasets={datasets} />
                    )}
                  </p>
                  <dl className="mt-1">
                    <Leader label="Rows left">{formatCount(rows)}</Leader>
                  </dl>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </>
  );
}

/** The foot of the output area while an estimate or run is shown. */
export function RunActions({
  flow,
  run,
  reason,
}: {
  flow: RunFlow;
  run: RunRecord;
  /** Why the plan cannot be estimated now, or null when it can. */
  reason: string | null;
}) {
  const stale = useStale(flow, run, reason);
  const going = run.state === "estimating" || run.state === "running";
  const fresh = run.state === "estimated" && stale === null;
  const back = run.state === "estimated" ? "Cancel" : "Back to the plan";
  const blocked = !fresh && !going && reason !== null;
  return (
    <div className="flex flex-col gap-3">
      {flow.problem !== null && <Problem>{flow.problem}</Problem>}
      <div className="flex flex-wrap items-center gap-2">
        {going ? (
          <Button kind="primary" className="px-6" busy>
            {run.state === "estimating" ? "Estimating" : "Writing the file"}
          </Button>
        ) : fresh ? (
          <Button
            kind="primary"
            className="px-6"
            busy={flow.starting === "run"}
            busyLabel="Starting"
            onClick={flow.write}
          >
            Write the file
          </Button>
        ) : (
          <Button
            kind="primary"
            className="px-6"
            disabled={blocked}
            aria-describedby={blocked ? "run-again-reason" : undefined}
            busy={flow.starting === "estimate"}
            busyLabel="Starting"
            onClick={flow.estimate}
          >
            {run.state === "succeeded"
              ? "Run again"
              : run.state === "failed"
                ? "Try again"
                : "Estimate again"}
          </Button>
        )}
        <Button onClick={flow.close}>{back}</Button>
      </div>
      {blocked && (
        <p id="run-again-reason" className="text-xs text-mute">
          {reason}
        </p>
      )}
    </div>
  );
}
