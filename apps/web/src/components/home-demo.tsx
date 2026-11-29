/**
 * The home page's example canvas, drawn in the canvas's own parts: two dataset
 * cards, a link between the columns that name the same firm, and the output
 * file that brings two columns across through that link. The names are made up,
 * and like the real canvas it shows no cell value.
 */

const ROW = 30;
const HEAD = 68;
const NAVY = "var(--color-match-0)";

interface Column {
  name: string;
  type: string;
  /** The link this column came through or belongs to. */
  chip?: number;
}

interface CardProps {
  x: number;
  y: number;
  width: number;
  name: string;
  meta: string;
  columns: Column[];
  /** The row whose connection square is filled, on the left or right edge. */
  linked?: { row: number; side: "left" | "right" };
  className?: string;
  /** The id of the scene's shadow filter. */
  shadow: string;
}

function Card({ x, y, width, name, meta, columns, linked, className, shadow }: CardProps) {
  const height = HEAD + columns.length * ROW;
  return (
    <g transform={`translate(${x} ${y})`} className={className}>
      <rect width={width} height={height} className="fill-leaf" filter={`url(#${shadow})`} />
      <rect
        x={0.5}
        y={0.5}
        width={width - 1}
        height={height - 1}
        className="fill-none stroke-ink"
        strokeWidth={1}
      />
      <text x={14} y={30} className="fill-ink font-mono text-[15px] font-bold">
        {name}
      </text>
      <text x={14} y={50} className="fill-mute font-sans text-[12px]">
        {meta}
      </text>
      <line x1={0} x2={width} y1={HEAD - 3.5} y2={HEAD - 3.5} className="stroke-ink" />
      <line x1={0} x2={width} y1={HEAD - 0.5} y2={HEAD - 0.5} className="stroke-ink" />
      {columns.map((column, index) => {
        const middle = HEAD + index * ROW + ROW / 2;
        const nameWidth = column.name.length * 7.9;
        const typeWidth = column.type.length * 6.4;
        const chipped = column.chip !== undefined;
        const left = 14 + (chipped ? 28 : 0);
        return (
          <g key={column.name}>
            {index > 0 && (
              <line
                x1={0}
                x2={width}
                y1={HEAD + index * ROW + 0.5}
                y2={HEAD + index * ROW + 0.5}
                className="stroke-hair"
              />
            )}
            {chipped && (
              <g transform={`translate(14 ${middle - 10})`}>
                <rect
                  x={1}
                  y={1}
                  width={18}
                  height={18}
                  className="fill-leaf"
                  stroke={NAVY}
                  strokeWidth={2}
                />
                <text
                  x={10}
                  y={14}
                  textAnchor="middle"
                  className="fill-ink font-sans text-[12px] font-bold"
                >
                  {column.chip}
                </text>
              </g>
            )}
            <text x={left} y={middle + 4.5} className="fill-ink font-mono text-[13px]">
              {column.name}
            </text>
            <line
              x1={left + nameWidth + 8}
              x2={width - 14 - typeWidth - 8}
              y1={middle + 3}
              y2={middle + 3}
              className="stroke-mute"
              strokeDasharray="1 3"
            />
            <text
              x={width - 14}
              y={middle + 4.5}
              textAnchor="end"
              className="fill-mute font-sans text-[12px] italic"
            >
              {column.type}
            </text>
          </g>
        );
      })}
      {linked !== undefined && (
        <rect
          x={linked.side === "right" ? width - 5 : -5}
          y={HEAD + linked.row * ROW + ROW / 2 - 5}
          width={10}
          height={10}
          fill={NAVY}
          className="stroke-ink"
        />
      )}
    </g>
  );
}

const CASES: Column[] = [
  { name: "case_id", type: "text" },
  { name: "filed_on", type: "date" },
  { name: "defendant", type: "text" },
  { name: "court", type: "text" },
];

const FIRMS: Column[] = [
  { name: "gvkey", type: "text" },
  { name: "firm_name", type: "text" },
  { name: "year", type: "number" },
  { name: "industry", type: "text" },
];

const OUTPUT: Column[] = [
  { name: "case_id", type: "text" },
  { name: "defendant", type: "text" },
  { name: "gvkey", type: "text", chip: 1 },
  { name: "industry", type: "text", chip: 1 },
];

interface Place {
  x: number;
  y: number;
  width: number;
}

/** Where everything sits: side by side on a wide screen, closer together on a phone. */
interface Layout {
  id: string;
  width: number;
  height: number;
  cases: Place;
  firms: Place;
  output: Place;
  /** Each meta line ends with the format; a narrow card leaves out the column count. */
  short: boolean;
  derive: [string, string];
  bringOver: { x: number; y: number };
  className: string;
}

const WIDE: Layout = {
  id: "wide",
  width: 620,
  height: 500,
  cases: { x: 10, y: 20, width: 240 },
  firms: { x: 370, y: 64, width: 240 },
  output: { x: 180, y: 262, width: 260 },
  short: false,
  derive: ["M130 208 V 312 H 178", "M495 252 V 312 H 442"],
  bringOver: { x: 501, y: 272 },
  className: "hidden sm:block",
};

const NARROW: Layout = {
  id: "narrow",
  width: 358,
  height: 472,
  cases: { x: 4, y: 8, width: 156 },
  firms: { x: 198, y: 40, width: 156 },
  output: { x: 69, y: 272, width: 220 },
  short: true,
  derive: ["M40 196 V 306 H 67", "M330 228 V 306 H 291"],
  bringOver: { x: 254, y: 238 },
  className: "sm:hidden",
};

function meta(rows: string, format: string, short: boolean): string {
  return short ? `${rows} rows  /  ${format}` : `${rows} rows, 4 columns  /  ${format}`;
}

function Scene({ layout }: { layout: Layout }) {
  const { cases, firms, output } = layout;
  // The link runs from the defendant row's right edge to the firm_name row's left edge.
  const from = { x: cases.x + cases.width, y: cases.y + HEAD + 2 * ROW + ROW / 2 };
  const to = { x: firms.x, y: firms.y + HEAD + 1 * ROW + ROW / 2 };
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  const shadow = `leaf-shadow-${layout.id}`;
  const arrow = `open-arrow-${layout.id}`;
  const title = `demo-title-${layout.id}`;
  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      role="img"
      aria-labelledby={title}
      className={`home-demo h-auto w-full overflow-visible ${layout.className}`}
    >
      <title id={title}>
        An example canvas: a file of court cases and a file of firms, linked where the defendant
        names the firm, and an output file that brings each case's gvkey and industry across through
        that link.
      </title>
      <defs>
        <filter id={shadow} x="-20%" y="-20%" width="140%" height="160%">
          <feDropShadow dx="0" dy="1" stdDeviation="0" floodColor="#1b1b1b" floodOpacity="0.08" />
          <feDropShadow dx="0" dy="9" stdDeviation="8" floodColor="#1b1b1b" floodOpacity="0.2" />
        </filter>
        <marker
          id={arrow}
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="9"
          markerHeight="9"
          orient="auto-start-reverse"
        >
          <path d="M1 1 L9 5 L1 9" className="fill-none stroke-ink" strokeWidth={1.2} />
        </marker>
      </defs>

      {/* Derivation lines from both sources into the output, square-cornered like the canvas's. */}
      {layout.derive.map((d) => (
        <path
          key={d}
          d={d}
          className="home-demo-derive fill-none stroke-ink"
          markerEnd={`url(#${arrow})`}
        />
      ))}
      <g className="home-demo-derive">
        <rect
          x={layout.bringOver.x}
          y={layout.bringOver.y}
          width={72}
          height={20}
          className="fill-paper"
        />
        <text
          x={layout.bringOver.x + 4}
          y={layout.bringOver.y + 14}
          className="fill-mute font-sans text-[12px]"
        >
          Bring over
        </text>
      </g>

      <Card
        {...cases}
        shadow={shadow}
        name="cases.xlsx"
        meta={meta("1,204", "Excel", layout.short)}
        columns={CASES}
        linked={{ row: 2, side: "right" }}
      />
      <Card
        {...firms}
        shadow={shadow}
        name="firms.csv"
        meta={meta("38,610", "CSV", layout.short)}
        columns={FIRMS}
        linked={{ row: 1, side: "left" }}
      />

      {/* The link: a 2px curve in its colour, with its number at the middle. */}
      <path
        d={`M${from.x + 5} ${from.y} C ${mid.x} ${from.y}, ${mid.x} ${to.y}, ${to.x - 5} ${to.y}`}
        pathLength={1}
        className="home-demo-link fill-none"
        stroke={NAVY}
        strokeWidth={2}
      />
      <g className="home-demo-chip" transform={`translate(${mid.x - 10} ${mid.y - 10})`}>
        <rect
          x={1}
          y={1}
          width={18}
          height={18}
          className="fill-leaf"
          stroke={NAVY}
          strokeWidth={2}
        />
        <text
          x={10}
          y={14}
          textAnchor="middle"
          className="fill-ink font-sans text-[12px] font-bold"
        >
          1
        </text>
      </g>

      <Card
        {...output}
        shadow={shadow}
        name="cases_with_firms.csv"
        meta={meta("1,204", "CSV", layout.short)}
        columns={OUTPUT}
        className="home-demo-output"
      />
    </svg>
  );
}

export function HomeDemo() {
  return (
    <figure className="m-0">
      <Scene layout={WIDE} />
      <Scene layout={NARROW} />
      <figcaption className="mt-3 text-xs text-mute">
        An example canvas. The files and their names are made up.
      </figcaption>
    </figure>
  );
}
