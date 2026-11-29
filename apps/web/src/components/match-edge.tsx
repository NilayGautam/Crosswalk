"use client";

import type { Link } from "@crosswalk/contract";
import { BaseEdge, type Edge, EdgeLabelRenderer, type EdgeProps, Position } from "@xyflow/react";
import { type Box, derivationPath, routeLine } from "@/lib/lines";
import { useCanvasUi } from "@/lib/workspace";
import { matchColor } from "./plan-ui";

export type MatchEdgeData = {
  match: Link;
  /** How the line reads aloud, for its label. */
  description: string;
  /** The other cards, which the line goes around. */
  obstacles: Box[];
};
export type MatchEdge = Edge<MatchEdgeData, "match">;

/**
 * A match line, for a link: always drawn, in the link's colour, with its
 * number in a small square label. Clicking the line or the label opens the
 * link's panel, with the name match settings for a name match.
 */
export function MatchLine({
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
  if (data === undefined) {
    return null;
  }
  const { match, description, obstacles } = data;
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
          data-link-id={match.id}
          onClick={() => openPanel(isOpen ? null : { kind: "link", linkId: match.id })}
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
