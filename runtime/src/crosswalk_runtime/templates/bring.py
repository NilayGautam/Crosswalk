"""Bring over: columns from a far card onto a near card, paired by a rule, as PLAN.md says.

With several partners a near row takes the first, a count, a list in one
cell, or a row for each partner. A near row with none keeps its place with
blanks, its count included: a count is never 0, so "not found" never reads
as "none recorded". A brought column with the name of a near column takes its place,
unless the step restores the old one.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

import polars as pl

from crosswalk_runtime.formula import column_key
from crosswalk_runtime.table import State, free_name, text_frame
from crosswalk_runtime.templates.match import partners


def report(made_by: str, card_id: str, found: Sequence[Sequence[int]]) -> dict[str, object]:
    """What a Bring over did, in counts (bringReportSchema in folder.ts)."""
    matched = sum(1 for rows in found if rows)
    return {
        "stepId": made_by,
        "cardId": card_id,
        "nearRows": len(found),
        "matchedRows": matched,
        "unmatchedRows": len(found) - matched,
        "multipleRows": sum(1 for rows in found if len(rows) > 1),
    }


def find_partners(
    near: State, far: State, left: str, right: str, rule: Mapping[str, Any]
) -> list[list[int]]:
    """Each near row's partners in the far card, by ids already resolved on each card."""

    def cells(state: State):
        return lambda column: state.values(column)

    return partners(rule, cells(near), cells(far), left, right, near.height)


def bring(
    near: State,
    far: State,
    far_name: str,
    columns: Sequence[str],
    found: Sequence[Sequence[int]],
    multiple: str,
    made_by: str,
    restored: Sequence[str],
) -> State:
    """The near card with the far columns brought on, `columns` being far ids already resolved."""
    if multiple == "all":
        near_rows: list[int] = []
        far_rows: list[int | None] = []
        for row, rows in enumerate(found):
            for other in rows or [None]:
                near_rows.append(row)
                far_rows.append(other)
        base = near.frame[near_rows] if near_rows else near.frame.clear()
        picked = [far_rows]
    else:
        base = near.frame
        picked = []
    if multiple == "count":
        name = free_name(near.live_names, f"partners in {far_name}")
        frame = base.with_columns(
            pl.Series(
                f"{made_by}:count", [str(len(rows)) if rows else None for rows in found], pl.String
            )
        )
        return State(frame, {**near.names, f"{made_by}:count": name}, near.redirects, near.pairs)

    order = list(base.columns)
    names = dict(near.names)
    redirects = dict(near.redirects)
    pairs = dict(near.pairs)
    values: dict[str, list[str | None]] = {
        column: base.get_column(column).to_list() for column in order
    }
    for index, column in enumerate(columns):
        cells = far.values(column)
        made = f"{made_by}:{index}"
        if multiple == "all":
            brought = [None if other is None else cells[other] for other in picked[0]]
        elif multiple == "first":
            brought = [cells[rows[0]] if rows else None for rows in found]
        else:
            brought = [_listed(cells, rows) for rows in found]
        name = far.names[column]
        clash = next((item for item in order if column_key(names[item]) == column_key(name)), None)
        values[made] = brought
        if clash is None:
            order.append(made)
            names[made] = name
        elif clash in restored:
            order.append(made)
            pairs[made] = pairs[clash] if clash in pairs else names[clash]
            pairs[clash] = None
            names[made] = free_name(
                [names[item] for item in order if item != made], f"{name} (brought over)"
            )
        else:
            order.insert(order.index(clash) + 1, made)
            order.remove(clash)
            names[made] = name
            del names[clash]
            redirects[clash] = made
    height = base.height
    frame = text_frame({column: values[column] for column in order}, height)
    return State(
        frame,
        {column: names[column] for column in order},
        redirects,
        {column: pairs[column] for column in order if column in pairs},
    )


def _listed(cells: Sequence[str | None], rows: Sequence[int]) -> str | None:
    """Every partner's cell in one cell, in far order, separated by line feeds."""
    if not rows:
        return None
    joined = "\n".join("" if cells[row] is None else str(cells[row]) for row in rows)
    return joined if joined != "" else None
