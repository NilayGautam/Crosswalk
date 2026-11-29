"use client";

import {
  CARD_ROW_HEIGHT,
  OUTPUT_FORMATS,
  type OutputColumn,
  type OutputFile,
  type OutputFormat,
  type PlanReader,
  resolveColumn,
  rowMeaning,
} from "@crosswalk/contract";
import { type KeyboardEvent, useRef, useState } from "react";
import { plural } from "@/lib/format";
import {
  acceptFile,
  acceptPart,
  moveOutputColumn,
  rejectFile,
  rejectPart,
  removeOutputColumn,
  removeOutputFile,
  renameOutputColumn,
  setFile,
  setOrder,
} from "@/lib/plan-edit";
import { columnName, useCanvasUi, usePlanChange, useReader, useWorkspace } from "@/lib/workspace";
import {
  ArrowIcon,
  Chip,
  type ChipKind,
  IconButton,
  PencilIcon,
  ProposedControls,
  SmallButton,
} from "./plan-ui";
import { CloseIcon } from "./ui";

export const FORMAT_NAMES: Record<OutputFormat, string> = {
  csv: "CSV",
  xlsx: "Excel workbook",
  dta: "Stata",
};

const FILE_NAME = /^[^/\\:*?"<>|]+$/;

/** The page with a folded corner that every output card wears, so it reads as a file. */
function FileMark() {
  return (
    <svg
      viewBox="0 0 14 18"
      width="14"
      height="18"
      aria-hidden="true"
      fill="none"
      className="shrink-0"
    >
      <path d="M1.5 1.5h7l4 4v11h-11z" stroke="currentColor" strokeWidth="1.2" />
      <path d="M8.5 1.5v4h4" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

/** What a column of a file wears: the chip of the link or Bring over it came through. */
function chipOf(
  reader: PlanReader,
  file: OutputFile,
  column: OutputColumn,
): { chip: ChipKind; label: string } {
  const found =
    file.cardId === null ? undefined : resolveColumn(reader.final(file.cardId), column.columnId);
  if (found === undefined) {
    return { chip: { kind: "missing" }, label: "A column its card no longer has" };
  }
  if (found.wears !== null) {
    return {
      chip: { kind: "match", ...found.wears },
      label: `Brought over through ${found.wears.number}`,
    };
  }
  if (found.formula) {
    return { chip: { kind: "formula" }, label: "A formula column" };
  }
  return { chip: { kind: "main" }, label: "A column of the card" };
}

/**
 * An output card: one file of the canvas, in the shape of a dataset card.
 * It reads as output by the folded page beside its name, the extension it
 * is written with, and the double rule along its top, and it never shows a
 * value. It sits in the output pane and cannot be moved.
 */
export function OutputCard({ file, current }: { file: OutputFile; current: boolean }) {
  const reader = useReader();
  const { planDatasets } = useWorkspace();
  const change = usePlanChange();
  const setCurrentFile = useCanvasUi((state) => state.setCurrentFile);
  const [draftName, setDraftName] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const proposed = file.status === "proposed";
  const nameValue = draftName ?? file.fileName;
  const nameProblem =
    nameValue.trim() === ""
      ? "Give the file a name."
      : FILE_NAME.test(nameValue)
        ? null
        : 'A file name cannot contain / \\ : * ? " < > |';
  const cardName = file.cardId === null ? null : reader.name(file.cardId);
  const fromDataset =
    file.cardId !== null && reader.card(file.cardId)?.card.origin.kind === "dataset";
  const titleId = `file-${file.id}`;

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: from the keyboard, focusing any control of the card makes it current, through onFocus
    <article
      aria-labelledby={titleId}
      data-output-file={file.id}
      data-current={current || undefined}
      className={`relative border-t-[3px] border-double bg-leaf ${
        proposed ? "border-x border-b border-dashed border-ink" : "border-x border-b border-ink"
      }`}
      onClick={() => setCurrentFile(file.id)}
      onFocus={() => setCurrentFile(file.id)}
    >
      <header className="double-rule px-3.5 pt-2 pb-2">
        {removing ? (
          <div className="flex flex-col gap-1.5">
            <p className="text-xs font-semibold">
              Remove <span className="font-mono">{`${file.fileName}.${file.format}`}</span>?
            </p>
            <div className="flex gap-1.5">
              <SmallButton
                tone="danger"
                onClick={() => change((plan) => removeOutputFile(plan, file.id))}
              >
                Remove
              </SmallButton>
              <SmallButton onClick={() => setRemoving(false)}>Keep</SmallButton>
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <FileMark />
              <h3 id={titleId} className="sr-only">
                {`File ${file.fileName}.${file.format}`}
              </h3>
              <input
                aria-label="File name"
                className={`h-8 min-w-0 flex-1 border bg-leaf px-2 font-mono text-base font-bold ${
                  nameProblem === null
                    ? "border-hair hover:border-ink focus:border-ink"
                    : "border-rubric"
                }`}
                maxLength={120}
                value={nameValue}
                aria-invalid={nameProblem !== null || undefined}
                onFocus={() => setCurrentFile(file.id)}
                onChange={(event) => {
                  const value = event.target.value;
                  setDraftName(value);
                  if (value.trim() !== "" && FILE_NAME.test(value)) {
                    change((plan) => setFile(plan, file.id, { fileName: value.trim() }));
                  }
                }}
                onBlur={() => setDraftName(null)}
              />
              <select
                aria-label="Format"
                className="h-8 shrink-0 border border-ink bg-leaf px-1.5 font-mono text-sm"
                value={file.format}
                onChange={(event) =>
                  change((plan) =>
                    setFile(plan, file.id, { format: event.target.value as OutputFormat }),
                  )
                }
              >
                {OUTPUT_FORMATS.map((format) => (
                  <option key={format} value={format}>
                    .{format}
                  </option>
                ))}
              </select>
              <IconButton
                label={`Remove the file ${file.fileName}`}
                onClick={() => setRemoving(true)}
              >
                <CloseIcon />
              </IconButton>
            </div>
            {nameProblem !== null && (
              <p className="mt-1 text-xs font-medium text-rubric-deep">{nameProblem}</p>
            )}
            <p className="mt-1 flex items-baseline gap-1.5 truncate text-xs text-mute">
              {current && (
                <span className="shrink-0 bg-ink px-1.5 py-px font-semibold text-leaf">
                  Current
                </span>
              )}
              <span className="truncate">
                {plural(file.columns.length, "column")}
                {cardName !== null && (
                  <>
                    , from <span className={fromDataset ? "font-mono" : ""}>{cardName}</span>
                  </>
                )}
                <span className="mx-1.5" aria-hidden="true">
                  /
                </span>
                {FORMAT_NAMES[file.format]}
              </span>
            </p>
          </>
        )}
      </header>

      {proposed && (
        <div className="border-b border-hair px-3.5 py-2">
          <ProposedControls
            what={`the file ${file.fileName}`}
            onAccept={() => change((plan) => acceptPart(plan, file.id))}
            onReject={() => change((plan) => rejectPart(plan, file.id))}
          />
        </div>
      )}

      {file.proposedFile !== undefined && (
        <div data-file-proposal className="m-3 border border-dashed border-ink px-2.5 py-2">
          <p className="text-sm break-words">
            Write it as{" "}
            <span className="font-mono">{`${file.proposedFile.fileName}.${file.proposedFile.format}`}</span>
            , {FORMAT_NAMES[file.proposedFile.format]}, instead.
          </p>
          <div className="mt-1.5">
            <ProposedControls
              what="the file name and format"
              onAccept={() => change((plan) => acceptFile(plan, file.id))}
              onReject={() => change((plan) => rejectFile(plan, file.id))}
            />
          </div>
        </div>
      )}

      {file.columns.length === 0 ? (
        <p className="px-3.5 py-3 text-sm text-mute">
          No columns yet. Pick up the Output tool,{" "}
          <kbd className="font-sans font-semibold text-ink">O</kbd>, and click columns on a card, or
          the strip above a card's columns for all of them.
        </p>
      ) : (
        <ColumnRows file={file} reader={reader} />
      )}

      {file.cardId !== null && file.columns.length > 0 && (
        <div className="border-t border-hair px-3.5 py-2.5">
          <p className="text-sm">{rowMeaning(reader.plan, planDatasets, file.cardId)}</p>
          <SortOrder file={file} reader={reader} />
        </div>
      )}
    </article>
  );
}

function ColumnRows({ file, reader }: { file: OutputFile; reader: PlanReader }) {
  const change = usePlanChange();
  const [renaming, setRenaming] = useState<string | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const state = file.cardId === null ? null : reader.final(file.cardId);

  const focusRow = (id: string) => {
    requestAnimationFrame(() =>
      list.current?.querySelector<HTMLElement>(`[data-file-column="${id}"]`)?.focus(),
    );
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, column: OutputColumn) => {
    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      change((plan) =>
        moveOutputColumn(plan, file.id, column.id, event.key === "ArrowUp" ? -1 : 1),
      );
      focusRow(column.id);
    } else if (event.key === "F2") {
      event.preventDefault();
      setRenaming(column.id);
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      change((plan) => removeOutputColumn(plan, file.id, column.id));
    }
  };

  return (
    <>
      <p id={`${file.id}-column-keys`} className="sr-only">
        Press F2 to rename it, Alt with an arrow to move it, or Delete to remove it.
      </p>
      <ol ref={list} aria-label={`Columns of ${file.fileName}`} className="flex flex-col">
        {file.columns.map((column, index) => {
          const found = state === null ? undefined : resolveColumn(state, column.columnId);
          const shown = column.name ?? found?.name ?? "";
          const { chip, label } = chipOf(reader, file, column);
          const proposed = column.status === "proposed";
          return (
            <li
              key={column.id}
              className={`group border-b border-hair last:border-b-0 ${
                proposed ? "border border-dashed border-ink" : ""
              }`}
            >
              {renaming === column.id ? (
                <RenameField
                  initial={shown}
                  cardName={found?.name ?? null}
                  onDone={(name) => {
                    setRenaming(null);
                    if (name !== undefined) {
                      change((plan) =>
                        renameOutputColumn(
                          plan,
                          file.id,
                          column.id,
                          name === "" || name === found?.name ? null : name,
                        ),
                      );
                    }
                    focusRow(column.id);
                  }}
                />
              ) : (
                <div
                  className="flex items-center gap-2 pr-3.5 pl-1.5 hover:bg-wash focus-within:bg-wash"
                  style={{ height: CARD_ROW_HEIGHT }}
                >
                  <button
                    type="button"
                    data-file-column={column.id}
                    aria-describedby={`${file.id}-column-keys`}
                    aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown F2 Delete"
                    className="flex h-full min-w-0 flex-1 items-center gap-2 px-2 text-left outline-offset-[-2px]"
                    onKeyDown={(event) => onKeyDown(event, column)}
                    onDoubleClick={() => setRenaming(column.id)}
                  >
                    <Chip chip={chip} label={label} />
                    <span
                      className={`min-w-0 truncate font-mono text-sm ${found === undefined ? "text-rubric-deep" : ""}`}
                    >
                      {found === undefined && column.name === null
                        ? "A removed column"
                        : columnName(shown)}
                    </span>
                    {column.name !== null && found !== undefined && column.name !== found.name && (
                      <span className="shrink-0 truncate text-xs text-mute">
                        from <span className="font-mono">{columnName(found.name)}</span>
                      </span>
                    )}
                  </button>
                  {proposed ? (
                    <span className="flex shrink-0 gap-1">
                      <SmallButton
                        tone="primary"
                        aria-label={`Accept the column ${shown}`}
                        onClick={() => change((plan) => acceptPart(plan, column.id))}
                      >
                        Accept
                      </SmallButton>
                      <SmallButton
                        aria-label={`Reject the column ${shown}`}
                        onClick={() => change((plan) => rejectPart(plan, column.id))}
                      >
                        Reject
                      </SmallButton>
                    </span>
                  ) : (
                    <span className="hidden shrink-0 items-center group-focus-within:flex group-hover:flex">
                      <IconButton
                        label={`Move ${shown} up`}
                        disabled={index === 0}
                        onClick={() =>
                          change((plan) => moveOutputColumn(plan, file.id, column.id, -1))
                        }
                      >
                        <ArrowIcon direction="up" />
                      </IconButton>
                      <IconButton
                        label={`Move ${shown} down`}
                        disabled={index === file.columns.length - 1}
                        onClick={() =>
                          change((plan) => moveOutputColumn(plan, file.id, column.id, 1))
                        }
                      >
                        <ArrowIcon direction="down" />
                      </IconButton>
                      <IconButton
                        label={`Rename ${shown} in this file`}
                        onClick={() => setRenaming(column.id)}
                      >
                        <PencilIcon />
                      </IconButton>
                      <IconButton
                        label={`Remove ${shown} from the file`}
                        onClick={() =>
                          change((plan) => removeOutputColumn(plan, file.id, column.id))
                        }
                      >
                        <CloseIcon />
                      </IconButton>
                    </span>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </>
  );
}

function RenameField({
  initial,
  cardName,
  onDone,
}: {
  initial: string;
  cardName: string | null;
  /** The new name, empty for the card's own name, or undefined when renaming was given up. */
  onDone: (name: string | undefined) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <form
      className="flex items-center gap-1.5 px-2"
      style={{ height: CARD_ROW_HEIGHT }}
      onSubmit={(event) => {
        event.preventDefault();
        onDone(value.trim());
      }}
    >
      <input
        // biome-ignore lint/a11y/noAutofocus: renaming starts in the field that was asked for
        autoFocus
        aria-label="Name in this file"
        placeholder={cardName ?? ""}
        maxLength={200}
        className="h-6 min-w-0 flex-1 border border-ink bg-leaf px-1.5 font-mono text-sm"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onDone(undefined);
          }
        }}
      />
      <SmallButton type="submit" tone="primary">
        Rename
      </SmallButton>
    </form>
  );
}

const FIELD = "h-7 min-w-0 border border-ink bg-leaf px-1.5 text-xs";

/** The order of a file's rows: columns of the file, each one way or the other. */
function SortOrder({ file, reader }: { file: OutputFile; reader: PlanReader }) {
  const change = usePlanChange();
  const state = file.cardId === null ? null : reader.final(file.cardId);
  const nameOf = (columnId: string) => {
    const column = file.columns.find((item) => item.columnId === columnId);
    const found = state === null ? undefined : resolveColumn(state, columnId);
    return columnName(column?.name ?? found?.name ?? columnId);
  };
  const unsorted = file.columns.filter(
    (column) => !file.order.some((sort) => sort.columnId === column.columnId),
  );
  return (
    <div className="mt-2">
      {file.order.length === 0 ? (
        <p className="text-xs text-mute">Rows stay in the order the card leaves them.</p>
      ) : (
        <ol aria-label={`Order of the rows of ${file.fileName}`} className="flex flex-col gap-1">
          {file.order.map((sort, index) => (
            <li key={sort.columnId} className="flex items-center gap-1.5 text-xs">
              <span className="shrink-0 text-mute">{index === 0 ? "Sorted by" : "then by"}</span>
              <span className="min-w-0 truncate font-mono">{nameOf(sort.columnId)}</span>
              <span className="flex-1" />
              <select
                aria-label={`Direction for ${nameOf(sort.columnId)}`}
                className={FIELD}
                value={sort.direction}
                onChange={(event) =>
                  change((plan) =>
                    setOrder(
                      plan,
                      file.id,
                      file.order.map((item) =>
                        item.columnId === sort.columnId
                          ? { ...item, direction: event.target.value as "asc" | "desc" }
                          : item,
                      ),
                    ),
                  )
                }
              >
                <option value="asc">Smallest first</option>
                <option value="desc">Largest first</option>
              </select>
              <IconButton
                label={`Stop sorting by ${nameOf(sort.columnId)}`}
                onClick={() =>
                  change((plan) =>
                    setOrder(
                      plan,
                      file.id,
                      file.order.filter((item) => item.columnId !== sort.columnId),
                    ),
                  )
                }
              >
                <CloseIcon />
              </IconButton>
            </li>
          ))}
        </ol>
      )}
      {unsorted.length > 0 && (
        <label className="mt-1.5 flex items-center gap-1.5 text-xs">
          <span className="shrink-0 text-mute">Sort by</span>
          <select
            className={`${FIELD} flex-1 font-mono`}
            value=""
            onChange={(event) => {
              const columnId = event.target.value;
              if (columnId !== "") {
                change((plan) =>
                  setOrder(plan, file.id, [...file.order, { columnId, direction: "asc" }]),
                );
              }
            }}
          >
            <option value="">Choose a column</option>
            {unsorted.map((column) => (
              <option key={column.id} value={column.columnId}>
                {nameOf(column.columnId)}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}
