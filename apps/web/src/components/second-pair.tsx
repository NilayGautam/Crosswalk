"use client";

import type { CardColumn } from "@crosswalk/contract";
import { type ColumnPair, guessSecondPair } from "@/lib/second-pair";
import { columnName } from "@/lib/workspace";
import { Check, Pick } from "./panel";

/**
 * A match's second pair of columns: a switch, and with it on a column of each
 * card that must agree as well as the keys, such as a year beside an ID that
 * repeats each year. Asked of an exact match and of a cleaned ID, in a link's
 * panel and in the Bring over dialog.
 */
export function SecondPair({
  value,
  onChange,
  left,
  right,
  keys,
  cleaned,
}: {
  value: ColumnPair | null;
  onChange: (value: ColumnPair | null) => void;
  left: { name: string; columns: CardColumn[] };
  right: { name: string; columns: CardColumn[] };
  /** The key columns, so the pair first offered is not the keys again. */
  keys: ColumnPair;
  /** Whether the pair is cleaned as the keys are, or compared as written. */
  cleaned: boolean;
}) {
  const options = (columns: CardColumn[]) =>
    columns.map((column) => ({ value: column.id, label: columnName(column.name) }));
  return (
    <>
      <Check
        label="The rows must also agree on a second pair of columns"
        hint={
          cleaned
            ? "For an ID that repeats, such as one row per firm and year, or one that different things share. It is cleaned as the keys are, and a blank never agrees."
            : "For an ID that repeats, such as one row per firm and year, or one that different things share. It is compared as written, and a blank never agrees."
        }
        checked={value !== null}
        onChange={(on) => onChange(on ? guessSecondPair(left.columns, right.columns, keys) : null)}
      />
      {value !== null && (
        <div className="grid grid-cols-2 gap-2">
          <Pick
            label={`Also in ${left.name}`}
            mono
            value={value.left}
            options={options(left.columns)}
            onChange={(next) => onChange({ ...value, left: next })}
          />
          <Pick
            label={`Also in ${right.name}`}
            mono
            value={value.right}
            options={options(right.columns)}
            onChange={(next) => onChange({ ...value, right: next })}
          />
        </div>
      )}
    </>
  );
}
