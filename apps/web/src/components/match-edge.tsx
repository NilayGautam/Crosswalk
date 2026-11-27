"use client";

import type { Match } from "@crosswalk/contract";
import { BaseEdge, type Edge, EdgeLabelRenderer, type EdgeProps, Position } from "@xyflow/react";
import { type Box, routeLine } from "@/lib/lines";
import { useCanvasUi } from "@/lib/workspace";
import { matchColor } from "./plan-ui";

export type MatchEdgeData = {
  match: Match;
  /** How the line reads aloud, for its label. */
  description: string;
  /** The other cards, which the line goes around. */
  obstacles: Box[];
};
export type MatchEdge = Edge<MatchEdgeData, "match">;

/**
 * A match line: always drawn, in the match's colour, with its number in a
 * small square label. Clicking the line or the label opens the match.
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
  const open = useCanvasUi((state) => state.openMatchId);
  const openMatch = useCanvasUi((state) => state.openMatch);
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
          data-match-id={match.id}
          onClick={() => openMatch(isOpen ? null : match.id)}
        >
          {match.number}
        </button>
      </EdgeLabelRenderer>
    </>
  );
}
