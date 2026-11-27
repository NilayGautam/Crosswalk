"""Make the output columns: bring columns across the joins, and evaluate formulas.

Columns are made in list order, so a formula may use the output columns
before it. A formula's value is written as text: numbers as `text()` writes
them, true and false as words, and dates as YYYY-MM-DD.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence

import polars as pl

from crosswalk_runtime.evaluate import evaluate_rows
from crosswalk_runtime.formula import Col, Formula, Src, column_key
from crosswalk_runtime.plan import OutputColumn, Ref
from crosswalk_runtime.table import Table
from crosswalk_runtime.values import Value, to_text


class Sources:
    """The joined table's columns as lists of values, read once each."""

    def __init__(self, table: Table, dataset_ids: Mapping[str, str]) -> None:
        self.table = table
        self.dataset_ids = dataset_ids
        self.read: dict[str, list[Value]] = {}

    def bring(self, ref: Ref) -> list[Value]:
        internal = self.table.column(ref)
        if internal not in self.read:
            self.read[internal] = self.table.frame.get_column(internal).to_list()
        return self.read[internal]

    def source(self, ref: Src) -> list[Value]:
        return self.bring(Ref(self.dataset_ids[ref.dataset], ref.column))

    def evaluate(self, formula: Formula, outputs: Mapping[str, Sequence[Value]]) -> list[Value]:
        """The formula on every row, with output columns found by name ignoring case."""

        def column(ref: Col | Src) -> Sequence[Value]:
            if isinstance(ref, Col):
                return outputs[column_key(ref.name)]
            return self.source(ref)

        return evaluate_rows(formula, column, self.table.frame.height)


def make_columns(
    table: Table, columns: Sequence[OutputColumn], dataset_ids: Mapping[str, str]
) -> pl.DataFrame:
    """The output rows, one text column per output column, in list order.

    `dataset_ids` gives the id of each dataset by the name formulas use.
    """
    sources = Sources(table, dataset_ids)
    made: dict[str, Sequence[Value]] = {}
    for column in columns:
        if isinstance(column.source, Ref):
            made[column_key(column.name)] = sources.bring(column.source)
        else:
            made[column_key(column.name)] = sources.evaluate(column.source, made)
    return pl.DataFrame(
        [
            pl.Series(
                column.name, [to_text(value) for value in made[column_key(column.name)]], pl.String
            )
            for column in columns
        ],
        height=table.frame.height,
    )
