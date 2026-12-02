"use client";

import { aiStepProblems, planProblems, proposedCount } from "@crosswalk/contract";
import type { RunRecord } from "@crosswalk/contract/folder";
import { useEffect, useMemo, useState } from "react";
import { plural } from "@/lib/format";
import { OFFLINE } from "@/lib/mode";
import { useOnlineOnly } from "@/lib/online-only";
import { addOutputFile } from "@/lib/plan-edit";
import type { RunFlow } from "@/lib/run-flow";
import { useCanvasUi, usePlan, usePlanChange, useWorkspace } from "@/lib/workspace";
import { OutputCard } from "./output-card";
import { PlusIcon, SmallButton } from "./plan-ui";
import { RunActions, RunView } from "./run-view";
import { Button, Problem, Skeleton } from "./ui";

/** Everything that stops a plan from running, in plain words. */
export function useRunBlockers(): {
  problems: string[];
  proposed: number;
  /** Steps that run only online, which an offline page cannot run: always empty online. */
  onlineOnly: string[];
  reason: string | null;
} {
  const { planDatasets } = useWorkspace();
  const plan = usePlan((state) => state.plan);
  const steps = useOnlineOnly().steps;
  return useMemo(() => {
    // Advice on what an online-only step may send cannot unblock a run here, and
    // would tell a person to take a confidential mark off, so it is left out.
    const sendAdvice = new Set(OFFLINE ? aiStepProblems(steps, plan.runChoices) : []);
    // With no file yet, the empty pane says how to make one, so that is not listed as a problem.
    const problems = planProblems(plan, planDatasets).filter(
      (problem) =>
        !sendAdvice.has(problem) &&
        (plan.outputs.length > 0 || !problem.startsWith("Make an output file")),
    );
    const proposed = proposedCount(plan);
    const onlineOnly = steps.map((step) => step.label);
    const reason =
      plan.outputs.length === 0
        ? "Make a file first, with the Output tool or New file."
        : proposed > 0
          ? `Accept or reject the ${proposed === 1 ? "dashed part" : `${proposed} dashed parts`} first.`
          : onlineOnly.length > 0
            ? `Run waits: ${onlineOnly.length === 1 ? "a step runs" : `${onlineOnly.length} steps run`} only online. Take ${onlineOnly.length === 1 ? "it" : "them"} out to run here.`
            : problems.length > 0
              ? `Fix the ${problems.length === 1 ? "problem" : `${problems.length} problems`} above first.`
              : null;
    return { problems, proposed, onlineOnly, reason };
  }, [plan, planDatasets, steps]);
}

/**
 * The output pane: every file the canvas makes, as output cards that cannot
 * be moved. It is fixed at the right edge, or along the bottom on a narrow
 * window, and holds no card until one is made. While an estimate or run is
 * shown, it takes the place of the cards and covers every file.
 */
export function OutputPane({ run }: { run: RunFlow }) {
  const status = usePlan((state) => state.status);
  const outputs = usePlan((state) => state.plan.outputs);
  const writable = usePlan((state) => state.writable);
  const change = usePlanChange();
  const currentFileId = useCanvasUi((state) => state.currentFileId);
  const setCurrentFile = useCanvasUi((state) => state.setCurrentFile);
  const [open, setOpen] = useState(false);
  const shown = run.shown;
  const shownId = shown?.id ?? null;

  // On a narrow window the body is folded away; an estimate or run opens it.
  useEffect(() => {
    if (shownId !== null) {
      setOpen(true);
    }
  }, [shownId]);

  // The Output tool fills the last file when the current one is gone, as on a canvas just opened.
  const current = outputs.some((file) => file.id === currentFileId)
    ? currentFileId
    : (outputs.at(-1)?.id ?? null);
  useEffect(() => {
    if (current !== currentFileId) {
      setCurrentFile(current);
    }
  }, [current, currentFileId, setCurrentFile]);

  const newFile = () => {
    const made: { id: string | null } = { id: null };
    change((plan) => {
      const result = addOutputFile(plan);
      made.id = result.id;
      return result.plan;
    });
    if (made.id !== null) {
      setCurrentFile(made.id);
      useCanvasUi.getState().setTool("output");
      useCanvasUi
        .getState()
        .announce("Made a new file. Click columns with the Output tool to fill it.");
      setOpen(true);
    }
  };

  return (
    <aside
      aria-labelledby="output-title"
      className="output-area relative z-10 flex min-h-0 shrink-0 flex-col border-ink bg-leaf max-md:max-h-[62%] max-md:border-t-2 md:w-[23.5rem] md:border-l-[3px] md:border-double lg:w-[25rem]"
    >
      <span className="output-arrow" aria-hidden="true" />
      <header className="double-rule flex items-center gap-3 px-4 pt-3 pb-2.5 sm:px-6">
        <div className="min-w-0 flex-1">
          <h2 id="output-title" className="text-lg leading-6 font-bold">
            Files
          </h2>
          <p className="text-xs text-mute" aria-live="polite">
            {outputs.length === 0
              ? "None yet"
              : `${plural(outputs.length, "file")}, written together in one run`}
          </p>
        </div>
        {shown === null && status === "ready" && (
          <SmallButton disabled={!writable} onClick={newFile}>
            <PlusIcon />
            <span className="ml-1">New file</span>
          </SmallButton>
        )}
        <SmallButton
          className="md:hidden"
          aria-expanded={open}
          aria-controls="output-body"
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "Hide" : "Show"}
        </SmallButton>
      </header>

      {/* Focusable while read-only, when it holds no enabled control, so it can still be scrolled by keys. */}
      <div
        id="output-body"
        tabIndex={writable ? undefined : 0}
        className={`min-h-0 flex-1 overflow-y-auto bg-paper outline-offset-[-2px] ${open ? "" : "max-md:hidden"}`}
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
          <div className="min-h-full bg-leaf pb-5">
            <ShownRun run={run} shown={shown} />
          </div>
        ) : outputs.length === 0 ? (
          <div className="flex flex-col items-start gap-3 px-4 pt-5 pb-6 sm:px-6">
            <p className="max-w-[44ch] text-sm">
              No file yet. Pick up the Output tool with{" "}
              <kbd className="font-sans font-semibold">O</kbd> and click a column on a card, or the
              strip above a card's columns to take all of them. Each file is made from one card's
              rows.
            </p>
            <Button disabled={!writable} onClick={newFile}>
              <PlusIcon />
              New file
            </Button>
          </div>
        ) : (
          // While the canvas's command is away nothing can be saved, so nothing can be edited.
          <fieldset disabled={!writable} className="contents">
            <ul aria-label="Output files" className="flex flex-col gap-4 px-4 pt-4 pb-6 sm:px-6">
              {outputs.map((file) => (
                <li key={file.id}>
                  <OutputCard file={file} current={file.id === current} />
                </li>
              ))}
            </ul>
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
      <Problem>The plan could not be loaded. {error}</Problem>
      <Button onClick={() => void store.getState().load()}>Try again</Button>
    </div>
  );
}

function RunFooter({ run, bodyShown }: { run: RunFlow; bodyShown: boolean }) {
  const { problems, onlineOnly, reason: planReason } = useRunBlockers();
  const reason =
    planReason ?? (run.going ? "An estimate or run is going. Wait for it to finish." : null);
  const className = `border-t-[3px] border-double border-ink bg-leaf px-4 pt-3 pb-3.5 sm:px-6 ${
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
      {onlineOnly.length > 0 && (
        <div className="mb-3">
          <h3 className="text-xs font-semibold">Online only</h3>
          <ul
            aria-label="Steps that run only online"
            className="mt-1 flex max-h-28 flex-col gap-1 overflow-y-auto text-xs font-medium max-md:max-h-20"
          >
            {onlineOnly.map((label) => (
              <li key={label} className="border border-ink bg-wash px-2 py-1">
                {label}
              </li>
            ))}
          </ul>
        </div>
      )}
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
              <li key={problem} className="border border-rubric bg-rubric-wash px-2 py-1">
                {problem}
              </li>
            ))}
          </ul>
        </div>
      )}
      {run.problem !== null && (
        <div className="mb-3">
          <Problem>{run.problem}</Problem>
        </div>
      )}
      {run.incompleteRun !== null && (
        <div className="mb-3 flex flex-col items-start gap-2 border border-ink px-2.5 py-2">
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
          {reason ?? "Every file is ready. Run estimates them first; nothing is written yet."}
        </p>
      </div>
    </footer>
  );
}
