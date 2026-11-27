"""Join a dataset across a match, and check a match whose two sides are already joined.

Exact and normalized ID matches, unmatched rows kept or dropped, and several
partners kept, cut to the first, or refused, all as PLAN.md says.
"""

from __future__ import annotations

import polars as pl

from crosswalk_runtime.errors import PlanError
from crosswalk_runtime.plan import JoinStep, Ref
from crosswalk_runtime.table import RunLog, Table
from crosswalk_runtime.templates.normalize import normalize

_NEAR = "__near"
_PARTNERS = "__partners"


def _key(step: JoinStep, column: str) -> pl.Expr:
    """The key as compared: as it is for exact, cleaned for normalized ID."""
    settings = step.match.normalize
    return pl.col(column) if settings is None else normalize(pl.col(column), settings)


def _pairs(step: JoinStep) -> list[tuple[Ref, Ref]]:
    """The columns that must agree: the keys, and the confirming columns when set."""
    pairs = [(step.near, step.far)]
    if step.near_confirm is not None and step.far_confirm is not None:
        pairs.append((step.near_confirm, step.far_confirm))
    return pairs


def report(step: JoinStep, near: int, matched: int, multiple: int) -> dict[str, object]:
    return {
        "matchId": step.match.id,
        "nearRows": near,
        "matchedRows": matched,
        "unmatchedRows": near - matched,
        "multipleRows": multiple,
    }


def join(
    table: Table, step: JoinStep, far_frame: pl.DataFrame, log: RunLog, names: dict[str, str]
) -> tuple[Table, dict[str, object]]:
    """Join the far dataset to the table across the match.

    Blank keys never agree. Each near row is followed by its partners in the
    far dataset's file order.
    """
    far = table.prepare(step.far.dataset_id, far_frame)
    far_row = far.row_numbers[step.far.dataset_id]
    keys = [f"__key{index}" for index in range(len(_pairs(step)))]
    near_keys = {
        key: _key(step, table.column(near))
        for key, (near, _) in zip(keys, _pairs(step), strict=True)
    }
    far_keys = {
        key: _key(step, far.column(far_ref))
        for key, (_, far_ref) in zip(keys, _pairs(step), strict=True)
    }
    left = table.frame.with_row_index(_NEAR).with_columns(**near_keys)
    right = far.frame.with_columns(**far_keys)
    joined = (
        left.join(right, on=keys, how="left", nulls_equal=False, coalesce=True)
        .sort([_NEAR, far_row], nulls_last=True, maintain_order=True)
        .with_columns(pl.col(far_row).count().over(_NEAR).alias(_PARTNERS))
    )
    near_rows = table.frame.height
    per_near = joined.group_by(_NEAR).agg(pl.col(_PARTNERS).first())
    matched = per_near.filter(pl.col(_PARTNERS) > 0).height
    multiple = per_near.filter(pl.col(_PARTNERS) > 1).height
    result = report(step, near_rows, matched, multiple)
    if multiple and step.match.multiple == "refuse":
        _refuse(joined, step, table, log, names)
    if step.match.multiple == "first":
        joined = joined.filter(pl.int_range(pl.len()).over(_NEAR) == 0)
    if step.match.unmatched == "drop":
        joined = joined.filter(pl.col(far_row).is_not_null())
    frame = joined.drop([_NEAR, _PARTNERS, *keys])
    return Table(
        frame, {**table.columns, **far.columns}, {**table.row_numbers, **far.row_numbers}
    ), result


def _refuse(
    joined: pl.DataFrame, step: JoinStep, table: Table, log: RunLog, names: dict[str, str]
) -> None:
    """Stop the run, naming the near row. The key is a cell value, so only the log holds it."""
    near_row = table.row_numbers[step.near.dataset_id]
    first = joined.filter(pl.col(_PARTNERS) > 1).sort(near_row).row(0, named=True)
    near_name, far_name = names[step.near.dataset_id], names[step.far.dataset_id]
    log.write(
        f"{step.match.label} refused row {first[near_row]} of {near_name}: its key "
        f"{first[table.column(step.near)]!r} has {first[_PARTNERS]} partners in {far_name}."
    )
    raise PlanError(
        f"{step.match.label} found more than one partner in {far_name} for row "
        f"{first[near_row]} of {near_name}, and it is set to refuse that."
    )


def check(table: Table, step: JoinStep) -> tuple[Table, dict[str, object]]:
    """Keep the rows where the match's two sides, both already joined, agree."""
    agree = pl.lit(True)
    for near, far in _pairs(step):
        agree = agree & (_key(step, table.column(near)) == _key(step, table.column(far)))
    frame = table.frame.filter(agree.fill_null(False))
    return Table(frame, table.columns, table.row_numbers), report(
        step, table.frame.height, frame.height, 0
    )
