"""Derived cards that change what one row is: Split, Count, Spread over years, and Stack."""

from __future__ import annotations

from collections.abc import Sequence
from decimal import Decimal
from typing import Any

from crosswalk_runtime.errors import PlanError
from crosswalk_runtime.table import RunLog, State, free_name, text_frame
from crosswalk_runtime.values import number_text, read_date, read_number


def _values(cell: str | None, separator: str) -> list[str | None]:
    if cell is None:
        return [None]
    parts = [part.strip() for part in cell.split(separator)]
    return [part if part != "" else None for part in parts]


def split(
    state: State,
    column: str,
    along: Sequence[str],
    separator: str,
    source_name: str,
    card_name: str,
) -> State:
    """One row per value of the column, with the per-value columns split with it, slot by slot.

    A blank per-value cell is blank on every new row. Columns not chosen are
    repeated. Per-value cells with other numbers of slots stop the run.
    """
    chosen = [column, *[item for item in along if item != column]]
    cells = {item: state.values(item) for item in state.ids}
    out: dict[str, list[str | None]] = {item: [] for item in state.ids}
    for row in range(state.height):
        split_cells = {item: _values(cells[item][row], separator) for item in chosen}
        present = [item for item in chosen if cells[item][row] is not None]
        first = present[0] if present else column
        count = len(split_cells[first])
        for item in chosen:
            if cells[item][row] is None:
                split_cells[item] = [None] * count
            elif len(split_cells[item]) != count:
                raise PlanError(
                    f"Row {row + 1} of {source_name} has {count} values in "
                    f"{state.names[first]} but {len(split_cells[item])} in {state.names[item]}, "
                    f"so the Split card {card_name} cannot keep them aligned."
                )
        for slot in range(count):
            for item in state.ids:
                out[item].append(
                    split_cells[item][slot] if item in split_cells else cells[item][row]
                )
    return State(text_frame(out, len(out[column])), dict(state.names), {})


def _summary(kind: str, cells: list[str | None]) -> str | None:
    if kind == "rows":
        return str(len(cells))
    if kind == "distinct":
        return str(len({cell for cell in cells if cell is not None}))
    read = [(cell, read_number(cell)) for cell in cells]
    numbers = [(cell, number) for cell, number in read if cell is not None and number is not None]
    if not numbers:
        return None
    if kind in ("min", "max"):
        pick = min if kind == "min" else max
        return pick(numbers, key=lambda found: Decimal(found[0]))[0]
    total = sum(number for _, number in numbers)
    return number_text(total if kind == "sum" else total / len(numbers))


def count(
    state: State,
    groups: Sequence[str],
    summaries: Sequence[dict[str, Any]],
    columns: Sequence[str | None],
) -> State:
    """One row per combination of the group columns, in first-appearance order, with summaries.

    `columns` are each summary's column, resolved, or None for a count of rows.
    """
    group_cells = [state.values(item) for item in groups]
    order: dict[tuple[str | None, ...], list[int]] = {}
    for row in range(state.height):
        key = tuple(cells[row] for cells in group_cells)
        order.setdefault(key, []).append(row)
    if not groups:
        order = {(): list(range(state.height))}
    out: dict[str, list[str | None]] = {item: [] for item in groups}
    for summary in summaries:
        out[str(summary["id"])] = []
    summary_cells = [None if column is None else state.values(column) for column in columns]
    for key, rows in order.items():
        for item, value in zip(groups, key, strict=True):
            out[item].append(value)
        for summary, cells in zip(summaries, summary_cells, strict=True):
            picked = [None] * len(rows) if cells is None else [cells[row] for row in rows]
            out[str(summary["id"])].append(_summary(str(summary["kind"]), picked))
    names = {item: state.names[item] for item in groups}
    names.update({str(summary["id"]): str(summary["name"]) for summary in summaries})
    return State(text_frame(out, len(order)), names, {})


def spread(
    state: State,
    start: str,
    end: str,
    pattern: str,
    open_end_year: int,
    card_id: str,
    log: RunLog,
    card_name: str,
) -> State:
    """One row per calendar year from the start date's year to the end date's, both included."""
    taken = state.live_names
    year_name = free_name(taken, "year")
    open_name = free_name([*taken, year_name], "still open")
    year_id, open_id = f"{card_id}:year", f"{card_id}:open"
    cells = {item: state.values(item) for item in state.ids}
    out: dict[str, list[str | None]] = {item: [] for item in [*state.ids, year_id, open_id]}
    skipped = 0
    for row in range(state.height):
        begun_text, ended_text = cells[start][row], cells[end][row]
        begun = None if begun_text is None else read_date(begun_text, pattern)
        ended = None if ended_text is None else read_date(ended_text, pattern)
        still_open = ended_text is None
        if begun is None or (ended is None and not still_open):
            skipped += 1
            continue
        last = open_end_year if still_open else ended.year if ended is not None else 0
        if (ended is not None and ended < begun) or last < begun.year:
            skipped += 1
            continue
        for year in range(begun.year, last + 1):
            for item in state.ids:
                out[item].append(cells[item][row])
            out[year_id].append(str(year))
            out[open_id].append("true" if still_open else "false")
    if skipped:
        log.write(
            f"{card_name} gave no rows for {skipped} rows whose start date was blank or did not "
            "read, or whose end came before their start."
        )
    names = {
        **{item: state.names[item] for item in state.ids},
        year_id: year_name,
        open_id: open_name,
    }
    return State(text_frame(out, len(out[year_id])), names, {})


def stack(states: Sequence[tuple[str, State]], card_id: str, log: RunLog, card_name: str) -> State:
    """The rows of each card one after another, columns paired by name, and the source card."""
    names: list[str] = []
    for _, state in states:
        for name in state.live_names:
            if name not in names:
                names.append(name)
    ids = [f"{card_id}:name:{name}" for name in names]
    source_id = f"{card_id}:source"
    out: dict[str, list[str | None]] = {item: [] for item in [*ids, source_id]}
    for source, state in states:
        by_name = {state.names[item]: item for item in state.ids}
        missing = [name for name in names if name not in by_name]
        if missing:
            log.write(
                f"{card_name}: {source} has no column {', '.join(missing)}, so it is blank there."
            )
        for name, item in zip(names, ids, strict=True):
            column = by_name.get(name)
            out[item].extend(state.values(column) if column is not None else [None] * state.height)
        out[source_id].extend([source] * state.height)
    column_names = {
        **dict(zip(ids, names, strict=True)),
        source_id: free_name(names, "source card"),
    }
    return State(text_frame(out, len(out[source_id])), column_names, {})
