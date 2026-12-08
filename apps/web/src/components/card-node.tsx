"use client";

import {
  CARD_HEADER_HEIGHT,
  CARD_MAX_VISIBLE_ROWS,
  CARD_ROW_HEIGHT,
  CARD_WIDTH,
  type CardColumn,
  type CardState,
  type ColumnProfile,
  type Dataset,
  ORIGIN_LABELS,
  type PlanReader,
  resolveColumn,
  type Step,
  startsOf,
  takesSecondPair,
} from "@crosswalk/contract";
import { Handle, type Node, type NodeProps, Position, useUpdateNodeInternals } from "@xyflow/react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  formatCount,
  formatLabel,
  formatShare,
  plural,
  profileLines,
  typeLabel,
} from "@/lib/format";
import { useOnlineOnly } from "@/lib/online-only";
import {
  acceptPart,
  rejectPart,
  removeCard,
  removeStep,
  toggleRestore,
  undoStep,
} from "@/lib/plan-edit";
import {
  columnName,
  useCanvasUi,
  usePlan,
  usePlanChange,
  useReader,
  useWorkspace,
} from "@/lib/workspace";
import { Chip, ProposedControls } from "./plan-ui";
import { SamplePairs } from "./sample-pairs";
import { ToolIcon } from "./tool-icons";
import { CloseIcon, Leader } from "./ui";

export type CardNodeData = {
  cardId: string;
  /** The dataset a dataset's card shows; null for a derived card. */
  dataset: Dataset | null;
  /** True for a card that arrived while the canvas was open. */
  arrived: boolean;
  onRemoveDataset: (datasetId: string) => Promise<void>;
  /** True while the canvas's command is not connected, so nothing can be changed. */
  readOnly: boolean;
};
export type CardNode = Node<CardNodeData, "card">;

/** The handle ids of a column row: one on each side of the card. */
export function handleId(side: "left" | "right", index: number): string {
  return `${side === "left" ? "l" : "r"}:${index}`;
}

/** The column index a handle id stands for. */
export function handleIndex(id: string | null | undefined): number | null {
  const index = Number(id?.slice(2));
  return id === null || id === undefined || !Number.isInteger(index) ? null : index;
}

/** Where a derivation line meets a card: the middle of its header, on either side. */
export const DERIVED_IN = "derived-in";
export const DERIVED_OUT = "derived-out";

/** The height of the Output tool's strip above a card's columns, wider than one row. */
export const STRIP_HEIGHT = 40;

const SMALL_BUTTON =
  "nodrag inline-flex h-6 items-center border px-2.5 text-xs font-semibold transition-colors duration-150 disabled:opacity-55";

/** The dataset a card's rows start from, following derived cards back to their first source. */
function rootDataset(reader: PlanReader, cardId: string, datasets: Dataset[]): Dataset | null {
  const seen = new Set<string>();
  let current = reader.card(cardId)?.card;
  while (current !== undefined && !seen.has(current.id)) {
    seen.add(current.id);
    if (current.origin.kind === "dataset") {
      const id = current.origin.datasetId;
      return datasets.find((item) => item.id === id) ?? null;
    }
    if (current.origin.kind === "stack") {
      return null;
    }
    current = reader.card(startsOf(current.origin)[0]?.cardId ?? "")?.card;
  }
  return null;
}

/** The italic word at the end of a column's leader: its type, or what made it. */
function kindWord(
  column: CardColumn,
  profile: ColumnProfile | undefined,
  made: string | null,
): string {
  if (column.madeBy === null && profile !== undefined) {
    return typeLabel(profile.type);
  }
  if (column.formula) {
    return "formula";
  }
  return made ?? "made";
}

export function CardView({ data, dragging }: NodeProps<CardNode>) {
  const { cardId, dataset, arrived, onRemoveDataset, readOnly } = data;
  const reader = useReader();
  const { datasets, planDatasets, applyToColumn, applyToCard, pickAll } = useWorkspace();
  const change = usePlanChange();
  const tool = useCanvasUi((state) => state.tool);
  const picked = useCanvasUi((state) => state.picked);
  const panel = useCanvasUi((state) => state.panel);
  const currentFileId = useCanvasUi((state) => state.currentFileId);
  const onlineCard = useOnlineOnly().ids.has(cardId);
  const outputs = usePlan((state) => state.plan.outputs);
  const marks = usePlan((state) => state.plan.marks);
  const updateNodeInternals = useUpdateNodeInternals();
  const [hovered, setHovered] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [cursor, setCursor] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [removing, setRemoving] = useState<"ask" | "busy" | null>(null);
  const [removeError, setRemoveError] = useState(false);
  const list = useRef<HTMLUListElement>(null);

  const info = reader.card(cardId);
  const state: CardState = reader.final(cardId);
  const columns = state.columns;
  const name = info?.name ?? "a removed card";
  const derived = info !== undefined && info.card.origin.kind !== "dataset";
  const root = useMemo(() => rootDataset(reader, cardId, datasets), [reader, cardId, datasets]);
  // A column the card starts with is described by its dataset's profile; a
  // stacked column by the first dataset that has a column of its name.
  const profiles = useMemo(() => {
    const found = new Map((root?.columns ?? []).map((profile) => [profile.name, profile]));
    if (root === null) {
      for (const item of datasets) {
        for (const profile of item.columns) {
          if (!found.has(profile.name)) {
            found.set(profile.name, profile);
          }
        }
      }
    }
    return found;
  }, [root, datasets]);
  const profileOf = (column: CardColumn | undefined): ColumnProfile | undefined =>
    column === undefined || column.madeBy !== null
      ? undefined
      : (profiles.get(column.id) ?? profiles.get(column.name));
  const steps = info?.card.steps ?? [];
  // The italic word a made column wears in place of a type: what made it.
  const madeBy = useMemo(() => {
    const said: Record<Step["tool"], string> = {
      clean: "cleaned",
      formula: "formula",
      bring_over: "brought over",
      classify: "category",
      extract: "extracted",
      keep: "kept",
      dedupe: "deduped",
      sample: "sampled",
    };
    const byOrigin = {
      split: "split",
      count: "summary",
      spread: "by year",
      stack: "card name",
      bring_over: "brought over",
    } as const;
    // A column carried onto a derived card keeps the word of the step that made it on its source.
    const words = new Map<string, string>();
    for (const other of reader.cards) {
      for (const step of other.card.steps) {
        words.set(step.id, said[step.tool]);
      }
      if (other.card.origin.kind !== "dataset") {
        words.set(other.card.id, byOrigin[other.card.origin.kind]);
      }
    }
    return words;
  }, [reader]);
  const cardMarked = marks.some((mark) => mark.cardId === cardId && mark.columnId === null);
  const proposedMarks = marks.filter(
    (mark) => mark.cardId === cardId && mark.status === "proposed",
  );
  const showStrip = tool === "output" && !readOnly;
  const stripTop = showStrip ? STRIP_HEIGHT : 0;
  const listTop = CARD_HEADER_HEIGHT + stripTop;
  const visibleRows = Math.max(1, Math.min(columns.length, CARD_MAX_VISIBLE_ROWS));
  const listHeight = visibleRows * CARD_ROW_HEIGHT;
  const linking = tool === "link";
  const active = dragging ? null : (focused ?? hovered);
  const currentFile = outputs.find((file) => file.id === currentFileId) ?? null;

  // Handles exist for the rows in sight and for every linked row.
  const links = usePlan((s) => s.plan.links);
  const heldArm = useCanvasUi((s) => s.arm);
  const linkedRows = useMemo(
    () =>
      links.flatMap((link) => {
        // A link's second pair wears its colour too, and so does an arm held for it.
        const second = takesSecondPair(link.rule.kind) ? link.rule.confirmWith : null;
        const held = second === null && heldArm?.linkId === link.id ? heldArm : null;
        return (["left", "right"] as const)
          .filter((side) => link[side].cardId === cardId)
          .flatMap((side) => [
            link[side].columnId,
            ...(second === null ? [] : [second[side]]),
            ...(held?.side === side ? [held.columnId] : []),
          ])
          .map((columnId) => ({ columnId, color: link.color }));
      }),
    [links, cardId, heldArm],
  );
  const linked = useMemo(() => {
    const colors = new Map<number, number>();
    for (const end of linkedRows) {
      const found = resolveColumn(state, end.columnId);
      const index = found === undefined ? -1 : columns.indexOf(found);
      if (index >= 0 && !colors.has(index)) {
        colors.set(index, end.color);
      }
    }
    return colors;
  }, [linkedRows, state, columns]);
  const first = Math.floor(scrollTop / CARD_ROW_HEIGHT);
  const handleRows = useMemo(() => {
    const rows = new Set<number>(linked.keys());
    for (let index = first; index <= first + visibleRows && index < columns.length; index++) {
      rows.add(index);
    }
    return [...rows].sort((a, b) => a - b);
  }, [linked, first, visibleRows, columns.length]);
  const handleKey = `${handleRows.join(",")}:${stripTop}:${steps.length}`;

  // biome-ignore lint/correctness/useExhaustiveDependencies: handles move when the list scrolls or the set of handles changes
  useEffect(() => {
    updateNodeInternals(cardId);
  }, [cardId, scrollTop, handleKey, updateNodeInternals]);

  /** Whether the open panel has gathered this column, so its row shows it is chosen. */
  const chosen = (column: CardColumn): boolean => {
    if (panel === null || !("cardId" in panel) || panel.cardId !== cardId) {
      return false;
    }
    switch (panel.kind) {
      case "count":
        return panel.groupBy.includes(column.id);
      case "dedupe":
        return panel.columns.includes(column.id);
      case "clean":
      case "split":
      case "keep":
        return panel.columnId === column.id;
      case "spread":
        return panel.start === column.id;
      default:
        return false;
    }
  };

  function focusRow(index: number) {
    list.current?.querySelector<HTMLButtonElement>(`[data-row="${index}"]`)?.focus();
  }

  function onRowKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const column = columns[index];
    if (event.key === "Enter" && column !== undefined && column.replacedBy === null) {
      event.preventDefault();
      event.stopPropagation();
      if (tool !== "move" && !readOnly) {
        applyToColumn(cardId, column.id, "keyboard");
      }
      return;
    }
    const last = columns.length - 1;
    const target =
      event.key === "ArrowDown"
        ? Math.min(index + 1, last)
        : event.key === "ArrowUp"
          ? Math.max(index - 1, 0)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (target === null) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    setCursor(target);
    focusRow(target);
  }

  async function remove() {
    if (derived) {
      change((plan) => removeCard(plan, cardId));
      return;
    }
    setRemoving("busy");
    setRemoveError(false);
    try {
      await onRemoveDataset(cardId);
    } catch {
      setRemoving("ask");
      setRemoveError(true);
    }
  }

  const proposed = info?.card.status === "proposed";
  const subline = derived
    ? `${ORIGIN_LABELS[info.card.origin.kind as keyof typeof ORIGIN_LABELS]} of ${startsOf(
        info.card.origin,
      )
        .map((start) => reader.name(start.cardId))
        .join(" and ")}`
    : null;
  const clickable = tool !== "move" && !readOnly;

  return (
    <article
      aria-label={`${derived ? "Card" : "Dataset"} ${name}${proposed ? ", proposed" : ""}`}
      data-card-id={cardId}
      className={`card relative border bg-leaf transition-shadow duration-200 ${
        proposed ? "border-dashed border-ink" : "border-ink"
      } ${dragging ? "shadow-lifted" : "shadow-leaf"} ${arrived ? "card-arrive" : ""} ${
        panel?.kind === "stack" && panel.cards.includes(cardId)
          ? "outline-2 outline-offset-4 outline-ink"
          : ""
      }`}
      style={{ width: CARD_WIDTH }}
      onMouseLeave={() => setHovered(null)}
    >
      <header
        className="double-rule flex items-start gap-2 px-3.5 pt-2.5"
        style={{ height: CARD_HEADER_HEIGHT }}
      >
        {removing === null ? (
          <>
            <button
              type="button"
              className="min-w-0 flex-1 cursor-[inherit] text-left"
              tabIndex={clickable ? 0 : -1}
              onClick={() => {
                if (clickable) {
                  applyToCard(cardId);
                }
              }}
            >
              <span className="flex items-center gap-1.5">
                {derived && (
                  <span className="shrink-0 text-ink" title={subline ?? undefined}>
                    <ToolIcon tool={originTool(info.card.origin.kind)} size={14} />
                  </span>
                )}
                <span
                  className={`truncate leading-6 font-bold ${derived ? "text-base" : "font-mono text-base"}`}
                  title={
                    dataset === null
                      ? (subline ?? name)
                      : dataset.sheet === null
                        ? dataset.path
                        : `${dataset.path}, sheet ${dataset.sheet}`
                  }
                >
                  {name}
                </span>
                {onlineCard && (
                  <span className="shrink-0 border border-ink px-1 text-[0.6875rem] leading-4 font-semibold">
                    Online only
                  </span>
                )}
                {cardMarked && (
                  <span className="shrink-0 text-ink" title="Confidential">
                    <ToolIcon tool="confidential" size={13} />
                    <span className="sr-only">, confidential</span>
                  </span>
                )}
              </span>
              <span className="block truncate text-xs leading-5 text-mute">
                {dataset !== null ? (
                  <>
                    {plural(dataset.rowCount, "row")}
                    {steps.some(changesRows) ? " in the file" : ""},{" "}
                    {plural(liveCount(columns), "column")}
                    <span className="mx-1.5" aria-hidden="true">
                      /
                    </span>
                    {formatLabel(dataset.format)}
                  </>
                ) : (
                  <>
                    {subline}, {plural(liveCount(columns), "column")}
                  </>
                )}
              </span>
            </button>
            {!readOnly && (
              <button
                type="button"
                className="nodrag -mr-1.5 grid size-7 shrink-0 place-items-center text-mute transition-colors duration-150 hover:bg-wash hover:text-ink"
                aria-label={`Remove ${name} from the canvas`}
                onClick={() => setRemoving("ask")}
              >
                <CloseIcon />
              </button>
            )}
          </>
        ) : (
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <p className="h-5 truncate text-xs leading-5 font-semibold">
              {removeError ? (
                "That did not work. Try again?"
              ) : (
                <>
                  Remove <span className={derived ? "" : "font-mono leading-none"}>{name}</span>?
                </>
              )}
            </p>
            <div className="flex gap-1.5">
              <button
                type="button"
                className={`${SMALL_BUTTON} border-rubric bg-rubric text-leaf hover:bg-rubric-deep`}
                disabled={removing === "busy"}
                onClick={() => void remove()}
              >
                {removing === "busy" ? "Removing" : "Remove"}
              </button>
              <button
                type="button"
                className={`${SMALL_BUTTON} border-ink bg-leaf hover:bg-wash`}
                disabled={removing === "busy"}
                onClick={() => {
                  setRemoving(null);
                  setRemoveError(false);
                }}
              >
                Keep
              </button>
            </div>
          </div>
        )}
      </header>

      {!readOnly && (proposed || proposedMarks.length > 0) && (
        <div className="flex flex-col gap-1.5 border-b border-dashed border-ink px-3.5 py-2">
          {proposed && (
            <ProposedControls
              what={`the card ${name}`}
              onAccept={() => change((plan) => acceptPart(plan, cardId))}
              onReject={() => change((plan) => rejectPart(plan, cardId))}
            />
          )}
          {proposedMarks.map((mark) => {
            const marked =
              mark.columnId === null
                ? "the whole card"
                : columnName(resolveColumn(state, mark.columnId)?.name ?? "a removed column");
            return (
              <div key={mark.id} className="flex flex-col gap-1">
                <p className="text-xs">
                  Mark{" "}
                  {mark.columnId === null ? marked : <span className="font-mono">{marked}</span>}{" "}
                  confidential
                </p>
                <ProposedControls
                  what={`the confidential mark on ${marked}`}
                  onAccept={() => change((plan) => acceptPart(plan, mark.id))}
                  onReject={() => change((plan) => rejectPart(plan, mark.id))}
                />
              </div>
            );
          })}
        </div>
      )}

      {showStrip && (
        <button
          type="button"
          className="output-strip nodrag flex w-full items-center gap-2 border-b border-ink px-3.5 text-left text-xs font-semibold"
          style={{ height: STRIP_HEIGHT }}
          onClick={() => pickAll(cardId)}
        >
          <ToolIcon tool="output" size={14} />
          <span className="output-strip-label min-w-0 truncate">
            Put all {plural(liveCount(columns), "column")} into{" "}
            {currentFile === null ? (
              "a new file"
            ) : (
              <span className="font-mono">{currentFile.fileName}</span>
            )}
          </span>
        </button>
      )}

      {columns.length === 0 ? (
        <p
          className="flex items-center px-3.5 text-sm text-mute"
          style={{ height: CARD_ROW_HEIGHT }}
        >
          This card has no columns.
        </p>
      ) : (
        <ul
          ref={list}
          aria-label={`Columns of ${name}`}
          className="column-list nowheel overflow-y-auto"
          style={{ height: listHeight }}
          onScroll={(event) => {
            setScrollTop(event.currentTarget.scrollTop);
            setHovered(null);
          }}
        >
          {columns.map((column, index) => {
            const going = column.replacedBy !== null;
            const isNew = column.replaces !== null;
            const marked =
              column.confidential ||
              marks.some((mark) => mark.cardId === cardId && mark.columnId === column.id);
            const isPicked = picked?.cardId === cardId && picked.columnId === column.id;
            const isChosen = chosen(column);
            const isActive = !going && (active === index || isPicked);
            const label = columnName(column.name);
            const profile = profileOf(column);
            const word = kindWord(
              column,
              profile,
              column.madeBy === null
                ? null
                : (madeBy.get(column.madeBy.split(":")[0] ?? "") ?? null),
            );
            const stepId = going ? (column.replacedBy?.split(":")[0] ?? null) : null;
            const canRestore =
              stepId !== null &&
              (steps.some((step) => step.id === stepId) ||
                (stepId === cardId && info?.card.origin.kind === "bring_over")) &&
              !readOnly;
            return (
              <li key={column.id} className="group relative">
                <button
                  type="button"
                  data-row={index}
                  data-column-id={column.id}
                  tabIndex={index === cursor ? 0 : -1}
                  aria-describedby={
                    active === index && profile !== undefined && tool === "move"
                      ? `profile-${cardId}`
                      : undefined
                  }
                  aria-pressed={isChosen || isPicked || undefined}
                  disabled={going}
                  className={`column-row flex w-full items-baseline gap-1.5 px-3.5 text-left outline-offset-[-2px] disabled:cursor-default ${
                    isActive
                      ? "bg-rubric-wash text-rubric-deep"
                      : isChosen
                        ? "bg-wash font-semibold"
                        : ""
                  }`}
                  style={{ height: CARD_ROW_HEIGHT }}
                  onMouseEnter={() => setHovered(index)}
                  onFocus={() => {
                    setCursor(index);
                    setFocused(index);
                  }}
                  onBlur={() => setFocused(null)}
                  onClick={() => {
                    if (clickable && !going) {
                      applyToColumn(cardId, column.id);
                    }
                  }}
                  onKeyDown={(event) => onRowKeyDown(event, index)}
                >
                  {column.wears !== null && (
                    <span className="self-center">
                      <Chip
                        chip={{
                          kind: "match",
                          number: column.wears.number,
                          color: column.wears.color,
                        }}
                        label={`Through ${column.wears.number}`}
                      />
                    </span>
                  )}
                  <span
                    className={`min-w-0 truncate font-mono text-sm leading-[30px] ${
                      going ? "text-mute line-through decoration-mute" : ""
                    }`}
                  >
                    {label}
                  </span>
                  <span className="leader !mx-0.5" aria-hidden="true" />
                  {going && <span className="sr-only">, going away</span>}
                  {isNew && (
                    <span className="new-tag shrink-0 self-center border border-ink px-1 text-[0.6875rem] leading-4 font-semibold text-ink">
                      New
                    </span>
                  )}
                  {marked && (
                    <span className="shrink-0 self-center text-ink" title="Confidential">
                      <ToolIcon tool="confidential" size={12} />
                      <span className="sr-only">confidential</span>
                    </span>
                  )}
                  {!(going && canRestore) && (
                    <span
                      className={`shrink-0 text-xs italic ${isActive ? "text-rubric-deep" : "text-mute"}`}
                    >
                      {going ? "going away" : word}
                    </span>
                  )}
                </button>
                {going && canRestore && stepId !== null && (
                  <button
                    type="button"
                    className="nodrag absolute top-1 right-2 h-[22px] px-1.5 text-xs font-semibold text-ink underline underline-offset-2 hover:text-rubric-deep"
                    aria-label={`Restore ${label}`}
                    onClick={() =>
                      change((plan) => toggleRestore(plan, planDatasets, cardId, stepId, column.id))
                    }
                  >
                    Restore
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {info?.card.origin.kind === "bring_over" && !readOnly && (
        <section
          aria-label={`How ${name} pairs its rows`}
          className="border-t border-ink px-3.5 py-2"
        >
          <SamplePairs
            compact
            near={info.card.origin.from.cardId}
            far={info.card.origin.far}
            pairing={info.card.origin.pairing}
            afterStep={info.card.origin.from.afterStep}
          />
        </section>
      )}
      <StepList cardId={cardId} steps={steps} readOnly={readOnly} />
      <div style={{ height: 10 }} aria-hidden="true" />

      <Handle
        id={DERIVED_IN}
        type="target"
        position={Position.Left}
        className="derived-handle"
        style={{ top: CARD_HEADER_HEIGHT / 2 }}
        isConnectable={false}
      />
      <Handle
        id={DERIVED_OUT}
        type="source"
        position={Position.Right}
        className="derived-handle"
        style={{ top: CARD_HEADER_HEIGHT / 2 }}
        isConnectable={false}
      />

      {handleRows.map((index) => {
        const center = listTop + index * CARD_ROW_HEIGHT - scrollTop + CARD_ROW_HEIGHT / 2;
        const top = Math.max(listTop + 2, Math.min(center, listTop + listHeight - 2));
        const color = linked.get(index);
        const hidden = center < listTop || center > listTop + listHeight;
        return (["left", "right"] as const).map((side) => (
          <Handle
            key={handleId(side, index)}
            id={handleId(side, index)}
            type="source"
            position={side === "left" ? Position.Left : Position.Right}
            className="column-handle"
            data-hidden={hidden}
            data-linking={linking || undefined}
            data-match={color === undefined ? undefined : color}
            isConnectable={!hidden && linking}
            style={
              {
                top,
                ...(color === undefined ? {} : { "--handle-color": `var(--color-match-${color})` }),
              } as never
            }
          />
        ));
      })}

      {tool === "move" && active !== null && profileOf(columns[active]) !== undefined && (
        <ColumnEntry
          id={`profile-${cardId}`}
          column={profileOf(columns[active]) as ColumnProfile}
          position={active + 1}
          total={columns.length}
          top={Math.max(
            listTop,
            Math.min(
              listTop + active * CARD_ROW_HEIGHT - scrollTop,
              listTop + listHeight - CARD_ROW_HEIGHT,
            ),
          )}
          sampled={root !== null && root.profiledRows < root.rowCount ? root.profiledRows : null}
        />
      )}
    </article>
  );
}

/** Whether a step can change how many rows a card has. */
function changesRows(step: Step): boolean {
  return (
    step.tool === "keep" ||
    step.tool === "dedupe" ||
    step.tool === "sample" ||
    (step.tool === "bring_over" && step.multiple === "all")
  );
}

function liveCount(columns: CardColumn[]): number {
  return columns.filter((column) => column.replacedBy === null).length;
}

function originTool(kind: string) {
  switch (kind) {
    case "split":
      return "split" as const;
    case "count":
      return "count" as const;
    case "spread":
      return "spread" as const;
    case "stack":
      return "stack" as const;
    default:
      return "bring" as const;
  }
}

/** A step in a few words, naming its columns as the card had them before it. */
export function stepSummary(reader: PlanReader, cardId: string, index: number, step: Step): string {
  const before = reader.at(cardId, index);
  const named = (columnId: string) =>
    columnName(resolveColumn(before, columnId)?.name ?? "a removed column");
  switch (step.tool) {
    case "clean": {
      const { ops } = step;
      const parts = [
        ops.trim && "trim",
        ops.case !== null && `${ops.case} case`,
        ops.padZerosTo !== null && `pad to ${ops.padZerosTo}`,
        ops.stripPunctuation && "no punctuation",
        ops.stripLegalSuffixes && "no legal suffixes",
        ops.standardizeNames && "standard names",
        ops.parseDate !== null && `dates as ${ops.parseDate}`,
        ops.takeYear && "year",
        ops.rename !== null && `as ${ops.rename}`,
      ].filter(Boolean);
      return `Clean ${named(step.column)}: ${parts.join(", ") || "nothing yet"}`;
    }
    case "formula":
      return `Formula ${step.name} = ${step.expression}`;
    case "bring_over": {
      const how = {
        first: "first partner",
        all: "every partner",
        count: "count of partners",
        list: "partners listed",
      }[step.multiple];
      const what = step.multiple === "count" ? "a count" : plural(step.columns.length, "column");
      return `Bring over ${what} from ${reader.name(step.far)}, ${how}`;
    }
    case "classify": {
      const extra = [step.allowUnsure && "Unsure", step.allowOther && "Other"].filter(Boolean);
      const into = [...step.categories, ...extra].join(", ");
      return `Classify ${step.columns.map(named).join(", ")} into ${into}, as ${step.name}`;
    }
    case "extract":
      return `Extract ${step.field} from ${step.columns.map(named).join(", ")}, as ${step.name}`;
    case "keep":
      return step.rule.kind === "where"
        ? `Keep rows where ${step.rule.expression}`
        : `Keep rows whose ${named(step.rule.column)} ${step.rule.negate ? "is not" : "is"} in ${reader.name(step.rule.other.cardId)}`;
    case "dedupe":
      return `Dedupe on ${step.columns.map(named).join(", ")}`;
    case "sample":
      return step.size.kind === "rows"
        ? `Sample ${formatCount(step.size.rows)} rows, seed ${step.seed}`
        : `Sample ${formatShare(step.size.share)} of rows, seed ${step.seed}`;
  }
}

/** A card's steps in order, each removable, the last undoable, and proposed ones dashed. */
function StepList({
  cardId,
  steps,
  readOnly,
}: {
  cardId: string;
  steps: Step[];
  readOnly: boolean;
}) {
  const reader = useReader();
  const change = usePlanChange();
  const [asking, setAsking] = useState<string | null>(null);
  const onlineOnly = useOnlineOnly().ids;
  if (steps.length === 0) {
    return null;
  }
  return (
    <section
      aria-label={`Steps of ${reader.name(cardId)}`}
      className="border-t border-ink px-3.5 pt-2 pb-1"
    >
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-bold">Steps</h3>
        {!readOnly && (
          <button
            type="button"
            className="nodrag -mr-1 min-h-6 px-1 text-xs font-semibold underline underline-offset-2 hover:text-rubric-deep"
            onClick={() => change((plan) => undoStep(plan, cardId))}
            aria-label={`Undo the last step of ${reader.name(cardId)}`}
          >
            Undo
          </button>
        )}
      </div>
      <ol className="mt-1.5 flex flex-col">
        {steps.map((step, index) => {
          const summary = stepSummary(reader, cardId, index, step);
          const proposed = step.status === "proposed";
          return (
            <li
              key={step.id}
              className={`flex flex-col gap-1 border-t border-hair py-1.5 first:border-t-0 ${proposed ? "-mx-1.5 border border-dashed border-ink px-1.5" : ""}`}
            >
              <div className="flex items-start gap-1.5 text-xs">
                <span className="shrink-0 text-mute tabular-nums">{index + 1}.</span>
                <span className="min-w-0 flex-1 break-words" title={summary}>
                  {summary}
                </span>
                {onlineOnly.has(step.id) && (
                  <span className="shrink-0 border border-ink px-1 text-[0.6875rem] leading-4 font-semibold">
                    Online only
                  </span>
                )}
                {!readOnly && !proposed && asking !== step.id && (
                  <button
                    type="button"
                    className="nodrag -my-1 -mr-1 grid size-6 shrink-0 place-items-center text-mute hover:bg-wash hover:text-ink"
                    aria-label={`Remove step ${index + 1}: ${summary}`}
                    onClick={() => setAsking(step.id)}
                  >
                    <CloseIcon />
                  </button>
                )}
              </div>
              {asking === step.id && (
                <div className="flex items-center gap-1.5 bg-rubric-wash px-1.5 py-1">
                  <span className="mr-auto text-xs font-semibold">Remove this step?</span>
                  <button
                    type="button"
                    className={`${SMALL_BUTTON} border-rubric bg-rubric text-leaf hover:bg-rubric-deep`}
                    onClick={() => {
                      setAsking(null);
                      change((plan) => removeStep(plan, cardId, step.id));
                    }}
                  >
                    Remove
                  </button>
                  <button
                    type="button"
                    className={`${SMALL_BUTTON} border-ink bg-leaf hover:bg-wash`}
                    onClick={() => setAsking(null)}
                  >
                    Keep
                  </button>
                </div>
              )}
              {step.tool === "bring_over" && !readOnly && (
                <SamplePairs
                  compact
                  near={cardId}
                  far={step.far}
                  pairing={step.pairing}
                  afterStep={steps[index - 1]?.id ?? null}
                />
              )}
              {proposed && !readOnly && (
                <div className="flex items-center gap-1.5">
                  <span className="mr-auto text-xs font-semibold text-mute">Proposed</span>
                  <button
                    type="button"
                    className={`${SMALL_BUTTON} border-ink bg-ink text-leaf hover:bg-[#3a3a3a]`}
                    aria-label={`Accept step ${index + 1}: ${summary}`}
                    onClick={() => change((plan) => acceptPart(plan, step.id))}
                  >
                    Accept
                  </button>
                  <button
                    type="button"
                    className={`${SMALL_BUTTON} border-ink bg-leaf hover:bg-wash`}
                    aria-label={`Reject step ${index + 1}: ${summary}`}
                    onClick={() => change((plan) => rejectPart(plan, step.id))}
                  >
                    Reject
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** A column's codebook entry: what it is called, what it holds, how complete it is. */
function ColumnEntry({
  id,
  column,
  position,
  total,
  top,
  sampled,
}: {
  id: string;
  column: ColumnProfile;
  position: number;
  total: number;
  top: number;
  sampled: number | null;
}) {
  const [shape] = profileLines(column);
  return (
    <aside
      id={id}
      role="tooltip"
      className="pointer-events-none absolute left-full z-10 ml-3 w-64 border border-ink border-t-rubric bg-leaf px-3.5 pt-2.5 pb-3 text-sm shadow-lifted [border-top-width:3px]"
      style={{ top: Math.max(0, top - 4) }}
    >
      <p className="font-mono text-base leading-6 font-bold break-all">{columnName(column.name)}</p>
      <p className="mt-1 text-ink">{shape}</p>
      {column.type !== "empty" && (
        <dl className="mt-2.5 flex flex-col gap-1 border-t border-hair pt-2.5">
          <Leader label="Position">
            {formatCount(position)} of {formatCount(total)}
          </Leader>
          <Leader label="Empty cells">{formatShare(column.nullRate)}</Leader>
          <Leader label="Different values">
            {column.uniqueRate >= 1
              ? `${formatCount(column.distinctCount)}, all different`
              : formatCount(column.distinctCount)}
          </Leader>
        </dl>
      )}
      {sampled !== null && (
        <p className="mt-2.5 text-xs text-mute">Based on the first {formatCount(sampled)} rows.</p>
      )}
      <p className="mt-2.5 border-t border-hair pt-2.5 text-xs text-mute">
        Pick a tool from the toolbar, then click this column, or focus it and press Enter.
      </p>
    </aside>
  );
}
