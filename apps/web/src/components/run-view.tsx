"use client";

import {
  aiStepsOf,
  auditProblems,
  bringOvers,
  type Plan,
  type PlanDataset,
  PlanReader,
  STEP_LABELS,
} from "@crosswalk/contract";
import type { AuditReport, RunProgress, RunRecord, RunResult } from "@crosswalk/contract/folder";
import { useEffect, useMemo, useRef, useState } from "react";
import { everyStepAgreed, sendSteps } from "@/lib/ai-send";
import { accuracyLine, groupLines } from "@/lib/audit";
import { runFolderName } from "@/lib/examples";
import {
  decisionLine,
  formatBytes,
  formatCount,
  formatDuration,
  formatShare,
  plural,
} from "@/lib/format";
import { OFFLINE } from "@/lib/mode";
import { type RunFlow, staleReason } from "@/lib/run-flow";
import { useModels } from "@/lib/use-models";
import { usePlan, usePlanChange, useWorkspace } from "@/lib/workspace";
import { AiSendList } from "./ai-send";
import { AuditList } from "./audit-list";
import { ExamplesDialog } from "./examples-dialog";
import { Chip, SmallButton } from "./plan-ui";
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

/**
 * The AI steps of the plan on the canvas, with the columns each would send,
 * whether the person agreed to every one, and whether every name match that
 * needs an audit has one it can run. A plan with no AI step and no fuzzy
 * name match has nothing to agree to.
 */
function useAiSteps() {
  const plan = usePlan((state) => state.plan);
  const { planDatasets } = useWorkspace();
  const steps = useMemo(() => aiStepsOf(plan, planDatasets), [plan, planDatasets]);
  const audited = useMemo(
    () => auditProblems(plan, planDatasets).length === 0,
    [plan, planDatasets],
  );
  const sends = everyStepAgreed(sendSteps(steps, plan.runChoices));
  return { plan, steps, sends, audited, agreed: sends && audited };
}

const HEADINGS: Record<RunRecord["state"], (run: RunRecord) => string> = {
  estimating: () => "Estimating",
  estimated: () => "The estimate",
  running: () => "Writing the files",
  succeeded: () => "The files are written",
  failed: (run) => (run.kind === "estimate" ? "The estimate stopped" : "The run stopped"),
};

/**
 * The estimate or run in the output pane, in place of the files: what the
 * folder's command is doing, then what the files will hold or what they hold.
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
  const { planDatasets } = useWorkspace();
  const stale = useStale(flow, run, reason);
  const ai = useAiSteps();
  const models = useModels(!OFFLINE && ai.steps.length > 0);
  const change = usePlanChange();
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
                : "The crosswalk command is building the files in your folder."}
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
              Nothing is written yet. Written now, the files would hold:
            </p>
          )}
          <Figures result={run.result} plan={run.plan} datasets={planDatasets} />
          {!OFFLINE && ai.steps.length > 0 ? (
            <AiSendList
              steps={ai.steps}
              plan={ai.plan}
              onChange={change}
              registry={models}
              asked={run.result.aiMatches}
              rowsAsked={run.result.aiSteps}
            />
          ) : (
            <p className="mt-5 text-sm">
              {OFFLINE
                ? "No cell value leaves this computer. "
                : "This run has no AI steps, so no cell value is sent to an AI provider. "}
              The files are written in your folder by the crosswalk command, together in one run
              folder.
            </p>
          )}
          <AuditList
            plan={ai.plan}
            datasets={planDatasets}
            result={run.result}
            registry={models}
            onChange={change}
          />
        </>
      )}
      {run.state === "succeeded" && run.result !== null && (
        <>
          <p className="mt-4 text-sm">The files are in the folder where crosswalk is running:</p>
          {run.result.folder !== null && (
            <p className="mt-2 border border-ink bg-paper px-3 py-2 font-mono text-sm font-bold break-all">
              {run.result.folder}
            </p>
          )}
          <p className="mt-2 text-xs text-mute">
            The same folder holds the script that made them and a record of the run.
          </p>
          <Figures
            result={run.result}
            plan={run.plan}
            datasets={planDatasets}
            runFolder={run.result.folder === null ? null : runFolderName(run.result.folder)}
          />
        </>
      )}
      {run.state === "failed" && (
        <div className="mt-4 flex flex-col gap-2">
          <Problem>{run.error ?? "It stopped without saying why."}</Problem>
          {run.result !== null && (
            <Figures result={run.result} plan={run.plan} datasets={planDatasets} />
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
 * The counts of an estimate or a run: each file's size, each Bring over's
 * pairing, and the rows left after each step that removes rows, named from
 * the plan the run was made from. A run that wrote its folder offers to show
 * examples of each name match's decisions.
 */
function Figures({
  result,
  plan,
  datasets,
  runFolder = null,
}: {
  result: RunResult;
  plan: Plan;
  datasets: PlanDataset[];
  /** The run's folder in the canvas's runs/, once a run has written it; null for an estimate. */
  runFolder?: string | null;
}) {
  const reader = useMemo(() => new PlanReader(plan, datasets), [plan, datasets]);
  // The name match whose examples are being asked for, by its step.
  const [examplesOf, setExamplesOf] = useState<string | null>(null);
  const brings = useMemo(() => bringOvers(plan), [plan]);
  const stepLabel = (cardId: string, stepId: string) => {
    const steps = reader.card(cardId)?.card.steps ?? [];
    const index = steps.findIndex((step) => step.id === stepId);
    const step = steps[index];
    return step === undefined ? "A step" : `Step ${index + 1}, ${STEP_LABELS[step.tool]}`;
  };
  return (
    <>
      <h4 className="double-rule mt-5 pb-1.5 text-sm font-bold">Files</h4>
      <ul aria-label="Files" className="flex flex-col">
        {result.files.map((file) => {
          const name = `${file.fileName}.${file.format}`;
          return (
            <li key={file.outputId} className="border-b border-hair py-2.5">
              <p className="font-mono text-sm font-bold break-all">{name}</p>
              <dl className="mt-1 flex flex-col gap-0.5 text-sm" aria-label={name}>
                <Leader label="Made from">{reader.name(file.cardId)}</Leader>
                <Leader label="Rows">{formatCount(file.rows)}</Leader>
                <Leader label="Columns">{formatCount(file.columns)}</Leader>
              </dl>
              {file.path !== null && (
                <p className="mt-1.5 font-mono text-xs break-all text-mute">{file.path}</p>
              )}
            </li>
          );
        })}
      </ul>
      <dl className="mt-2 text-sm">
        <Leader label="Took">{formatDuration(result.seconds)}</Leader>
      </dl>
      {result.bringOvers.length > 0 && (
        <>
          <h4 className="double-rule mt-5 pb-1.5 text-sm font-bold">How rows paired</h4>
          <ul aria-label="How each Bring over paired rows" className="flex flex-col">
            {result.bringOvers.map((report) => {
              const bring = brings.find((item) => item.id === report.stepId);
              const decided = result.decisions.find((item) => item.stepId === report.stepId);
              const audit = result.audits.find((item) => item.stepId === report.stepId);
              const label =
                bring === undefined
                  ? "A Bring over that is no longer in the plan"
                  : `${reader.name(bring.far)} onto ${reader.name(report.cardId)}`;
              return (
                <li key={report.stepId} className="border-b border-hair py-2.5">
                  <div className="flex items-baseline gap-2 text-sm">
                    {bring !== undefined && (
                      <Chip
                        chip={{ kind: "match", number: bring.number, color: bring.color }}
                        label={`Bring over ${bring.number}`}
                      />
                    )}
                    <span className="min-w-0 break-words">{label}</span>
                  </div>
                  <dl className="mt-1.5 flex flex-col gap-0.5 text-sm" aria-label={label}>
                    <Leader label="Paired">{plural(report.matchedRows, "row")}</Leader>
                    <Leader label="Not paired">{plural(report.unmatchedRows, "row")}</Leader>
                    {report.multipleRows > 0 && (
                      <Leader label="More than one partner">
                        {plural(report.multipleRows, "row")}
                      </Leader>
                    )}
                    <Leader label="Pairing rate">
                      {report.nearRows === 0
                        ? "No rows to pair"
                        : formatShare(report.matchedRows / report.nearRows)}
                    </Leader>
                  </dl>
                  {decided !== undefined && (
                    <p className="mt-1 text-sm text-mute">{decisionLine(decided.bySource)}</p>
                  )}
                  {audit !== undefined && <AuditResult report={audit} label={label} />}
                  {decided !== undefined && runFolder !== null && (
                    <SmallButton
                      className="mt-2"
                      aria-haspopup="dialog"
                      aria-expanded={examplesOf === report.stepId}
                      onClick={() => setExamplesOf(report.stepId)}
                    >
                      See examples
                    </SmallButton>
                  )}
                  {decided !== undefined && runFolder !== null && examplesOf === report.stepId && (
                    <ExamplesDialog
                      runFolder={runFolder}
                      stepId={report.stepId}
                      bring={
                        bring === undefined ? null : { number: bring.number, color: bring.color }
                      }
                      far={bring === undefined ? "a removed card" : reader.name(bring.far)}
                      near={reader.name(report.cardId)}
                      matched={report.matchedRows}
                      unmatched={report.unmatchedRows}
                      audited={
                        audit === undefined
                          ? 0
                          : audit.groups.reduce((total, group) => total + group.sampled, 0)
                      }
                      onClose={() => setExamplesOf(null)}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {!OFFLINE && result.aiSteps.length > 0 && (
        <>
          <h4 className="double-rule mt-5 pb-1.5 text-sm font-bold">What the AI steps answered</h4>
          <ul aria-label="What each AI step answered" className="flex flex-col">
            {result.aiSteps.map((report) => {
              const audit = result.audits.find((item) => item.stepId === report.stepId);
              const label = `${reader.name(report.cardId)}: ${stepLabel(report.cardId, report.stepId)}`;
              return (
                <li key={report.stepId} className="border-b border-hair py-2.5 text-sm">
                  <p className="break-words">{label}</p>
                  <dl className="mt-1.5 flex flex-col gap-0.5" aria-label={label}>
                    {report.estimated ? (
                      <Leader label="Rows to ask about">{plural(report.rows, "row")}</Leader>
                    ) : (
                      <>
                        <Leader label={report.tool === "classify" ? "Put in a category" : "Found"}>
                          {plural(report.answered, "row")}
                        </Leader>
                        <Leader label="Left blank">{plural(report.blank, "row")}</Leader>
                      </>
                    )}
                    {report.nothing > 0 && (
                      <Leader label="Nothing to read">{plural(report.nothing, "row")}</Leader>
                    )}
                    <Leader label={report.estimated ? "Would ask" : "Asked the AI"}>
                      {report.estimated
                        ? plural(report.questions, "distinct row")
                        : `${plural(report.asked, "request")}, ${formatCount(report.cached)} from the AI cache`}
                    </Leader>
                  </dl>
                  {audit !== undefined && <AuditResult report={audit} label={label} />}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {result.rowsAfter.length > 0 && (
        <>
          <h4 className="double-rule mt-5 pb-1.5 text-sm font-bold">Rows kept</h4>
          <ol aria-label="Rows left after each step that removes rows" className="flex flex-col">
            {result.rowsAfter.map((item) => (
              <li key={item.stepId} className="border-b border-hair py-2.5 text-sm">
                <p className="break-words">
                  {reader.name(item.cardId)}: {stepLabel(item.cardId, item.stepId)}
                </p>
                <dl className="mt-1">
                  <Leader label="Rows left">{formatCount(item.rows)}</Leader>
                </dl>
              </li>
            ))}
          </ol>
        </>
      )}
    </>
  );
}

/**
 * A name match's audit under its counts: the accuracy with its interval, its
 * sample, and its judge, and each group's verdicts when the person opens it.
 */
function AuditResult({ report, label }: { report: AuditReport; label: string }) {
  const line = accuracyLine(report);
  const groups = groupLines(report);
  const tone = report.state === "failed" ? "text-rubric-deep" : "";
  if (report.state === "none" || groups.length === 0) {
    return <p className={`mt-1.5 text-sm ${tone}`}>{line}</p>;
  }
  return (
    <details className="group mt-1.5 text-sm">
      <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
        <span className={`font-semibold ${tone}`}>{line}</span>{" "}
        <span className="text-xs text-mute underline underline-offset-2 group-open:hidden">
          By group
        </span>
        <span className="hidden text-xs text-mute underline underline-offset-2 group-open:inline">
          Hide the groups
        </span>
      </summary>
      <dl className="mt-1.5 flex flex-col gap-1" aria-label={`Audit of ${label} by group`}>
        {groups.map((item) => (
          <div key={item.group} className="border-l-2 border-hair pl-2">
            <dt className="text-xs font-semibold">{item.group}</dt>
            <dd className="text-xs text-mute">{item.line}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** The foot of the output pane while an estimate or run is shown. */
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
  const { agreed, sends, audited } = useAiSteps();
  const going = run.state === "estimating" || run.state === "running";
  const fresh = run.state === "estimated" && stale === null;
  const back = run.state === "estimated" ? "Cancel" : "Back to the files";
  const blocked = !fresh && !going && reason !== null;
  return (
    <div className="flex flex-col gap-3">
      {flow.problem !== null && <Problem>{flow.problem}</Problem>}
      <div className="flex flex-wrap items-center gap-2">
        {going ? (
          <Button kind="primary" className="px-6" busy>
            {run.state === "estimating" ? "Estimating" : "Writing the files"}
          </Button>
        ) : fresh ? (
          <Button
            kind="primary"
            className="px-6"
            busy={flow.starting === "run"}
            busyLabel="Starting"
            disabled={!agreed}
            aria-describedby={agreed ? undefined : "run-agree-reason"}
            onClick={flow.write}
          >
            Write the files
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
      {fresh && !agreed && (
        <p id="run-agree-reason" className="text-xs text-mute">
          {OFFLINE || sends
            ? "Choose how each step is audited before writing the files."
            : !audited
              ? "Choose what each AI step sends and how each step is audited before writing the files."
              : "Choose what each AI step sends before writing the files."}
        </p>
      )}
      {blocked && (
        <p id="run-again-reason" className="text-xs text-mute">
          {reason}
        </p>
      )}
    </div>
  );
}
