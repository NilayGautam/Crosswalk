"use client";

import type { ColumnRef } from "@crosswalk/contract";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { columnName, useWorkspace } from "@/lib/workspace";

/** Options shown at once. Typing narrows a long list. */
const MAX_OPTIONS = 200;

/**
 * "Match with...": the keyboard way to draw a match. It opens beside the
 * column, lists the columns of the other datasets, and narrows as you type.
 */
export function MatchMenu({
  from,
  top,
  onClose,
}: {
  from: ColumnRef;
  top: number;
  onClose: () => void;
}) {
  const { datasets, matchColumns } = useWorkspace();
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const listId = useId();

  const options = useMemo(() => {
    const wanted = query.trim().toLowerCase();
    const all = datasets
      .filter((dataset) => dataset.id !== from.datasetId)
      .flatMap((dataset) =>
        dataset.columns.map((column, index) => ({
          key: `${dataset.id}:${index}`,
          ref: { datasetId: dataset.id, column: column.name },
          dataset: dataset.name,
          name: columnName(column.name),
        })),
      )
      .filter(
        (option) =>
          wanted === "" ||
          option.name.toLowerCase().includes(wanted) ||
          option.dataset.toLowerCase().includes(wanted),
      );
    return { shown: all.slice(0, MAX_OPTIONS), total: all.length };
  }, [datasets, from.datasetId, query]);

  useEffect(() => {
    input.current?.focus();
  }, []);

  const picked = options.shown[Math.min(highlight, options.shown.length - 1)];

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setHighlight((current) => Math.max(0, Math.min(options.shown.length - 1, current + step)));
    } else if (event.key === "Enter" && picked !== undefined) {
      event.preventDefault();
      matchColumns(from, picked.ref);
      onClose();
    }
  }

  return (
    <div
      ref={root}
      role="dialog"
      aria-label={`Match ${columnName(from.column)} with a column`}
      className="nodrag nowheel absolute left-full z-20 ml-3 w-72 border border-ink bg-leaf text-sm shadow-lifted"
      style={{ top: Math.max(0, top - 4) }}
    >
      <div className="double-rule px-3.5 pt-2.5 pb-2">
        <p className="text-xs font-semibold">
          Match <span className="font-mono text-sm">{columnName(from.column)}</span> with
        </p>
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={picked === undefined ? undefined : `${listId}-${picked.key}`}
          aria-label="Find a column"
          placeholder="Find a column"
          className="mt-1.5 h-9 w-full border border-ink bg-leaf px-2.5 text-sm placeholder:text-mute"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlight(0);
          }}
          onKeyDown={onKeyDown}
          onBlur={(event) => {
            if (!root.current?.contains(event.relatedTarget)) {
              onClose();
            }
          }}
        />
      </div>
      <div
        id={listId}
        role="listbox"
        aria-label="Columns of the other datasets"
        className="max-h-64 overflow-y-auto py-1"
      >
        {options.shown.map((option) => {
          const selected = option === picked;
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the combobox input handles the keys for the whole list
            <div
              key={option.key}
              id={`${listId}-${option.key}`}
              role="option"
              aria-selected={selected}
              tabIndex={-1}
              className={`flex cursor-pointer items-baseline gap-2 px-3.5 py-1 ${selected ? "bg-wash" : ""}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                matchColumns(from, option.ref);
                onClose();
              }}
            >
              <span className="min-w-0 truncate font-mono">{option.name}</span>
              <span className="leader" aria-hidden="true" />
              <span className="max-w-28 shrink-0 truncate font-mono text-xs text-mute">
                {option.dataset}
              </span>
            </div>
          );
        })}
      </div>
      {options.shown.length === 0 && (
        <p className="px-3.5 pb-2 text-mute">
          {query === ""
            ? "There is no other dataset on the canvas to match with."
            : "No column has that name."}
        </p>
      )}
      <p className="border-t border-hair px-3.5 py-2 text-xs text-mute">
        {options.total > options.shown.length
          ? `Showing ${options.shown.length} of ${options.total}. Type to narrow the list. `
          : ""}
        Up and Down choose, Enter matches, Escape closes.
      </p>
    </div>
  );
}
