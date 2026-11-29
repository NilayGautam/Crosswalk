import type { ToolId } from "@/lib/tools";

/**
 * Each tool's mark, drawn on a 16px square in one 1.5px stroke with square
 * ends, like the rest of the Codebook's drawn icons. The same paths draw the
 * toolbar's buttons and the cursor that shows the tool in hand.
 */
export const TOOL_PATHS: Record<ToolId, { stroke: string; fill?: string }> = {
  move: { stroke: "M4 2.5v10.5l2.9-2.7 2 4.4 1.7-.8-2-4.3h3.9z" },
  link: { stroke: "M1.5 5.5h4v5h-4zM10.5 5.5h4v5h-4zM5.5 8h5" },
  bring: { stroke: "M1.5 2.5h6v11h-6zM14.5 8h-6M10.5 5.5L8 8l2.5 2.5" },
  clean: { stroke: "M10 2.5l3.5 3.5-5 5L5 7.5zM5 8.5l-2.5 5 5-2.5" },
  formula: { stroke: "M2.5 2.5h11v11h-11zM5 6.5h6M5 9.5h6" },
  classify: { stroke: "M2.5 2.5h6l5 5-6 6-5-5zM5 5h1.5v1.5H5z" },
  extract: { stroke: "M2.5 2.5h7l4 4v7h-11zM5 7.5h4M5 10h6M9.5 2.5v4h4" },
  keep: { stroke: "M2 3h12l-4.5 5.5v5l-3 1.5V8.5z" },
  dedupe: { stroke: "M2.5 2.5h7v7h-7zM6.5 9.5v4h7v-7h-4" },
  sample: {
    stroke: "M2.5 2.5h11v11h-11z",
    fill: "M4.5 4.5h2v2h-2zM7 7h2v2H7zM9.5 9.5h2v2h-2z",
  },
  split: { stroke: "M1.5 8h5M6.5 8l7-5M6.5 8h7M6.5 8l7 5" },
  count: { stroke: "M3.5 3v10M6.5 3v10M9.5 3v10M12.5 3v10M1.5 11.5L14.5 4.5" },
  spread: {
    stroke:
      "M2.5 3.5h11v10h-11zM2.5 6.5h11M5.5 1.5v3M10.5 1.5v3M5 9h1.5M7.5 9H9M10 9h1.5M5 11.5h1.5",
  },
  stack: { stroke: "M2.5 6.5h9v7h-9zM5 4h9v7" },
  confidential: { stroke: "M3 7.5h10v6.5H3zM5.5 7.5V5a2.5 2.5 0 015 0v2.5M8 10v1.5" },
  output: { stroke: "M2.5 9.5v4h11v-4M8 2v8.5M5 7.5l3 3 3-3" },
};

export function ToolIcon({ tool, size = 16 }: { tool: ToolId; size?: number }) {
  const paths = TOOL_PATHS[tool];
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" fill="none">
      <path d={paths.stroke} stroke="currentColor" strokeWidth="1.5" strokeLinejoin="miter" />
      {paths.fill !== undefined && <path d={paths.fill} fill="currentColor" />}
    </svg>
  );
}

const INK = "#1b1b1b";
const LEAF = "#ffffff";

/**
 * The cursor that shows a tool in hand: the pointer, with the tool's mark in
 * a small ruled square beside its tip. Move keeps the system's own pointer.
 */
export function toolCursor(tool: ToolId): string {
  if (tool === "move") {
    return "default";
  }
  const paths = TOOL_PATHS[tool];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><path d="M2 1.5v15l4.2-3.9 2.9 6.3 2.4-1.1-2.9-6.2h5.7z" fill="${INK}" stroke="${LEAF}" stroke-width="1.2"/><rect x="13.5" y="13.5" width="17" height="17" fill="${LEAF}" stroke="${INK}"/><g transform="translate(14.5 14.5) scale(0.9375)"><path d="${paths.stroke}" fill="none" stroke="${INK}" stroke-width="1.6"/>${paths.fill === undefined ? "" : `<path d="${paths.fill}" fill="${INK}"/>`}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 2 2, crosshair`;
}
