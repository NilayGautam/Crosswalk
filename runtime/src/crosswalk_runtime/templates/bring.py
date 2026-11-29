"""Bring over: columns from a far card onto a near card, paired by a rule, as PLAN.md says.

With several partners a near row takes the first, a count, a list in one
cell, or a row for each partner. A near row with none keeps its place with
blanks, its count included: a count is never 0, so "not found" never reads
as "none recorded". A brought column with the name of a near column takes its place,
unless the step restores the old one. A name match that keeps its decisions
in the output also brings each near row's match source and reason.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

import polars as pl

from crosswalk_runtime.errors import PlanError
from crosswalk_runtime.formula import column_key
from crosswalk_runtime.table import State, free_name, text_frame
from crosswalk_runtime.templates.match import (
    Ask,
    Decision,
    ReviewedPair,
    name_decisions,
    partners,
    read_verdict,
)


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
    near: State,
    far: State,
    left: str,
    right: str,
    rule: Mapping[str, Any],
    reviewed: Sequence[ReviewedPair] = (),
) -> list[list[int]]:
    """Each near row's partners in the far card, by ids already resolved on each card."""

    def cells(state: State):
        return lambda column: state.values(column)

    return partners(rule, cells(near), cells(far), left, right, near.height, reviewed)


def find_decisions(
    near: State,
    far: State,
    left: str,
    right: str,
    rule: Mapping[str, Any],
    reviewed: Sequence[ReviewedPair] = (),
    *,
    ask: Ask | None = None,
) -> list[Decision]:
    """A name match's decision for each near row, by ids already resolved on each card.

    `ask` asks the AI step, when the match has one and the work may ask.
    """
    return name_decisions(
        rule["nameMatch"],
        near.values,
        far.values,
        left,
        right,
        near.height,
        lambda column: near.names.get(column, column),
        reviewed=reviewed,
        ask=ask,
    )


def reviewed_pairs(
    state: State,
    near: str,
    far: str,
    verdict: str | None,
    label: str,
    card_name: str,
    *,
    made_up: bool = False,
) -> list[ReviewedPair]:
    """The pairs a reviewed card holds, its columns ids already resolved on it.

    A verdict that is neither same nor never stops the work with a sentence
    that names its row and column, never the cell. On made-up data, whose
    cells are no one's answers, such a verdict counts as same.
    """
    near_cells = state.values(near)
    far_cells = state.values(far)
    verdicts: list[str | None] = [None] * state.height if verdict is None else state.values(verdict)
    found: list[ReviewedPair] = []
    for row, (near_name, far_name, cell) in enumerate(
        zip(near_cells, far_cells, verdicts, strict=True)
    ):
        read = read_verdict(cell)
        if read is None and not made_up:
            assert verdict is not None
            raise PlanError(
                f"{label} reads a verdict in row {row + 1} of {state.names[verdict]} on "
                f'{card_name} that is neither "same" nor "never"; '
                "write same, yes, true, or 1, or never, no, false, or 0."
            )
        found.append((near_name, far_name, read is not False))
    return found


def keeps_decisions(rule: Mapping[str, Any]) -> bool:
    """Whether a rule is a name match that brings its decisions on as columns."""
    settings = rule.get("nameMatch")
    return (
        rule["kind"] == "name_match"
        and settings is not None
        and settings.get("keepDecisions", "run_folder") == "output"
    )


def bring(
    near: State,
    far: State,
    far_name: str,
    columns: Sequence[str],
    found: Sequence[Sequence[int]],
    multiple: str,
    made_by: str,
    restored: Sequence[str],
    decisions: tuple[Sequence[Decision], int] | None = None,
) -> State:
    """The near card with the far columns brought on, `columns` being far ids already resolved.

    With `decisions`, each near row's decision and the Bring over's number,
    the match source and reason come on last as two columns of their own.
    """
    made = _bring(near, far, far_name, columns, found, multiple, made_by, restored)
    if decisions is None:
        return made
    decided, number = decisions
    rows = (
        [row for row, partners_ in enumerate(found) for _ in partners_ or [None]]
        if multiple == "all"
        else list(range(near.height))
    )
    names = dict(made.names)
    taken = list(made.live_names)
    added: dict[str, list[str | None]] = {}
    for suffix, field, words in (
        ("match_source", "source", "match source"),
        ("match_reason", "reason", "match reason"),
    ):
        column = f"{made_by}:{suffix}"
        names[column] = free_name(taken, f"Bring over {number} {words}")
        taken.append(names[column])
        added[column] = [getattr(decided[row], field) for row in rows]
    frame = made.frame.with_columns(
        [pl.Series(column, cells, pl.String) for column, cells in added.items()]
    )
    return State(frame, names, made.redirects, made.pairs)


def _bring(
    near: State,
    far: State,
    far_name: str,
    columns: Sequence[str],
    found: Sequence[Sequence[int]],
    multiple: str,
    made_by: str,
    restored: Sequence[str],
) -> State:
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
