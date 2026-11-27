"""Remove duplicate rows, and sort the output."""

from __future__ import annotations

from collections.abc import Sequence

import polars as pl

from crosswalk_runtime.values import is_number_text, read_number


def remove_duplicates(frame: pl.DataFrame) -> pl.DataFrame:
    """Rows equal in every column are reduced to the first. Two blanks are equal here."""
    return frame.unique(keep="first", maintain_order=True)


def sort_rows(frame: pl.DataFrame, order: Sequence[tuple[str, bool]]) -> pl.DataFrame:
    """A stable sort by (column, descending) pairs, with blanks last in both directions.

    A column whose every value reads as a number sorts as numbers.
    """
    if not order:
        return frame
    keys = []
    for name, _ in order:
        values = frame.get_column(name).drop_nulls().to_list()
        if values and all(is_number_text(value) for value in values):
            keys.append(pl.col(name).map_elements(read_number, return_dtype=pl.Float64))
        else:
            keys.append(pl.col(name))
    return frame.sort(
        keys,
        descending=[descending for _, descending in order],
        nulls_last=True,
        maintain_order=True,
    )
