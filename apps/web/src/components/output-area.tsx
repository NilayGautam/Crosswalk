"use client";

import {
  OUTPUT_FORMATS,
  type OutputFormat,
  type Plan,
  planFormulaProblems,
  planProblems,
  proposedCount,
} from "@crosswalk/contract";
import type { RunRecord } from "@crosswalk/contract/folder";
import { useEffect, useMemo, useState } from "react";
import { plural } from "@/lib/format";
import {
  acceptFile,
  acceptMainDataset,
  acceptRowUnit,
  rejectFile,
  rejectMainDataset,
  rejectRowUnit,
  removeMatch,
  setMainDataset,
  setOutput,
} from "@/lib/plan-edit";
import { readPlan } from "@/lib/plan-reading";
import type { RunFlow } from "@/lib/run-flow";
import { useCanvasUi, usePlan, usePlanChange, useWorkspace } from "@/lib/workspace";
import { OutputColumns } from "./output-columns";
import { ProposedControls, Section, SmallButton } from "./plan-ui";
import { RowRules, SortOrder } from "./row-rules";
import { RunActions, RunView } from "./run-view";
import { Button, Problem, Skeleton } from "./ui";

const FORMAT_NAMES: Record<OutputFormat, string> = {
  csv: "CSV",
  xlsx: "Excel workbook",
  dta: "Stata",
};

const FIELD = "h-9 w-full min-w-0 border border-ink bg-leaf px-2.5 text-sm";

/** Everything that stops a plan from running, in plain words. */
function useRunBlockers(): { problems: string[]; proposed: number; reason: string | null } {
  const { datasets } = useWorkspace();
  const plan = usePlan((state) => state.plan);
  return useMemo(() => {
    const problems = [
      ...planProblems(
        plan,
        datasets.map((dataset) => ({
          id: dataset.id,
          columns: dataset.columns.map((column) => column.name),
        })),
      ),
      ...planFormulaProblems(
        plan,
        datasets.map((dataset) => ({
          id: dataset.id,
          name: dataset.name,
          columns: dataset.columns.map((column) => column.name),
        })),
      ),
    ];
    const proposed = proposedCount(plan);
    const reason =
      proposed > 0
        ? `Accept or reject the ${proposed === 1 ? "dashed part" : `${proposed} dashed parts`} first.`
        : problems.length > 0
          ? `Fix the ${problems.length === 1 ? "problem" : `${problems.length} problems`} above first.`
          : null;
    return { problems, proposed, reason };
  }, [plan, datasets]);
}

/**
 * The output area: the one file the canvas leads into, described as a file.
 * It is fixed at the right edge, or along the bottom on a narrow window.
 * While an estimate or run is shown, it takes the place of the plan.
 */
export function OutputArea({ run }: { run: RunFlow }) {
  const status = usePlan((state) => state.status);
  const fileName = usePlan((state) => state.plan.output.fileName);
  const format = usePlan((state) => state.plan.output.format);
  const columnCount = usePlan((state) => state.plan.output.columns.length);
  const relayout = useCanvasUi((state) => state.relayout);
  const [open, setOpen] = useState(false);
  const shown = run.shown;
  const shownId = shown?.id ?? null;
  const writable = usePlan((state) => state.writable);

  // On a narrow window the body is folded away; an estimate or run opens it.
  useEffect(() => {
    if (shownId !== null) {
      setOpen(true);
    }
  }, [shownId]);

  return (
    <aside
      aria-labelledby="output-title"
      className="output-area relative z-10 flex min-h-0 shrink-0 flex-col border-ink bg-leaf max-md:max-h-[62%] max-md:border-t-2 md:w-[23.5rem] md:border-l-[3px] md:border-double lg:w-[25rem]"
    >
      <span className="output-arrow" aria-hidden="true" />
      <header className="double-rule flex items-end gap-3 px-4 pt-3 pb-2.5 sm:px-6">
        <div className="min-w-0 flex-1">
          <p className="text-xs text-mute">The canvas leads into</p>
          <h2 id="output-title" className="text-lg leading-6 font-bold">
            The output file
          </h2>
          <p className="truncate font-mono text-sm" aria-live="polite">
            {fileName}.{format}
            <span className="ml-2 font-sans text-xs text-mute">
              {plural(columnCount, "column")}
            </span>
          </p>
        </div>
        <SmallButton
          className="md:hidden"
          aria-expanded={open}
          aria-controls="output-body"
          onClick={() => setOpen((current) => !current)}
        >
          {open ? "Hide" : "Show"}
        </SmallButton>
      </header>

      {/* Focusable while read-only, when it holds no enabled control, so it can still be scrolled by keys. */}
      <div
        id="output-body"
        tabIndex={writable ? undefined : 0}
        className={`min-h-0 flex-1 overflow-y-auto pb-5 outline-offset-[-2px] ${open ? "" : "max-md:hidden"}`}
        onScroll={relayout}
      >
        {status === "loading" ? (
          <div
            className="flex flex-col gap-3 px-6 pt-5"
            role="status"
            aria-label="Loading the plan"
          >
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        ) : status === "error" ? (
          <div className="px-6 pt-5">
            <PlanError />
          </div>
        ) : shown !== null ? (
          <ShownRun run={run} shown={shown} />
        ) : (
          // While the canvas's command is away nothing can be saved, so nothing can be edited.
          <fieldset disabled={!writable} className="contents">
            <PlainReading />
            <FileSection />
            <OutputColumns />
            <RowRules />
            <SortOrder />
          </fieldset>
        )}
      </div>

      {status === "ready" && <RunFooter run={run} bodyShown={open} />}
    </aside>
  );
}

function ShownRun({ run, shown }: { run: RunFlow; shown: RunRecord }) {
  const { reason } = useRunBlockers();
  return <RunView flow={run} run={shown} reason={reason} />;
}

function PlanError() {
  const error = usePlan((state) => state.error);
  const { store } = useWorkspace();
  return (
    <div className="flex flex-col items-start gap-3">
      <p
        role="alert"
        className="border border-rubric bg-rubric-wash px-3 py-2.5 text-sm font-medium text-rubric-deep"
      >
        The plan could not be loaded. {error}
      </p>
      <Button onClick={() => void store.getState().load()}>Try again</Button>
    </div>
  );
}

function FileSection() {
  const { datasets } = useWorkspace();
  const output = usePlan((state) => state.plan.output);
  const change = usePlanChange();
  const [draftName, setDraftName] = useState<string | null>(null);
  const nameValue = draftName ?? output.fileName;
  const nameProblem =
    nameValue.trim() === ""
      ? "Give the file a name."
      : /[/\\:*?"<>|]/.test(nameValue)
        ? 'A file name cannot contain / \\ : * ? " < > |'
        : null;
  const mainMissing =
    output.mainDatasetId !== null && !datasets.some((item) => item.id === output.mainDatasetId);
  const recommended = output.proposedMainDataset?.datasetId ?? null;

  return (
    <Section id="output-file" title="The file">
      <div className="flex flex-col gap-3">
        <div className="flex items-end gap-2">
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-xs font-semibold">File name</span>
            <input
              className={`${FIELD} font-mono ${nameProblem === null ? "" : "border-rubric"}`}
              maxLength={120}
              value={nameValue}
              aria-invalid={nameProblem !== null || undefined}
              onChange={(event) => {
                const value = event.target.value;
                setDraftName(value);
                if (value.trim() !== "" && !/[/\\:*?"<>|]/.test(value)) {
                  change((plan) => setOutput(plan, { fileName: value.trim() }));
                }
              }}
              onBlur={() => setDraftName(null)}
            />
          </label>
          <label className="flex w-48 shrink-0 flex-col gap-1">
            <span className="text-xs font-semibold">Format</span>
            <select
              className={FIELD}
              value={output.format}
              onChange={(event) =>
                change((plan) => setOutput(plan, { format: event.target.value as OutputFormat }))
              }
            >
              {OUTPUT_FORMATS.map((format) => (
                <option key={format} value={format}>
                  .{format}, {FORMAT_NAMES[format]}
                </option>
              ))}
            </select>
          </label>
        </div>
        {nameProblem !== null && (
          <p className="-mt-2 text-xs font-medium text-rubric-deep">{nameProblem}</p>
        )}
        <FileProposal />
        <label className="flex flex-col gap-1">
          <span className="text-xs font-semibold">Rows start from</span>
          <select
            className={`${FIELD} font-mono ${recommended === null ? "" : "border-dashed"}`}
            value={output.mainDatasetId ?? ""}
            onChange={(event) =>
              change((plan) =>
                setMainDataset(plan, event.target.value === "" ? null : event.target.value),
              )
            }
          >
            <option value="">Choose the main dataset</option>
            {mainMissing && output.mainDatasetId !== null && (
              <option value={output.mainDatasetId}>A dataset that was removed</option>
            )}
            {datasets.map((dataset) => (
              <option key={dataset.id} value={dataset.id}>
                {dataset.id === recommended ? `${dataset.name} (recommended)` : dataset.name}
              </option>
            ))}
          </select>
          <span className="text-xs text-mute">
            The main dataset. Every other dataset is joined to its rows.
          </span>
        </label>
        <MainDatasetProposal />
        <label className="flex flex-col gap-1">
          <span className="text-xs font-semibold">One row is</span>
          <input
            className={`${FIELD} ${output.proposedRowUnit === undefined ? "" : "border-dashed"}`}
            maxLength={200}
            placeholder="For example, one case, or one firm in one year"
            value={output.rowUnit}
            onChange={(event) => change((plan) => setOutput(plan, { rowUnit: event.target.value }))}
          />
        </label>
        <RowUnitProposal />
      </div>
    </Section>
  );
}

/** A new name and format someone else proposed, dashed until it is accepted or rejected. */
function FileProposal() {
  const proposal = usePlan((state) => state.plan.output.proposedFile);
  const change = usePlanChange();
  if (proposal === undefined) {
    return null;
  }
  return (
    <div data-file-proposal className="-mt-1 border border-dashed border-ink px-2.5 py-2">
      <p className="text-sm break-words">
        Write it as <span className="font-mono">{`${proposal.fileName}.${proposal.format}`}</span>,{" "}
        {FORMAT_NAMES[proposal.format]}, instead.
      </p>
      <div className="mt-1.5">
        <ProposedControls
          what="the file name and format"
          onAccept={() => change(acceptFile)}
          onReject={() => change(rejectFile)}
        />
      </div>
    </div>
  );
}

/** The main dataset someone else proposed while none was chosen, dashed until it is settled. */
function MainDatasetProposal() {
  const { datasets } = useWorkspace();
  const proposal = usePlan((state) => state.plan.output.proposedMainDataset);
  const change = usePlanChange();
  if (proposal === undefined) {
    return null;
  }
  const name =
    datasets.find((item) => item.id === proposal.datasetId)?.name ??
    "A dataset that is no longer on the canvas";
  return (
    <div data-main-proposal className="-mt-1 border border-dashed border-ink px-2.5 py-2">
      <p className="text-sm break-words">
        Start from every row of <span className="font-mono">{name}</span> (recommended).
      </p>
      <div className="mt-1.5">
        <ProposedControls
          what="the main dataset"
          onAccept={() => change(acceptMainDataset)}
          onReject={() => change(rejectMainDataset)}
        />
      </div>
    </div>
  );
}

/** What one row is, in words someone else proposed, dashed until it is settled. */
function RowUnitProposal() {
  const proposal = usePlan((state) => state.plan.output.proposedRowUnit);
  const change = usePlanChange();
  if (proposal === undefined) {
    return null;
  }
  return (
    <div data-row-unit-proposal className="-mt-1 border border-dashed border-ink px-2.5 py-2">
      <p className="text-sm break-words">One row is {proposal.rowUnit} (recommended).</p>
      <div className="mt-1.5">
        <ProposedControls
          what="what one row is"
          onAccept={() => change(acceptRowUnit)}
          onReject={() => change(rejectRowUnit)}
        />
      </div>
    </div>
  );
}

function PlainReading() {
  const { datasets } = useWorkspace();
  const plan = usePlan((state) => state.plan);
  const sentences = useMemo(() => readPlan(plan, datasets), [plan, datasets]);
  return (
    <details className="reading mx-4 mt-4 border border-ink sm:mx-6">
      <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm font-semibold hover:bg-wash">
        <span className="reading-mark" aria-hidden="true" />
        Read the plan in plain words
      </summary>
      <ol className="flex list-decimal flex-col gap-1.5 border-t border-hair py-2.5 pr-3 pl-8 text-sm">
        {sentences.map((sentence) => (
          <li key={sentence}>{sentence}</li>
        ))}
      </ol>
    </details>
  );
}

/** Matches that can no longer be drawn, because a dataset they join was removed. */
function brokenMatches(plan: Plan, datasetIds: Set<string>) {
  return plan.matches.filter(
    (match) => !datasetIds.has(match.left.datasetId) || !datasetIds.has(match.right.datasetId),
  );
}

function RunFooter({ run, bodyShown }: { run: RunFlow; bodyShown: boolean }) {
  const { datasets } = useWorkspace();
  const plan = usePlan((state) => state.plan);
  const change = usePlanChange();
  const { problems, reason: planReason } = useRunBlockers();
  const broken = brokenMatches(plan, new Set(datasets.map((item) => item.id)));
  const reason =
    planReason ?? (run.going ? "An estimate or run is going. Wait for it to finish." : null);
  const className = `border-t-[3px] border-double border-ink px-4 pt-3 pb-3.5 sm:px-6 ${
    bodyShown ? "" : "max-md:border-t-0"
  }`;
  if (run.shown !== null) {
    return (
      <footer className={className}>
        <RunActions flow={run} run={run.shown} reason={planReason} />
      </footer>
    );
  }
  return (
    <footer className={className}>
      {problems.length > 0 && (
        <div className="mb-3">
          <h3 className="text-xs font-semibold">
            {problems.length === 1 ? "1 problem" : `${problems.length} problems`} to fix
          </h3>
          <ul
            aria-label="Problems with the plan"
            className="mt-1 flex max-h-28 flex-col gap-1 overflow-y-auto text-xs font-medium text-rubric-deep max-md:max-h-20"
          >
            {problems.map((problem) => (
              <li key={problem} className="border-l-2 border-rubric pl-2">
                {problem}
              </li>
            ))}
          </ul>
          {broken.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {broken.map((match) => (
                <SmallButton
                  key={match.id}
                  onClick={() => change((current) => removeMatch(current, match.id))}
                >
                  Remove match {match.number}
                </SmallButton>
              ))}
            </div>
          )}
        </div>
      )}
      {run.problem !== null && (
        <div className="mb-3">
          <Problem>{run.problem}</Problem>
        </div>
      )}
      {run.incompleteRun !== null && (
        <div className="mb-3 flex flex-col items-start gap-2 border-l-2 border-ink pl-2.5">
          <p className="text-sm">
            The run in{" "}
            <span className="font-mono font-bold break-all">runs/{run.incompleteRun}</span>, in the
            canvas's folder, did not finish. Resuming it reuses the steps it worked out.
          </p>
          <SmallButton
            disabled={reason !== null}
            aria-describedby="run-reason"
            onClick={run.resume}
          >
            Resume the run
          </SmallButton>
        </div>
      )}
      <div className="flex items-center gap-3">
        <Button
          kind="primary"
          className="shrink-0 px-6"
          disabled={reason !== null}
          aria-describedby="run-reason"
          onClick={run.estimate}
        >
          Run
        </Button>
        <p id="run-reason" className="text-xs text-mute">
          {reason ?? "The plan is complete and ready to run."}
        </p>
      </div>
    </footer>
  );
}
