"use client";

import type { MeasureCount } from "@crosswalk/contract/folder";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { formatCount } from "@/lib/format";
import type { Measured } from "@/lib/measure";
import { SmallButton } from "./plan-ui";
import { CloseIcon, Leader, Skeleton } from "./ui";

/**
 * A panel a tool opens over the canvas: Leaf, ruled in Ink, with the Lifted
 * shadow, since it sits above the paper. Its heading closes on the double
 * rule, and Escape or the cross closes it. `placement` puts a tool's panel at
 * the canvas's top right, a dialog that asks for a decision in the middle, and
 * a dialog opened from the output pane across the pane's width.
 */
export function ToolPanel({
  title,
  subtitle,
  onClose,
  children,
  foot,
  placement = "corner",
  label,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  foot?: ReactNode;
  placement?: "corner" | "center" | "pane";
  /** The panel's name for a screen reader, when the title is not plain text. */
  label?: string;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // A panel opens at its top, with its first answer in reach, however long it is.
  useEffect(() => {
    const first = root.current?.querySelector<HTMLElement>(
      "[data-autofocus], input, select, textarea, button:not([data-close])",
    );
    body.current?.scrollTo({ top: 0 });
    first?.focus({ preventScroll: true });
    if (first !== undefined && first !== null && body.current?.contains(first)) {
      const box = body.current.getBoundingClientRect();
      const place = first.getBoundingClientRect();
      if (place.bottom > box.bottom) {
        first.scrollIntoView({ block: "nearest" });
      }
    }
  }, []);
  return (
    <div
      ref={root}
      role="dialog"
      aria-labelledby={label === undefined ? `${id}-title` : undefined}
      aria-label={label}
      className={`nodrag nowheel absolute z-30 flex max-h-[calc(100%-2rem)] flex-col border border-ink bg-leaf shadow-lifted ${
        placement === "center"
          ? "top-4 left-1/2 w-[min(40rem,calc(100%-2rem))] -translate-x-1/2"
          : placement === "pane"
            ? "inset-x-4 top-4"
            : "top-4 right-4 w-[min(22rem,calc(100%-2rem))]"
      }`}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <header className="double-rule flex items-start gap-3 px-5 pt-4 pb-2.5">
        <div className="min-w-0 flex-1">
          <h2 id={`${id}-title`} className="text-lg leading-snug font-bold">
            {title}
          </h2>
          {subtitle !== undefined && <p className="mt-0.5 text-sm text-mute">{subtitle}</p>}
        </div>
        <button
          type="button"
          data-close
          className="-mr-2 grid size-8 shrink-0 place-items-center text-mute transition-colors duration-150 hover:bg-wash hover:text-ink"
          aria-label="Close"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </header>
      <div ref={body} className="min-h-0 flex-1 scroll-py-4 overflow-y-auto px-5 py-4">
        {children}
      </div>
      {foot !== undefined && (
        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-ink px-5 py-3">
          {foot}
        </footer>
      )}
    </div>
  );
}

/** A question in a panel, in plain words, with its answers under it. */
export function Question({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <fieldset className="mt-4 first:mt-0" aria-labelledby={id}>
      <legend id={id} className="text-sm font-bold">
        {title}
      </legend>
      {hint !== undefined && <p className="mt-0.5 text-xs text-mute">{hint}</p>}
      <div className="mt-2 flex flex-col gap-1.5">{children}</div>
    </fieldset>
  );
}

/**
 * Settings folded away under a Hair rule until asked for, such as the ones
 * most people leave as they are. Its title is the summary that opens it, with
 * a Mute line saying what it holds.
 */
export function Fold({
  title,
  hint,
  children,
  defaultOpen = false,
}: {
  title: string;
  hint?: ReactNode;
  children: ReactNode;
  /** Open from the start, such as when it holds a setting a saved plan changed. */
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details
      className="group mt-4 border-t border-hair pt-3"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="flex cursor-pointer list-none items-start gap-2 [&::-webkit-details-marker]:hidden">
        <svg
          viewBox="0 0 10 10"
          width="10"
          height="10"
          aria-hidden="true"
          className="mt-1 shrink-0 transition-transform duration-150 group-open:rotate-90"
        >
          <path d="M3 1.5L7 5L3 8.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        <span className="min-w-0">
          <span className="block text-sm font-bold">{title}</span>
          {hint !== undefined && <span className="block text-xs text-mute">{hint}</span>}
        </span>
      </summary>
      <div className="mt-1 pl-4">{children}</div>
    </details>
  );
}

/** A square box with its label beside it. */
export function Check({
  label,
  checked,
  onChange,
  disabled,
  hint,
}: {
  label: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  hint?: ReactNode;
}) {
  return (
    <label className={`flex items-start gap-2 text-sm ${disabled ? "opacity-55" : ""}`}>
      <input
        type="checkbox"
        className="choice mt-0.5"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        {label}
        {hint !== undefined && <span className="block text-xs text-mute">{hint}</span>}
      </span>
    </label>
  );
}

/**
 * One of a set of answers, of which only one can be chosen: a radio, drawn as
 * a ring that takes an Ink dot, so it never reads as a check box. The arrow
 * keys move between the answers of one set.
 */
export function Choice({
  name,
  label,
  checked,
  onChange,
  disabled,
  hint,
  children,
}: {
  name: string;
  label: ReactNode;
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
  hint?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div
      className={`border px-3 py-2 transition-colors duration-150 ${
        checked ? "border-ink bg-leaf" : "border-hair bg-leaf hover:border-mute"
      } ${disabled ? "opacity-55" : ""}`}
    >
      <label className="flex items-start gap-2 text-sm">
        <input
          type="radio"
          className="choice mt-0.5"
          name={name}
          checked={checked}
          disabled={disabled}
          onChange={onChange}
        />
        <span className="min-w-0 flex-1">
          <span className={checked ? "font-semibold" : ""}>{label}</span>
          {hint !== undefined && <span className="block text-xs text-mute">{hint}</span>}
        </span>
      </label>
      {children !== undefined && <div className="mt-2 pl-6">{children}</div>}
    </div>
  );
}

/** A labelled select of a few options. */
export function Pick<T extends string>({
  label,
  value,
  options,
  onChange,
  mono = false,
  disabled,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  /** True when the options are names copied from the user's files. */
  mono?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-xs font-semibold">
        {label}
      </label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value as T)}
        className={`min-h-9 min-w-0 border border-ink bg-leaf px-2 text-sm ${mono ? "font-mono" : ""}`}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * The columns a tool has chosen, each a compact row with its name in Courier
 * Prime and a cross that takes it out, then a select of the columns not yet
 * chosen to add another. Columns are named as `columns` gives them, already
 * shown as their names are read. `fixed` ones, such as the column a Split
 * splits, have no cross. The focus stays in the list as columns come and go.
 */
export function ColumnsChosen({
  columns,
  chosen,
  onChange,
  fixed = [],
  mark,
  empty,
}: {
  /** Every column that can be chosen, in the card's order. */
  columns: { id: string; name: string }[];
  /** The ids chosen, in the order they were chosen. */
  chosen: string[];
  onChange: (chosen: string[]) => void;
  fixed?: string[];
  /** Something shown before a column's name, such as its confidential mark. */
  mark?: (id: string) => ReactNode;
  /** What to say when nothing is chosen yet. */
  empty?: ReactNode;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const [adding, setAdding] = useState("");
  const byId = new Map(columns.map((column) => [column.id, column]));
  const shown = chosen.filter((item) => byId.has(item));
  const rest = columns.filter((column) => !chosen.includes(column.id));
  // The focus goes back to the select, or to the last cross once every column is chosen.
  const keepFocus = () =>
    requestAnimationFrame(() =>
      (
        root.current?.querySelector<HTMLElement>("select") ??
        root.current?.querySelector<HTMLElement>("li:last-child button")
      )?.focus(),
    );
  return (
    <div ref={root} className="flex flex-col gap-2">
      {shown.length === 0 ? (
        empty !== undefined && <p className="text-xs text-mute">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {shown.map((item) => {
            const column = byId.get(item);
            if (column === undefined) {
              return null;
            }
            return (
              <li
                key={item}
                className="flex min-h-8 items-center gap-1.5 border border-hair bg-leaf pl-3"
              >
                {mark?.(item)}
                <span className="min-w-0 flex-1 truncate py-1 font-mono text-[13px] leading-5">
                  {column.name}
                </span>
                {fixed.includes(item) ? (
                  <span className="w-8 shrink-0" aria-hidden="true" />
                ) : (
                  <button
                    type="button"
                    aria-label={`Remove ${column.name}`}
                    className="grid size-8 shrink-0 place-items-center text-mute transition-colors duration-150 hover:bg-wash hover:text-ink"
                    onClick={() => {
                      onChange(chosen.filter((other) => other !== item));
                      keepFocus();
                    }}
                  >
                    <CloseIcon />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {rest.length > 0 && (
        <div className="flex items-end gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <label htmlFor={id} className="text-xs font-semibold">
              Add another column
            </label>
            <select
              id={id}
              value={adding}
              onChange={(event) => setAdding(event.target.value)}
              className={`min-h-9 min-w-0 border border-ink bg-leaf px-2 text-sm ${adding === "" ? "" : "font-mono"}`}
            >
              <option value="">Choose a column</option>
              {rest.map((column) => (
                <option key={column.id} value={column.id} className="font-mono">
                  {column.name}
                </option>
              ))}
            </select>
          </div>
          <SmallButton
            className="mb-1"
            disabled={adding === ""}
            onClick={() => {
              onChange([...chosen, adding]);
              setAdding("");
              keepFocus();
            }}
          >
            Add
          </SmallButton>
        </div>
      )}
    </div>
  );
}

/** A small labelled text or number field. */
export function Input({
  label,
  value,
  onChange,
  type = "text",
  mono = false,
  error,
  hint,
  ...rest
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "number";
  mono?: boolean;
  error?: string | null;
  hint?: string;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  onBlur?: () => void;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-xs font-semibold">
        {label}
      </label>
      <input
        id={id}
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : hint === undefined ? undefined : `${id}-hint`}
        className={`min-h-9 min-w-0 border bg-leaf px-2 text-sm ${error ? "border-rubric" : "border-ink"} ${mono ? "font-mono" : ""}`}
        {...rest}
      />
      {error ? (
        <p id={`${id}-error`} className="text-xs font-medium text-rubric-deep">
          {error}
        </p>
      ) : (
        hint !== undefined && (
          <p id={`${id}-hint`} className="text-xs text-mute">
            {hint}
          </p>
        )
      )}
    </div>
  );
}

/** What the folder's command measured for one option, as leader rows. Counts only. */
export function Counts({
  measured,
  index = 0,
  rows,
}: {
  measured: Measured;
  index?: number;
  /** Which figures to show, in order. */
  rows: ("nearRows" | "rowsWithAll" | "pairs" | "matchedRows" | "multipleRows" | "unmatchedRows")[];
}) {
  const labels: Record<(typeof rows)[number], string> = {
    nearRows: "Rows now",
    rowsWithAll: "Rows after",
    pairs: "Pairs found",
    matchedRows: "Rows with a partner",
    multipleRows: "Rows with more than one partner",
    unmatchedRows: "Rows with none",
  };
  if (measured.status === "idle") {
    return <p className="text-xs text-mute">Choose the key columns to see the counts.</p>;
  }
  if (measured.status === "failed") {
    return <p className="text-xs font-medium text-rubric-deep">{measured.error}</p>;
  }
  const count: MeasureCount | undefined =
    measured.status === "done" ? measured.counts[index] : undefined;
  if (count?.error) {
    return <p className="text-xs font-medium text-rubric-deep">{count.error}</p>;
  }
  return (
    <dl className="flex flex-col gap-0.5 text-xs" aria-busy={measured.status === "measuring"}>
      {rows.map((row) => (
        <Leader key={row} label={labels[row]}>
          {count === undefined ? <Skeleton className="h-3 w-10" /> : formatCount(count[row])}
        </Leader>
      ))}
    </dl>
  );
}

/** The line under a panel's counts that says where they come from. */
export function MeasuredNote() {
  return (
    <p className="mt-1.5 text-xs text-mute">
      Measured on your computer by the crosswalk command. Only these counts left it.
    </p>
  );
}
