"use client";

import type { Match, MatchKind, Normalize } from "@crosswalk/contract";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import {
  acceptPart,
  DEFAULT_NORMALIZE,
  type MatchSettings,
  rejectPart,
  removeMatch,
  updateMatch,
} from "@/lib/plan-edit";
import { columnName, useCanvasUi, usePlan, usePlanChange, useWorkspace } from "@/lib/workspace";
import { Chip, ProposedControls, SmallButton } from "./plan-ui";
import { CloseIcon } from "./ui";

/**
 * The open match, in a compact panel at the top left of the canvas: its
 * kind, how keys are cleaned, the note, and what happens to rows with no
 * partner or with several.
 */
export function MatchPanel() {
  const openId = useCanvasUi((state) => state.openMatchId);
  const openMatch = useCanvasUi((state) => state.openMatch);
  const match = usePlan((state) => state.plan.matches.find((item) => item.id === openId));
  const panel = useRef<HTMLElement>(null);
  const { store } = useWorkspace();
  const [side, setSide] = useState<"left" | "right">("left");

  // Opening a match moves focus into its panel, which opens on the side of
  // the canvas away from the match's cards. Closing it gives focus back to
  // the match's label on the line.
  useEffect(() => {
    if (openId === null) {
      return;
    }
    const element = panel.current;
    const opened = store.getState().plan.matches.find((item) => item.id === openId);
    const canvas = element?.parentElement?.getBoundingClientRect();
    if (opened !== undefined && canvas !== undefined) {
      const centers = [opened.left.datasetId, opened.right.datasetId].flatMap((id) => {
        const node = document.querySelector(`.react-flow__node[data-id="${CSS.escape(id)}"]`);
        const box = node?.getBoundingClientRect();
        return box === undefined ? [] : [(box.left + box.right) / 2];
      });
      const middle = centers.reduce((sum, x) => sum + x, 0) / Math.max(1, centers.length);
      setSide(middle < (canvas.left + canvas.right) / 2 ? "right" : "left");
    }
    element?.focus();
    return () => {
      const label = document.querySelector<HTMLElement>(`[data-match-id="${openId}"]`);
      label?.focus();
    };
  }, [openId, store]);

  if (match === undefined) {
    return null;
  }
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-labelledby="match-panel-title"
      className={`absolute top-3 ${side === "left" ? "left-3" : "right-3"} z-20 flex max-h-[calc(100%-4.5rem)] w-[min(22rem,calc(100%-1.5rem))] flex-col border border-ink bg-leaf text-sm shadow-lifted outline-none`}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          openMatch(null);
        }
      }}
    >
      <MatchSettingsForm
        key={match.id}
        match={match}
        onClose={() => openMatch(null)}
        onAccepted={() => panel.current?.focus()}
      />
    </aside>
  );
}

function MatchSettingsForm({
  match,
  onClose,
  onAccepted,
}: {
  match: Match;
  onClose: () => void;
  /** Called once the match is accepted, when its Accept button goes away. */
  onAccepted: () => void;
}) {
  const { datasets } = useWorkspace();
  const change = usePlanChange();
  const [deleting, setDeleting] = useState(false);
  // The left confirming column, chosen before its partner on the right is.
  const [pendingLeft, setPendingLeft] = useState<string | null>(null);
  const formId = useId();
  const set = (settings: MatchSettings) => change((plan) => updateMatch(plan, match.id, settings));
  const dataset = (id: string) => datasets.find((item) => item.id === id);
  const left = dataset(match.left.datasetId);
  const right = dataset(match.right.datasetId);
  const normalize = match.normalize ?? DEFAULT_NORMALIZE;
  const setNormalize = (patch: Partial<Normalize>) =>
    set({ normalize: { ...normalize, ...patch } });
  const what = `match ${match.number}`;

  return (
    <>
      <header className="double-rule flex items-start gap-2.5 px-4 pt-3 pb-2.5">
        <Chip
          chip={{
            kind: "match",
            number: match.number,
            color: match.color,
            proposed: match.status === "proposed",
          }}
          label={`Match ${match.number}`}
        />
        <div className="min-w-0 flex-1">
          <h2 id="match-panel-title" className="text-base leading-5 font-bold">
            Match {match.number}
          </h2>
          <p className="mt-0.5 text-xs break-words text-mute">
            <span className="font-mono text-ink">{columnName(match.left.column)}</span> of{" "}
            <span className="font-mono">{left?.name ?? "a removed dataset"}</span> and{" "}
            <span className="font-mono text-ink">{columnName(match.right.column)}</span> of{" "}
            <span className="font-mono">{right?.name ?? "a removed dataset"}</span>
          </p>
        </div>
        <button
          type="button"
          className="-mt-0.5 -mr-1.5 grid size-7 shrink-0 place-items-center text-mute transition-colors duration-150 hover:bg-wash hover:text-ink"
          aria-label="Close the match"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </header>

      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-4 pt-3 pb-4">
        {match.status === "proposed" && (
          <ProposedControls
            what={what}
            onAccept={() => {
              change((plan) => acceptPart(plan, "match", match.id));
              onAccepted();
            }}
            onReject={() => {
              change((plan) => rejectPart(plan, "match", match.id));
              onClose();
            }}
          />
        )}

        <Choice
          legend="How the two columns compare"
          name={`${formId}-kind`}
          value={match.kind}
          onChange={(kind: MatchKind) => set({ kind })}
          options={[
            { value: "exact", label: "Exact", hint: "The values are written the same way." },
            {
              value: "normalized_id",
              label: "Normalized ID",
              hint: "The same identifier, written differently. Both sides are cleaned first.",
            },
          ]}
        />

        {match.kind === "normalized_id" && (
          <fieldset className="flex flex-col gap-2 border-l-2 border-hair pl-3">
            <legend className="mb-1 text-xs font-semibold">Clean both keys by</legend>
            <Check
              label="Trimming spaces at the ends"
              checked={normalize.trim}
              onChange={(trim) => setNormalize({ trim })}
            />
            <Check
              label="Removing everything but letters and digits"
              checked={normalize.stripPunctuation}
              onChange={(stripPunctuation) => setNormalize({ stripPunctuation })}
            />
            <label className="flex items-center gap-2">
              <span className="shrink-0">Letter case</span>
              <select
                className="h-8 min-w-0 flex-1 border border-ink bg-leaf px-2"
                value={normalize.case}
                onChange={(event) =>
                  setNormalize({ case: event.target.value as Normalize["case"] })
                }
              >
                <option value="upper">Change to upper case</option>
                <option value="lower">Change to lower case</option>
                <option value="keep">Leave as written</option>
              </select>
            </label>
            <div className="flex items-center gap-2">
              <Check
                label="Padding with zeros to"
                checked={normalize.padZerosTo !== null}
                onChange={(on) => setNormalize({ padZerosTo: on ? 6 : null })}
              />
              <input
                type="number"
                min={1}
                max={64}
                aria-label="Characters to pad to"
                disabled={normalize.padZerosTo === null}
                className="h-8 w-16 border border-ink bg-leaf px-2 disabled:opacity-55"
                value={normalize.padZerosTo ?? 6}
                onChange={(event) => {
                  const width = Math.round(Number(event.target.value));
                  if (width >= 1 && width <= 64) {
                    setNormalize({ padZerosTo: width });
                  }
                }}
              />
              <span>characters</span>
            </div>

            <div className="mt-1 flex flex-col gap-1.5">
              <p className="text-xs font-semibold">
                Also check, so two things that share a key are not joined
              </p>
              <ConfirmPicker
                label={`Column of ${left?.name ?? "the first dataset"}`}
                columns={left?.columns.map((column) => column.name) ?? []}
                value={match.confirmWith?.left.column ?? pendingLeft}
                none="No second check"
                onChange={(column) => {
                  if (column === null || match.confirmWith === null) {
                    // Nothing is checked until the column it agrees with is chosen too.
                    setPendingLeft(column);
                    if (column === null && match.confirmWith !== null) {
                      set({ confirmWith: null });
                    }
                    return;
                  }
                  set({
                    confirmWith: {
                      left: { datasetId: match.left.datasetId, column },
                      right: match.confirmWith.right,
                    },
                  });
                }}
              />
              {(match.confirmWith !== null || pendingLeft !== null) && (
                <ConfirmPicker
                  label={`agrees with this column of ${right?.name ?? "the second dataset"}`}
                  columns={right?.columns.map((column) => column.name) ?? []}
                  value={match.confirmWith?.right.column ?? null}
                  none={match.confirmWith === null ? "Choose a column" : "No second check"}
                  onChange={(column) => {
                    const leftColumn = match.confirmWith?.left.column ?? pendingLeft;
                    setPendingLeft(null);
                    set({
                      confirmWith:
                        column === null || leftColumn === null
                          ? null
                          : {
                              left: { datasetId: match.left.datasetId, column: leftColumn },
                              right: { datasetId: match.right.datasetId, column },
                            },
                    });
                  }}
                />
              )}
            </div>
          </fieldset>
        )}

        <label className="flex flex-col gap-1">
          <span className="text-xs font-semibold">Note</span>
          <textarea
            className="min-h-14 border border-ink bg-leaf px-2.5 py-1.5 text-sm placeholder:text-mute"
            placeholder="What makes this match tricky, in your words"
            maxLength={2000}
            value={match.note}
            onChange={(event) => set({ note: event.target.value })}
          />
        </label>

        <Choice
          legend="Rows that find no match"
          name={`${formId}-unmatched`}
          value={match.unmatched}
          onChange={(unmatched: Match["unmatched"]) => set({ unmatched })}
          options={[
            { value: "keep", label: "Keep them, with blanks" },
            { value: "drop", label: "Drop them" },
          ]}
        />

        <Choice
          legend="A row that finds several matches"
          name={`${formId}-multiple`}
          value={match.multiple}
          onChange={(multiple: Match["multiple"]) => set({ multiple })}
          options={[
            { value: "all", label: "Keep a row for each match" },
            { value: "first", label: "Keep only the first match" },
            { value: "refuse", label: "Stop the run and say which row" },
          ]}
        />

        <div className="border-t border-hair pt-3">
          {deleting ? (
            <div className="flex flex-wrap items-center gap-2 border border-ink bg-rubric-wash px-3 py-2.5">
              <p className="mr-auto text-sm font-medium">Delete match {match.number}?</p>
              <SmallButton
                tone="danger"
                onClick={() => {
                  change((plan) => removeMatch(plan, match.id));
                  onClose();
                }}
              >
                Delete
              </SmallButton>
              <SmallButton onClick={() => setDeleting(false)}>Keep</SmallButton>
            </div>
          ) : (
            <button
              type="button"
              className="link text-sm font-medium"
              onClick={() => setDeleting(true)}
            >
              Delete this match
            </button>
          )}
        </div>
      </div>
    </>
  );
}

function Choice<T extends string>({
  legend,
  name,
  value,
  options,
  onChange,
}: {
  legend: string;
  name: string;
  value: T;
  options: { value: T; label: string; hint?: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1 text-xs font-semibold">{legend}</legend>
      {options.map((option) => (
        <label key={option.value} className="flex items-start gap-2">
          <input
            type="radio"
            name={name}
            className="mt-1 accent-ink"
            checked={value === option.value}
            onChange={() => onChange(option.value)}
          />
          <span>
            <span className="font-medium">{option.label}</span>
            {option.hint !== undefined && (
              <span className="block text-xs text-mute">{option.hint}</span>
            )}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function Check({
  label,
  checked,
  onChange,
}: {
  label: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2">
      <input
        type="checkbox"
        className="accent-ink"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}

/** The value a picker's "none" choice has: no column name is written with this prefix. */
const COLUMN = "column:";
const NONE = "none";

function ConfirmPicker({
  label,
  columns,
  value,
  none,
  onChange,
}: {
  label: string;
  columns: string[];
  /** The chosen column, or null for none. A column may be named "", as a saved index column is. */
  value: string | null;
  /** What choosing no column is called. */
  none: string;
  onChange: (column: string | null) => void;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-mute">{label}</span>
      <select
        className="h-8 border border-ink bg-leaf px-2 font-mono text-sm"
        value={value === null ? NONE : `${COLUMN}${value}`}
        onChange={(event) =>
          onChange(event.target.value === NONE ? null : event.target.value.slice(COLUMN.length))
        }
      >
        <option value={NONE}>{none}</option>
        {[...new Set(columns)].map((column) => (
          <option key={column} value={`${COLUMN}${column}`}>
            {columnName(column)}
          </option>
        ))}
      </select>
    </label>
  );
}
