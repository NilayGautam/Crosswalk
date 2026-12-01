"use client";

import {
  EXAMPLES_DEFAULT,
  EXAMPLES_MAX,
  type ExampleKind,
  type ExamplesAnswer,
} from "@crosswalk/contract/folder";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { examplesResult, examplesSplit, readExampleCount } from "@/lib/examples";
import { formatCount, plural } from "@/lib/format";
import { usePlan, useWorkspace } from "@/lib/workspace";
import { Choice, Input, Question, ToolPanel } from "./panel";
import { Chip } from "./plan-ui";
import { Button, Notice, Problem } from "./ui";

type Asked =
  | { status: "idle" }
  | { status: "drawing" }
  | { status: "done"; answer: ExamplesAnswer }
  | { status: "failed"; error: string };

const NOT_CONNECTED =
  "The crosswalk command for this canvas is not connected, so no examples can be drawn. Start crosswalk in its folder again.";

/**
 * Asks how many examples of a finished run's name match to see, and which
 * kind, then has the folder's command draw them at random from the run's
 * decisions and open them on the person's computer. Only the file's name and
 * the counts come back; no example passes through Crosswalk.
 */
export function ExamplesDialog({
  runFolder,
  stepId,
  bring,
  far,
  near,
  matched,
  unmatched,
  audited = 0,
  onClose,
}: {
  /** The run's folder in the canvas's runs/. */
  runFolder: string;
  stepId: string;
  /** The Bring over's chip, when it is still in the plan. */
  bring: { number: number; color: number } | null;
  /** The names of the two cards it paired: the one it brought from, and the one it brought onto. */
  far: string;
  near: string;
  matched: number;
  unmatched: number;
  /** The rows the run's audit sampled, which can be seen with their verdicts. */
  audited?: number;
  onClose: () => void;
}) {
  const { sessionId } = useWorkspace();
  const connected = usePlan((state) => state.writable);
  const [kind, setKind] = useState<ExampleKind>("both");
  const [text, setText] = useState(String(EXAMPLES_DEFAULT));
  const [touched, setTouched] = useState(false);
  const [asked, setAsked] = useState<Asked>({ status: "idle" });
  const read = readExampleCount(text);
  const said = useRef<HTMLDivElement>(null);
  // The button pressed is turned off while the examples are drawn, so focus goes to what they say.
  useEffect(() => {
    if (asked.status === "done" || asked.status === "failed") {
      said.current?.focus();
    }
  }, [asked.status]);
  const name = bring === null ? "this name match" : `Bring over ${bring.number}`;
  const available =
    kind === "match"
      ? matched
      : kind === "no_match"
        ? unmatched
        : kind === "audited"
          ? audited
          : matched + unmatched;
  const blocked = !connected
    ? "Start crosswalk in the folder to draw examples."
    : "problem" in read
      ? read.problem
      : available === 0
        ? "There are no rows of this kind to show."
        : null;

  const draw = () => {
    if (!("count" in read)) {
      setTouched(true);
      return;
    }
    setAsked({ status: "drawing" });
    api.examples(sessionId, { runFolder, stepId, kind, count: read.count }).then(
      (answer) => setAsked({ status: "done", answer }),
      (error: unknown) =>
        setAsked({
          status: "failed",
          error: error instanceof Error ? error.message : "The examples could not be drawn.",
        }),
    );
  };

  const result = asked.status === "done" ? examplesResult(asked.answer) : null;
  const split = asked.status === "done" ? examplesSplit(asked.answer) : null;
  const problem =
    asked.status === "failed"
      ? asked.error
      : asked.status === "done" && !asked.answer.ok
        ? asked.answer.error
        : !connected
          ? NOT_CONNECTED
          : null;

  return (
    <ToolPanel
      label={`See examples of ${name}`}
      title={
        <span className="flex items-center gap-2">
          {bring !== null && (
            <Chip
              chip={{ kind: "match", number: bring.number, color: bring.color }}
              label={`Bring over ${bring.number}`}
            />
          )}
          <span>See examples</span>
        </span>
      }
      subtitle={
        <>
          <span className="font-mono">{far}</span> onto <span className="font-mono">{near}</span>
        </>
      }
      placement="pane"
      onClose={onClose}
      foot={
        <>
          {blocked !== null && (
            <p id="examples-reason" className="mr-auto text-xs text-mute">
              {blocked}
            </p>
          )}
          <Button onClick={onClose}>{asked.status === "done" ? "Close" : "Cancel"}</Button>
          <Button
            kind="primary"
            disabled={blocked !== null}
            aria-describedby={blocked !== null ? "examples-reason" : undefined}
            busy={asked.status === "drawing"}
            busyLabel="Drawing"
            onClick={draw}
          >
            {result === null ? "Open the examples" : "Draw others"}
          </Button>
        </>
      }
    >
      <Question
        title="Which rows do you want to see?"
        hint="Each row comes with how it was decided and why, and its audit's verdict when it was audited."
      >
        <Choice
          name="examples-kind"
          label="Matches"
          hint={`${plural(matched, "row")} found a partner.`}
          checked={kind === "match"}
          onChange={() => setKind("match")}
        />
        <Choice
          name="examples-kind"
          label="Rows with no match"
          hint={`${plural(unmatched, "row")} found none.`}
          checked={kind === "no_match"}
          onChange={() => setKind("no_match")}
        />
        <Choice
          name="examples-kind"
          label="Both"
          hint="The number is split evenly between the two."
          checked={kind === "both"}
          onChange={() => setKind("both")}
        />
        {audited > 0 && (
          <Choice
            name="examples-kind"
            label="Audited rows"
            hint={`The ${plural(audited, "row")} the audit sampled, each with its verdict and why.`}
            checked={kind === "audited"}
            onChange={() => setKind("audited")}
          />
        )}
      </Question>
      <Question title="How many examples?">
        <div className="max-w-40">
          <Input
            label="Examples"
            type="number"
            min={1}
            max={EXAMPLES_MAX}
            step={1}
            value={text}
            onChange={setText}
            onBlur={() => setTouched(true)}
            error={touched && "problem" in read ? read.problem : null}
            hint={`From 1 to ${formatCount(EXAMPLES_MAX)}.`}
          />
        </div>
        <p className="text-xs text-mute">
          They are drawn at random, and asking for more than there are shows them all.
        </p>
      </Question>
      <p className="mt-4 border-t border-hair pt-3 text-xs text-mute">
        The examples open on your computer as a file in the run's folder. They are not sent
        anywhere, and the files of the run do not change.
      </p>
      {(problem !== null || result !== null) && (
        <div ref={said} tabIndex={-1} className="mt-3 outline-none" aria-live="polite">
          {problem !== null ? (
            <Problem>{problem}</Problem>
          ) : result !== null ? (
            <Notice>
              {result.lead} <span className="font-mono font-bold break-all">{result.fileName}</span>{" "}
              {result.tail}
              {split !== null && (
                <span className="mt-0.5 block font-normal text-mute">{split}</span>
              )}
            </Notice>
          ) : null}
        </div>
      )}
    </ToolPanel>
  );
}
