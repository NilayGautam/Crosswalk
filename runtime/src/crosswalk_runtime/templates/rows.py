"""Row rules: keep the rows where a formula is true, or whose value is listed in another dataset."""

from __future__ import annotations

from collections.abc import Mapping

import polars as pl

from crosswalk_runtime.formula import Formula
from crosswalk_runtime.plan import Ref
from crosswalk_runtime.table import Table
from crosswalk_runtime.templates.columns import Sources


def keep_where(table: Table, formula: Formula, dataset_ids: Mapping[str, str]) -> Table:
    """Keep the rows where the formula is true. False and blank both drop the row."""
    values = Sources(table, dataset_ids).evaluate(formula, {})
    keep = pl.Series([value is True for value in values], dtype=pl.Boolean)
    return Table(table.frame.filter(keep), table.columns, table.row_numbers)


def keep_in_dataset(table: Table, column: Ref, listed: pl.Series, *, negate: bool) -> Table:
    """Keep the rows whose value, as text, is among the listed values, or the others when negated.

    A blank value never appears, so a negated rule keeps it.
    """
    found = pl.col(table.column(column)).is_in(listed.drop_nulls().unique().implode())
    found = found.fill_null(False)
    return Table(
        table.frame.filter(found.not_() if negate else found), table.columns, table.row_numbers
    )
