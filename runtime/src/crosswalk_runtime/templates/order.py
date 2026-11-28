"""Remove duplicate rows, and sort the output."""

from __future__ import annotations

import re
from collections.abc import Sequence

import polars as pl

from crosswalk_runtime.values import is_number_text, read_number

_WHOLE = re.compile(r"-?[0-9]+")
_NINES = str.maketrans("0123456789", "9876543210")


def _whole_place(value: str) -> tuple[int, int, str]:
    """A whole number's place among others, compared exactly by its digits at any length."""
    digits = value.lstrip("-").lstrip("0")
    if digits == "":
        return (1, 0, "")
    if value.startswith("-"):
        return (0, -len(digits), digits.translate(_NINES))
    return (2, len(digits), digits)


def remove_duplicates(frame: pl.DataFrame) -> pl.DataFrame:
    """Rows equal in every column are reduced to the first. Two blanks are equal here."""
    return frame.unique(keep="first", maintain_order=True)


def sort_rows(frame: pl.DataFrame, order: Sequence[tuple[str, bool]]) -> pl.DataFrame:
    """A stable sort by (column, descending) pairs, with blanks last in both directions.

    A column whose every value reads as a number sorts as numbers, and when
    every one is a whole number in plain digits they compare exactly at any length.
    """
    if not order:
        return frame
    keys = []
    for name, _ in order:
        values = frame.get_column(name).drop_nulls().to_list()
        if values and all(_WHOLE.fullmatch(value) for value in values):
            places = {_whole_place(value) for value in values}
            ranks = {place: rank for rank, place in enumerate(sorted(places))}
            by_text = {value: ranks[_whole_place(value)] for value in values}
            keys.append(pl.col(name).replace_strict(by_text, default=None, return_dtype=pl.UInt64))
        elif values and all(is_number_text(value) for value in values):
            keys.append(pl.col(name).map_elements(read_number, return_dtype=pl.Float64))
        else:
            keys.append(pl.col(name))
    return frame.sort(
        keys,
        descending=[descending for _, descending in order],
        nulls_last=True,
        maintain_order=True,
    )
