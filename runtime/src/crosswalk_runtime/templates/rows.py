"""Steps that keep a card's rows or remove some: Formula, Keep, Dedupe, and Sample."""

from __future__ import annotations

import random
from collections.abc import Sequence
from decimal import ROUND_HALF_UP, Decimal

import polars as pl

from crosswalk_runtime.errors import PlanError
from crosswalk_runtime.evaluate import evaluate_rows
from crosswalk_runtime.formula import Col, Formula, Src, find_column
from crosswalk_runtime.table import State
from crosswalk_runtime.values import Value, to_text


def evaluate(state: State, formula: Formula, card_name: str, label: str) -> list[Value]:
    """A formula on every row of the card, its columns found as PLAN.md finds them."""
    ids = state.ids
    names = state.live_names

    def column(ref: Col | Src) -> Sequence[Value]:
        found = find_column(ref, card_name, names)
        if isinstance(found, str):
            raise PlanError(f"{label}: {found}")
        return state.values(ids[found])

    return evaluate_rows(formula, column, state.height)


def add_formula(
    state: State, formula: Formula, card_name: str, made: str, name: str, label: str
) -> State:
    """The card with one more column, the formula's value on each row written as text.

    Empty text is a blank, as an empty cell of a file is.
    """
    values = [to_text(value) or None for value in evaluate(state, formula, card_name, label)]
    frame = state.frame.with_columns(pl.Series(made, values, pl.String))
    return State(frame, {**state.names, made: name}, state.redirects, state.pairs)


def keep_where(state: State, formula: Formula, card_name: str, label: str) -> State:
    """The rows where the formula is true. False and blank both drop the row."""
    values = evaluate(state, formula, card_name, label)
    keep = pl.Series([value is True for value in values], dtype=pl.Boolean)
    return State(state.frame.filter(keep), state.names, state.redirects, state.pairs)


def keep_in_card(state: State, column: str, listed: Sequence[str | None], *, negate: bool) -> State:
    """The rows whose value, as text, is among the listed values, or the others when negated.

    A blank value never appears, so a negated rule keeps it.
    """
    present = {value for value in listed if value is not None}
    keep = [value is not None and value in present for value in state.values(column)]
    if negate:
        keep = [not found for found in keep]
    return State(
        state.frame.filter(pl.Series(keep, dtype=pl.Boolean)),
        state.names,
        state.redirects,
        state.pairs,
    )


def dedupe(state: State, columns: Sequence[str]) -> State:
    """The first row for each value of the columns taken together. Two blanks are the same."""
    frame = state.frame.unique(subset=list(columns), keep="first", maintain_order=True)
    return State(frame, state.names, state.redirects, state.pairs)


def sample_size(size: dict, rows: int) -> int:
    """How many rows a Sample keeps: a number, at most every row, or a share rounded half up."""
    if size["kind"] == "rows":
        return min(int(size["rows"]), rows)
    wanted = Decimal(repr(float(size["share"]))) * rows
    return min(rows, int(wanted.to_integral_value(ROUND_HALF_UP)))


def sample(state: State, size: dict, seed: int) -> State:
    """A seeded random set of rows, chosen without replacement and kept in their order."""
    count = sample_size(size, state.height)
    chosen = sorted(random.Random(seed).sample(range(state.height), count))
    frame = state.frame[chosen] if chosen else state.frame.clear()
    return State(frame, state.names, state.redirects, state.pairs)
