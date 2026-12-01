"use client";

import type { Pairing } from "@crosswalk/contract";
import {
  type JoinCheckFor,
  joinCheckFor,
  joinWarning,
  joinWarningWords,
} from "@crosswalk/contract/folder";
import { useMemo } from "react";
import type { Measured } from "@/lib/measure";
import { columnName, useReader, useWorkspace } from "@/lib/workspace";

/**
 * The join check for a pairing on screen: what to measure beside it, the far
 * card's other columns that look like its key. Null for a pairing it does
 * not check.
 */
export function useJoinCheck(
  near: string,
  far: string,
  pairing: Pairing | null,
): JoinCheckFor | null {
  const reader = useReader();
  const { datasets } = useWorkspace();
  return useMemo(
    () =>
      pairing === null
        ? null
        : joinCheckFor(
            reader,
            near,
            far,
            pairing,
            (datasetId) => datasets.find((dataset) => dataset.id === datasetId)?.columns,
          ),
    [reader, datasets, near, far, pairing],
  );
}

/** The options a panel measures: the pairing as it is, then the join check's other columns. */
export function withJoinCheck(pairing: Pairing, found: JoinCheckFor | null): Pairing[] {
  return [pairing, ...(found?.check.options.slice(1) ?? [])];
}

/**
 * The join check's warning under a pairing's counts, when another column of
 * the far card pairs as many rows, or rows have several partners that
 * nothing settles. Nothing while the counts are being measured.
 */
export function JoinCheckWarning({
  found,
  measured,
  settled,
}: {
  found: JoinCheckFor | null;
  measured: Measured;
  settled: boolean;
}) {
  if (found === null || measured.status !== "done") {
    return null;
  }
  const warning = joinWarning(found.check, measured.counts, settled);
  if (warning === null) {
    return null;
  }
  const nameOf = (columnId: string) => columnName(found.nameOf(columnId));
  return (
    <div
      role="note"
      aria-label="Join check"
      className="mt-2 border border-rubric bg-rubric-wash px-3 py-2 text-xs font-medium text-ink"
    >
      {joinWarningWords(warning, found.key, nameOf).map((line) => (
        <p key={line}>{line}</p>
      ))}
      {warning.alike.length > 0 && (
        <p className="mt-1 font-normal">Check which column is the key before you run.</p>
      )}
    </div>
  );
}
