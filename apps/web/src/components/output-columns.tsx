"use client";

import { checkFormula, formulaWarning, type OutputColumn, type Plan } from "@crosswalk/contract";
import { type KeyboardEvent, type ReactNode, useId, useState } from "react";
import {
  acceptPart,
  addFormulaColumn,
  moveColumn,
  nameTaken,
  rejectPart,
  removeColumn,
  renameColumn,
} from "@/lib/plan-edit";
import { columnName, useCanvasUi, usePlan, usePlanChange, useWorkspace } from "@/lib/workspace";
import {
  ArrowIcon,
  Chip,
  type ChipKind,
  IconButton,
  PencilIcon,
  ProposedControls,
  Section,
  SmallButton,
} from "./plan-ui";
import { CloseIcon } from "./ui";

/** The chip an output column wears, and what it says aloud. */
function columnChip(
  plan: Plan,
  column: OutputColumn,
  datasetIds: Set<string>,
): {
  chip: ChipKind;
  label: string;
} {
  const source = column.source;
  if (source.kind === "formula") {
    return { chip: { kind: "formula" }, label: "A formula" };
  }
  if (!datasetIds.has(source.from.datasetId)) {
    return { chip: { kind: "missing" }, label: "From a dataset that was removed" };
  }
  const match = plan.matches.find((item) => item.id === source.viaMatch);
  if (match !== undefined) {
    return {
      chip: {
        kind: "match",
        number: match.number,
        color: match.color,
        proposed: match.status === "proposed",
      },
      label: `Through match ${match.number}`,
    };
  }
  if (source.from.datasetId === plan.output.mainDatasetId) {
    return { chip: { kind: "main" }, label: "From the main dataset" };
  }
  return { chip: { kind: "missing" }, label: "Not connected to the main dataset yet" };
}

export function OutputColumns() {
  const plan = usePlan((state) => state.plan);
  const columns = plan.output.columns;
  return (
    <Section
      id="output-columns"
      title="Columns, in order"
      hint="Alt and the up or down arrow move the focused column. F2 renames it, and Delete removes it."
    >
      {columns.length === 0 ? (
        <p className="text-sm text-mute">
          No columns yet. Use the Output button on a card's column, or focus a column and press A.
        </p>
      ) : (
        <ol className="border-t border-hair" aria-label="Output columns">
          {columns.map((column, index) => (
            <ColumnRow
              key={column.id}
              column={column}
              first={index === 0}
              last={index === columns.length - 1}
            />
          ))}
        </ol>
      )}
      <FormulaAdder />
    </Section>
  );
}

function ColumnRow({
  column,
  first,
  last,
}: {
  column: OutputColumn;
  first: boolean;
  last: boolean;
}) {
  const { datasets } = useWorkspace();
  const plan = usePlan((state) => state.plan);
  const change = usePlanChange();
  const selected = useCanvasUi((state) => state.selectedColumnId === column.id);
  const pointed = useCanvasUi((state) => state.pointedColumnId === column.id);
  const { pointColumn, selectColumn, announce } = useCanvasUi.getState();
  const [renaming, setRenaming] = useState(false);
  const { chip, label } = columnChip(plan, column, new Set(datasets.map((item) => item.id)));
  const source = column.source;
  const from =
    source.kind === "formula"
      ? null
      : (datasets.find((item) => item.id === source.from.datasetId)?.name ?? null);
  const proposed = column.status === "proposed";
  const what = `the column ${column.name}`;

  const focusName = (id: string) =>
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-output-column="${id}"] [data-name]`)?.focus(),
    );

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      change((current) => moveColumn(current, column.id, event.key === "ArrowUp" ? -1 : 1));
      announce(`Moved ${column.name} ${event.key === "ArrowUp" ? "up" : "down"}.`);
      focusName(column.id);
    } else if (event.key === "F2") {
      event.preventDefault();
      setRenaming(true);
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      remove();
    }
  }

  function remove() {
    change((current) => removeColumn(current, column.id, datasets));
    pointColumn(null);
    if (selected) {
      selectColumn(null);
    }
    announce(`Removed ${column.name} from the output.`);
  }

  return (
    <li
      data-output-column={column.id}
      className={`border-b border-hair px-1 py-1.5 ${
        proposed ? "my-1 border border-dashed border-ink" : ""
      } ${selected || pointed ? "bg-wash" : ""}`}
      onMouseEnter={() => pointColumn(column.id)}
      onMouseLeave={() => pointColumn(null)}
    >
      <div className="flex items-center gap-2">
        <Chip chip={chip} label={label} />
        {renaming ? (
          <RenameField
            name={column.name}
            taken={(name) => nameTaken(plan.output.columns, name, column.id)}
            onDone={(name) => {
              setRenaming(false);
              if (name !== null && name.trim() !== "" && name !== column.name) {
                change((current) => renameColumn(current, column.id, name.trim()));
                announce(`Renamed ${column.name} to ${name.trim()}.`);
              }
              focusName(column.id);
            }}
          />
        ) : (
          <button
            type="button"
            data-name
            className="min-w-0 flex-1 py-0.5 text-left outline-offset-0"
            aria-pressed={selected}
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown F2 Delete"
            onClick={() => selectColumn(selected ? null : column.id)}
            onFocus={() => pointColumn(column.id)}
            onBlur={() => pointColumn(null)}
            onKeyDown={onKeyDown}
          >
            <span className="block truncate font-mono text-sm leading-5">{column.name}</span>
            <span className="block truncate text-xs text-mute">
              {source.kind === "formula" ? (
                <>
                  Formula <span className="font-mono">{source.expression}</span>
                </>
              ) : (
                <>
                  <span className="font-mono">{columnName(source.from.column)}</span> of{" "}
                  <span className="font-mono">{from ?? "a removed dataset"}</span>
                  <span className="sr-only">. {label}</span>
                </>
              )}
            </span>
          </button>
        )}
        <div className="flex shrink-0">
          <IconButton
            label={`Move ${column.name} up`}
            disabled={first}
            onClick={() => change((current) => moveColumn(current, column.id, -1))}
          >
            <ArrowIcon direction="up" />
          </IconButton>
          <IconButton
            label={`Move ${column.name} down`}
            disabled={last}
            onClick={() => change((current) => moveColumn(current, column.id, 1))}
          >
            <ArrowIcon direction="down" />
          </IconButton>
          <IconButton label={`Rename ${column.name}`} onClick={() => setRenaming(true)}>
            <PencilIcon />
          </IconButton>
          <IconButton label={`Remove ${column.name} from the output`} onClick={remove}>
            <CloseIcon />
          </IconButton>
        </div>
      </div>
      {proposed && (
        <div className="mt-1.5 pl-8">
          <ProposedControls
            what={what}
            onAccept={() => {
              change((current) => acceptPart(current, "column", column.id));
              focusName(column.id);
            }}
            onReject={() => change((current) => rejectPart(current, "column", column.id))}
          />
        </div>
      )}
    </li>
  );
}

function RenameField({
  name,
  taken,
  onDone,
}: {
  name: string;
  taken: (name: string) => boolean;
  onDone: (name: string | null) => void;
}) {
  const [value, setValue] = useState(name);
  const clash = taken(value);
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-1">
      <input
        // biome-ignore lint/a11y/noAutofocus: renaming starts from a deliberate key or click
        autoFocus
        aria-label={`New name for ${name}`}
        aria-invalid={clash || undefined}
        className="h-8 min-w-0 border border-ink bg-leaf px-2 font-mono text-sm"
        maxLength={200}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            if (!clash) {
              onDone(value);
            }
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onDone(null);
          }
        }}
        onBlur={() => onDone(clash ? null : value)}
      />
      {clash && (
        <span className="text-xs font-medium text-rubric-deep">
          Another column already has that name.
        </span>
      )}
    </span>
  );
}

/** "Add a formula column": a name and a formula, checked as it is typed. */
function FormulaAdder() {
  const { datasets } = useWorkspace();
  const columns = usePlan((state) => state.plan.output.columns);
  const change = usePlanChange();
  const announce = useCanvasUi((state) => state.announce);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [expression, setExpression] = useState("");

  if (!open) {
    return (
      <SmallButton className="mt-3" onClick={() => setOpen(true)}>
        Add a formula column
      </SmallButton>
    );
  }

  const taken = nameTaken(columns, name);
  const problems =
    expression.trim() === ""
      ? []
      : checkFormula(expression, {
          use: "output column",
          outputColumns: columns.map((column) => column.name),
          datasets: datasets.map((dataset) => ({
            name: dataset.name,
            columns: dataset.columns.map((column) => column.name),
          })),
        });
  const ready = name.trim() !== "" && !taken && expression.trim() !== "" && problems.length === 0;

  return (
    <form
      className="mt-3 flex flex-col gap-2.5 border border-ink px-3 pt-2.5 pb-3"
      aria-label="Add a formula column"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready) {
          return;
        }
        change((plan) => addFormulaColumn(plan, name.trim(), expression.trim()).plan);
        announce(`Added the formula column ${name.trim()}.`);
        setName("");
        setExpression("");
        setOpen(false);
      }}
    >
      <p className="text-sm font-bold">A formula column</p>
      <label className="flex flex-col gap-1">
        <span className="text-xs font-semibold">Name</span>
        <input
          className="h-9 border border-ink bg-leaf px-2.5 font-mono text-sm"
          maxLength={200}
          value={name}
          aria-invalid={taken || undefined}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      {taken && (
        <p className="text-xs font-medium text-rubric-deep">
          Another column already has that name.
        </p>
      )}
      <FormulaField
        label="Formula"
        value={expression}
        onChange={setExpression}
        problems={problems}
        hint={
          <>
            For example <span className="font-mono">[amount] * 2</span> for an output column, or{" "}
            <span className="font-mono">[file.csv].[column]</span> for a dataset's column.
          </>
        }
      />
      <div className="flex gap-2">
        <SmallButton tone="primary" type="submit" disabled={!ready}>
          Add the column
        </SmallButton>
        <SmallButton onClick={() => setOpen(false)}>Cancel</SmallButton>
      </div>
    </form>
  );
}

/** A formula input that says what is wrong while it is typed. */
export function FormulaField({
  label,
  value,
  onChange,
  problems,
  hint,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  problems: string[];
  hint: ReactNode;
}) {
  const id = useId();
  const ok = value.trim() !== "" && problems.length === 0;
  const warning = ok ? formulaWarning(value) : null;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-semibold">
        {label}
      </label>
      <input
        id={id}
        className={`h-9 border bg-leaf px-2.5 font-mono text-sm ${
          problems.length > 0 ? "border-rubric" : "border-ink"
        }`}
        spellCheck={false}
        autoComplete="off"
        maxLength={4000}
        value={value}
        aria-invalid={problems.length > 0 || undefined}
        aria-describedby={`${id}-check`}
        onChange={(event) => onChange(event.target.value)}
      />
      <div id={`${id}-check`} aria-live="polite" className="text-xs">
        {problems.length > 0 ? (
          <ul className="flex flex-col gap-0.5 font-medium text-rubric-deep">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        ) : ok ? (
          <>
            <p className="text-ink">The formula reads correctly.</p>
            {warning !== null && <p className="font-medium text-ink">{warning}</p>}
          </>
        ) : (
          <p className="text-mute">{hint}</p>
        )}
      </div>
    </div>
  );
}
