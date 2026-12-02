import type { ColumnProfile, ColumnType, DatasetCard, DatasetFormat } from "@crosswalk/contract";
import { OFFLINE } from "./mode";

const NUMBER = new Intl.NumberFormat("en-US");

export function formatCount(value: number): string {
  return NUMBER.format(value);
}

/** The number a field holds, or null while it is empty or not a number: an empty field is not zero. */
export function readNumber(text: string): number | null {
  if (text.trim() === "") {
    return null;
  }
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

/** The whole number a field holds, or null while it is empty or not a whole number. */
export function readWhole(text: string): number | null {
  const value = readNumber(text);
  return value !== null && Number.isInteger(value) ? value : null;
}

/** The count of days a field holds, or null while it is empty or not a whole number of 0 or more. */
export function readDays(text: string): number | null {
  const value = readWhole(text);
  return value !== null && value >= 0 ? value : null;
}

/**
 * How a dataset's column names were read, when the person chose its header
 * row in the terminal: from a row below the first, or by position. Null when
 * they came from the first row as usual.
 */
export function headerNote(card: Pick<DatasetCard, "header" | "sheet">): string | null {
  if (card.header === undefined) {
    return null;
  }
  if ("none" in card.header) {
    const where = card.sheet === null ? "in the file" : "on the sheet";
    return `No column names ${where}; named by position.`;
  }
  return card.header.row === 1 ? null : `Column names from row ${card.header.row}.`;
}

export function plural(count: number, noun: string): string {
  return `${formatCount(count)} ${count === 1 ? noun : `${noun}s`}`;
}

/** A name match's rows counted by where each decision came from, in one plain sentence. */
export function decisionLine(bySource: {
  exact: number;
  cleaned: number;
  identifier: number;
  reviewed: number;
  fuzzy: number;
  /** Matches and no matches the AI step decided; a result from before it has none. */
  ai?: number;
  none: number;
}): string {
  const parts = [
    `${formatCount(bySource.exact)} with equal names`,
    `${formatCount(bySource.cleaned)} equal after cleaning`,
    ...(bySource.identifier > 0
      ? [`${formatCount(bySource.identifier)} by an identifier alone`]
      : []),
    ...(bySource.reviewed > 0 ? [`${formatCount(bySource.reviewed)} by a reviewed pair`] : []),
    ...(bySource.fuzzy > 0 ? [`${formatCount(bySource.fuzzy)} by the closest name`] : []),
    ...(!OFFLINE && (bySource.ai ?? 0) > 0 ? [`${formatCount(bySource.ai ?? 0)} by the AI`] : []),
    `${formatCount(bySource.none)} with no match`,
  ];
  return `Decided: ${parts.join(", ")}.`;
}

/** A share from 0 to 1 as a percentage that never rounds a small share down to nothing. */
export function formatShare(share: number): string {
  if (share <= 0) {
    return "0%";
  }
  if (share >= 1) {
    return "100%";
  }
  const percent = share * 100;
  if (percent < 1) {
    return "under 1%";
  }
  if (percent > 99) {
    return "over 99%";
  }
  return `${Math.round(percent)}%`;
}

const TYPE_LABELS: Record<ColumnType, string> = {
  text: "Text",
  integer: "Whole number",
  number: "Number",
  boolean: "True or false",
  date: "Date",
  datetime: "Date and time",
  empty: "Empty",
};

export function typeLabel(type: ColumnType): string {
  return TYPE_LABELS[type];
}

const FORMAT_LABELS: Record<DatasetFormat, string> = {
  csv: "CSV",
  tsv: "TSV",
  xlsx: "Excel",
  xls: "Excel",
  parquet: "Parquet",
  dta: "Stata",
};

export function formatLabel(format: DatasetFormat): string {
  return FORMAT_LABELS[format];
}

function sentence(text: string): string {
  return text === "" ? "" : `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** The lines shown when a column is focused: what its values look like and how complete it is. */
export function profileLines(column: ColumnProfile): string[] {
  if (column.type === "empty") {
    return ["Every cell in this column is empty."];
  }
  const uniqueness =
    column.uniqueRate >= 1
      ? "Every value is different."
      : `${plural(column.distinctCount, "different value")}.`;
  return [sentence(column.shape), `${formatShare(column.nullRate)} empty.`, uniqueness];
}

/** How long something took, in words: "under a second", "2.4 seconds", "3 minutes 5 seconds". */
export function formatDuration(seconds: number): string {
  if (seconds < 1) {
    return "under a second";
  }
  const tenths = Math.round(seconds * 10) / 10;
  if (tenths < 60) {
    return `${tenths} ${tenths === 1 ? "second" : "seconds"}`;
  }
  const whole = Math.round(seconds);
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  const minutePart = plural(minutes, "minute");
  return rest === 0 ? minutePart : `${minutePart} ${plural(rest, "second")}`;
}

const BYTE_UNITS = ["KB", "MB", "GB", "TB"];

/** A size on disk as people read it: "512 bytes", "3.2 MB", "14 GB", counting 1,000 to a unit. */
export function formatBytes(bytes: number): string {
  if (bytes < 1000) {
    return plural(bytes, "byte");
  }
  let value = bytes / 1000;
  let index = 0;
  while (Math.round(value) >= 1000 && index < BYTE_UNITS.length - 1) {
    value /= 1000;
    index += 1;
  }
  const shown = value < 9.95 ? Math.round(value * 10) / 10 : Math.round(value);
  return `${formatCount(shown)} ${BYTE_UNITS[index]}`;
}

/** "3 minutes ago" for a moment in the past, relative to now. */
export function timeAgo(iso: string, now: Date = new Date()): string {
  const seconds = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 1000));
  if (seconds < 45) {
    return "just now";
  }
  // Each unit, with how many of the unit before it make one.
  const steps: [number, string][] = [
    [60, "minute"],
    [60, "hour"],
    [24, "day"],
    [30, "month"],
    [12, "year"],
  ];
  let value = seconds;
  let unit = "second";
  for (const [index, [size, name]] of steps.entries()) {
    value = Math.round(value / size);
    unit = name;
    const next = steps[index + 1];
    if (next === undefined || value < next[0]) {
      break;
    }
  }
  return `${value} ${value === 1 ? unit : `${unit}s`} ago`;
}

/** Device codes are shown and typed as two groups: ABCD-1234. */
export function formatUserCode(code: string): string {
  const clean = code.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  if (clean.length < 6) {
    return clean;
  }
  const middle = Math.floor(clean.length / 2);
  return `${clean.slice(0, middle)}-${clean.slice(middle)}`;
}

// Stands in for this app's own address. Nothing is ever fetched from it.
const APP_ORIGIN = "http://crosswalk.invalid";

/** Where a signed-in person lands: their canvases. The site's root is the public home page. */
export const SIGNED_IN_HOME = "/canvases/";

/**
 * Only a path inside this app is safe to send someone to after they sign in.
 * The address is resolved the way a browser resolves it, so one that only
 * looks like a path cannot lead somewhere else.
 */
export function safeNextPath(next: string | null): string {
  if (next === null || !URL.canParse(next, APP_ORIGIN)) {
    return SIGNED_IN_HOME;
  }
  const url = new URL(next, APP_ORIGIN);
  if (url.origin !== APP_ORIGIN || url.pathname === "/") {
    return SIGNED_IN_HOME;
  }
  const path = `${url.pathname}${url.search}${url.hash}`;
  // "/.//other.example" resolves to a path that starts with two slashes, which
  // a browser would read as another site.
  return path.startsWith("//") ? SIGNED_IN_HOME : path;
}
