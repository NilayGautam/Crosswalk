"use client";

import type { Link } from "@crosswalk/contract";
import {
  BaseEdge,
  type Edge,
  EdgeLabelRenderer,
  type EdgeProps,
  type InternalNode,
  Position,
  useInternalNode,
  useReactFlow,
} from "@xyflow/react";
import { type PointerEvent as ReactPointerEvent, useRef, useState } from "react";
import { armPath, type Box, derivationPath, type Point, routeLine } from "@/lib/lines";
import { useCanvasUi, usePlan, useWorkspace } from "@/lib/workspace";
import { matchColor } from "./plan-ui";

export type MatchEdgeData = {
  match: Link;
  /** How the line reads aloud, for its label. */
  description: string;
  /** The other cards, which the line goes around. */
  obstacles: Box[];
  /**
   * The handles of the link's second pair, on the source and target cards: an
   * arm runs from the link's number to each. `held` is true for one arm the
   * canvas holds until the other is dropped.
   */
  arms: { source: string | null; target: string | null; held: boolean };
};
export type MatchEdge = Edge<MatchEdgeData, "match">;

/** How far the pointer moves from the link's number before it is dragging an arm. */
const DRAG_START = 4;

/** Where a column's square sits on the canvas, and which side of its card it is on. */
function handleAt(
  node: InternalNode | undefined,
  handle: string | null,
): { point: Point; side: 1 | -1 } | null {
  const found = node?.internals.handleBounds?.source?.find((item) => item.id === handle);
  if (node === undefined || found === undefined) {
    return null;
  }
  const side = found.position === Position.Left ? -1 : 1;
  const { x, y } = node.internals.positionAbsolute;
  return {
    point: { x: x + found.x + (side === 1 ? found.width : 0), y: y + found.y + found.height / 2 },
    side,
  };
}

/**
 * A match line, for a link: always drawn, in the link's colour, with its
 * number in a small square label. Clicking the line or the label opens the
 * link's panel, with the name match settings for a name match.
 *
 * A link's second pair of columns is drawn as two thinner arms from the
 * number to the columns. Dragging from the number to a column of either card
 * drops an arm there.
 */
export function MatchLine({
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
}: EdgeProps<MatchEdge>) {
  const open = useCanvasUi((state) => (state.panel?.kind === "link" ? state.panel.linkId : null));
  const openPanel = useCanvasUi((state) => state.openPanel);
  const writable = usePlan((state) => state.writable);
  const { armColumn } = useWorkspace();
  const flow = useReactFlow();
  const sourceNode = useInternalNode(source);
  const targetNode = useInternalNode(target);
  /** Where the pointer went down on the number, and whether it has dragged an arm since. */
  const press = useRef<{ x: number; y: number; dragged: boolean } | null>(null);
  const dragged = useRef(false);
  /** The loose end of an arm being dragged, on the canvas. */
  const [loose, setLoose] = useState<Point | null>(null);
  if (data === undefined) {
    return null;
  }
  const { match, description, obstacles, arms } = data;
  const {
    path,
    label: { x: labelX, y: labelY },
  } = routeLine(
    { x: sourceX, y: sourceY },
    { x: targetX, y: targetY },
    sourcePosition === Position.Left ? -1 : 1,
    targetPosition === Position.Left ? -1 : 1,
    obstacles,
  );
  const color = matchColor(match.color);
  const proposed = match.status === "proposed";
  const isOpen = open === match.id;
  const number = { x: labelX, y: labelY };
  const drawn = [handleAt(sourceNode, arms.source), handleAt(targetNode, arms.target)].filter(
    (end) => end !== null,
  );

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!writable || event.button !== 0) {
      return;
    }
    dragged.current = false;
    press.current = { x: event.clientX, y: event.clientY, dragged: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const from = press.current;
    if (from === null) {
      return;
    }
    if (!from.dragged && Math.hypot(event.clientX - from.x, event.clientY - from.y) < DRAG_START) {
      return;
    }
    from.dragged = true;
    setLoose(flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }));
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const from = press.current;
    press.current = null;
    setLoose(null);
    if (from === null || !from.dragged) {
      return;
    }
    // The click that follows a drag is not a click on the number.
    dragged.current = true;
    const under = document.elementFromPoint(event.clientX, event.clientY);
    const row = under?.closest<HTMLElement>("[data-column-id]");
    const cardId = row?.closest<HTMLElement>("[data-card-id]")?.dataset.cardId;
    const square = under?.closest<HTMLElement>(".column-handle");
    const index = Number(square?.dataset.handleid?.slice(2));
    if (row?.dataset.columnId !== undefined && cardId !== undefined) {
      armColumn(match.id, cardId, row.dataset.columnId);
    } else if (square?.dataset.nodeid !== undefined && Number.isInteger(index)) {
      armColumn(match.id, square.dataset.nodeid, index);
    } else if (useCanvasUi.getState().arm?.linkId === match.id) {
      // Let go over no column: an arm held for this link is put down.
      useCanvasUi.getState().holdArm(null);
    }
  };

  return (
    <>
      <BaseEdge
        path={path}
        interactionWidth={18}
        style={{
          stroke: color,
          strokeWidth: isOpen ? 3.5 : 2,
          strokeDasharray: proposed ? "7 5" : undefined,
        }}
      />
      {drawn.map((end) => (
        <BaseEdge
          key={`${end.point.x}:${end.point.y}`}
          path={armPath(number, end.point, end.side)}
          interactionWidth={0}
          style={{
            stroke: color,
            strokeWidth: isOpen ? 2.5 : 1.5,
            strokeDasharray: proposed || arms.held ? "7 5" : undefined,
          }}
        />
      ))}
      {loose !== null && (
        <BaseEdge
          path={`M ${number.x} ${number.y} L ${loose.x} ${loose.y}`}
          interactionWidth={0}
          style={{ stroke: color, strokeWidth: 1.5, strokeDasharray: "4 4" }}
        />
      )}
      <EdgeLabelRenderer>
        <button
          type="button"
          className={`nodrag nopan absolute grid h-6 min-w-7 place-items-center border-2 bg-leaf px-1.5 text-xs font-bold text-ink transition-colors duration-150 hover:bg-wash ${
            proposed ? "border-dashed" : ""
          } ${isOpen ? "outline-2 outline-offset-2 outline-ink" : ""}`}
          style={{
            borderColor: color,
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            pointerEvents: "all",
          }}
          aria-label={`${description}${proposed ? ", proposed" : ""}. Open it to change it.`}
          aria-expanded={isOpen}
          title={
            writable
              ? "Click to open the link. Drag to a column to add a second pair that must agree too."
              : undefined
          }
          data-link-id={match.id}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            press.current = null;
            setLoose(null);
          }}
          onClick={(event) => {
            if (dragged.current) {
              // Not a click on the line either, which would open the link.
              event.stopPropagation();
              dragged.current = false;
              return;
            }
            openPanel(isOpen ? null : { kind: "link", linkId: match.id });
          }}
        >
          {match.number}
        </button>
      </EdgeLabelRenderer>
    </>
  );
}

export type DerivationEdgeData = {
  /** The tool that made the card, in words, shown on the line. */
  tool: string;
  proposed: boolean;
  obstacles: Box[];
};
export type DerivationEdge = Edge<DerivationEdgeData, "derivation">;

/**
 * A derivation line: a thin Ink line from a card to a card made from it,
 * ending in an open arrowhead at the new card, with the tool that made it
 * named at its middle. It never wears the match palette.
 */
export function DerivationLine({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  data,
}: EdgeProps<DerivationEdge>) {
  if (data === undefined) {
    return null;
  }
  const { path, label } = derivationPath(
    { x: sourceX, y: sourceY },
    { x: targetX - 6, y: targetY },
    data.obstacles,
  );
  const { x, y } = label;
  const marker = `derived-arrow-${id.replace(/[^a-zA-Z0-9-]/g, "")}`;
  return (
    <>
      <defs>
        <marker
          id={marker}
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="8"
          markerHeight="8"
          orient="auto-start-reverse"
        >
          <path d="M1 1L9 5L1 9" fill="none" stroke="var(--color-ink)" strokeWidth="1.5" />
        </marker>
      </defs>
      <BaseEdge
        path={path}
        markerEnd={`url(#${marker})`}
        interactionWidth={0}
        style={{
          stroke: "var(--color-ink)",
          strokeWidth: 1,
          strokeDasharray: data.proposed ? "7 5" : undefined,
        }}
      />
      <EdgeLabelRenderer>
        <span
          className="derivation-label pointer-events-none absolute bg-paper px-1 text-xs text-mute"
          style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}
        >
          {data.tool}
        </span>
      </EdgeLabelRenderer>
    </>
  );
}
