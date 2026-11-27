"use client";

import { useNodes, useViewport } from "@xyflow/react";
import { type RefObject, useLayoutEffect, useState } from "react";
import { routeLine } from "@/lib/lines";
import { columnName, useCanvasUi, usePlan, useShownColumnId, useWorkspace } from "@/lib/workspace";
import { handleId } from "./dataset-card";
import { matchColor } from "./plan-ui";

interface Line {
  path: string;
  color: string;
  dashed: boolean;
  end: { x: number; y: number; down: boolean };
  start: { x: number; y: number };
  clip: { x: number; y: number; width: number; height: number };
}

/**
 * The output line of one column, from its row on a card to the edge of the
 * output area beside its row there. It is drawn over the canvas only while
 * the column is pointed at or selected, so a wide file never buries the
 * canvas in lines.
 */
export function OutputLine({ root }: { root: RefObject<HTMLDivElement | null> }) {
  const { datasets } = useWorkspace();
  const shownId = useShownColumnId();
  const column = usePlan((state) => state.plan.output.columns.find((item) => item.id === shownId));
  const matches = usePlan((state) => state.plan.matches);
  const tick = useCanvasUi((state) => state.layoutTick);
  const viewport = useViewport();
  const nodes = useNodes();
  const [line, setLine] = useState<Line | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the line moves with the viewport, the cards, and scrolling
  useLayoutEffect(() => {
    const frame = root.current;
    if (frame === null || column === undefined || column.source.kind !== "column") {
      setLine(null);
      return;
    }
    const source = column.source;
    const dataset = datasets.find((item) => item.id === source.from.datasetId);
    const index = dataset?.columns.findIndex((item) => item.name === source.from.column) ?? -1;
    const handle = frame.querySelector(
      `.react-flow__node[data-id="${CSS.escape(source.from.datasetId)}"] [data-handleid="${handleId("right", index)}"]`,
    );
    const canvas = frame.querySelector(".react-flow");
    const area = frame.querySelector(".output-area");
    const row = frame.querySelector(`[data-output-column="${CSS.escape(column.id)}"]`);
    if (handle === null || canvas === null || area === null) {
      setLine(null);
      return;
    }
    const origin = frame.getBoundingClientRect();
    const at = (rect: DOMRect) => ({
      left: rect.left - origin.left,
      top: rect.top - origin.top,
      right: rect.right - origin.left,
      bottom: rect.bottom - origin.top,
    });
    const from = at(handle.getBoundingClientRect());
    const pane = at(canvas.getBoundingClientRect());
    const panel = at(area.getBoundingClientRect());
    const target = row === null ? null : at(row.getBoundingClientRect());
    const start = { x: (from.left + from.right) / 2, y: (from.top + from.bottom) / 2 };
    const below = panel.top >= pane.bottom - 1;
    let end: Line["end"];
    let path: string;
    if (below) {
      const x = Math.max(
        panel.left + 16,
        Math.min(target === null ? start.x : target.left + 14, panel.right - 16),
      );
      end = { x, y: panel.top, down: true };
      const bend = Math.max(40, (end.y - start.y) / 2);
      path = `M ${start.x} ${start.y} C ${start.x + 60} ${start.y}, ${end.x} ${end.y - bend}, ${end.x} ${end.y}`;
    } else {
      const y = Math.max(
        panel.top + 24,
        Math.min(target === null ? start.y : (target.top + target.bottom) / 2, panel.bottom - 24),
      );
      end = { x: panel.left, y, down: false };
      const cards = [...frame.querySelectorAll(".react-flow__node")]
        .filter((node) => node.getAttribute("data-id") !== source.from.datasetId)
        .map((node) => {
          const box = at(node.getBoundingClientRect());
          return {
            x: box.left,
            y: box.top,
            width: box.right - box.left,
            height: box.bottom - box.top,
          };
        });
      path = routeLine(start, end, 1, -1, cards).path;
    }
    const match = matches.find((item) => item.id === source.viaMatch);
    setLine({
      path,
      color: match === undefined ? "var(--color-ink)" : matchColor(match.color),
      dashed: column.status === "proposed" || match?.status === "proposed",
      start,
      end,
      clip: {
        x: pane.left,
        y: pane.top,
        width: pane.right - pane.left,
        height: pane.bottom - pane.top,
      },
    });
  }, [root, column, datasets, matches, tick, viewport, nodes]);

  if (line === null || column === undefined || column.source.kind !== "column") {
    return null;
  }
  const { end } = line;
  const arrow = end.down
    ? `M ${end.x - 5} ${end.y - 9} L ${end.x} ${end.y} L ${end.x + 5} ${end.y - 9} Z`
    : `M ${end.x - 9} ${end.y - 5} L ${end.x} ${end.y} L ${end.x - 9} ${end.y + 5} Z`;
  return (
    <svg
      className="pointer-events-none absolute inset-0 z-[15] h-full w-full overflow-visible"
      role="img"
      aria-label={`The line from ${columnName(column.source.from.column)} to the output column ${column.name}`}
    >
      <defs>
        <clipPath id="output-line-clip">
          <rect {...line.clip} />
        </clipPath>
      </defs>
      <g clipPath="url(#output-line-clip)">
        <path
          d={line.path}
          fill="none"
          stroke="var(--color-paper)"
          strokeWidth={6}
          strokeLinecap="square"
        />
        <path
          d={line.path}
          fill="none"
          stroke={line.color}
          strokeWidth={2}
          strokeDasharray={line.dashed ? "7 5" : undefined}
          data-output-line={column.id}
        />
        <rect x={line.start.x - 4} y={line.start.y - 4} width={8} height={8} fill={line.color} />
        <path d={arrow} fill={line.color} />
      </g>
    </svg>
  );
}
