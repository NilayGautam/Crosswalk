"""The joined rows, and the run log."""

from __future__ import annotations

from dataclasses import dataclass, field

import polars as pl

from crosswalk_runtime.plan import Ref


@dataclass(frozen=True)
class Table:
    """Rows made of the datasets joined so far.

    Frame columns have internal names, so two datasets may share a column
    name. `columns` gives the frame column of each dataset column, and
    `row_numbers` the frame column holding each dataset's row number in file
    order, counting from 1, or blank for a row kept without a partner.
    """

    frame: pl.DataFrame
    columns: dict[tuple[str, str], str]
    row_numbers: dict[str, str]

    @staticmethod
    def start(dataset_id: str, frame: pl.DataFrame) -> Table:
        """The main dataset's rows, which the output starts from."""
        return Table(pl.DataFrame(), {}, {}).prepare(dataset_id, frame)

    def prepare(self, dataset_id: str, frame: pl.DataFrame) -> Table:
        """A dataset's rows with the next free internal names, ready to be joined to this table."""
        offset = len(self.row_numbers)
        renamed = {column: f"d{offset}c{index}" for index, column in enumerate(frame.columns)}
        row_number = f"d{offset}r"
        return Table(
            frame.rename(renamed).with_row_index(row_number, offset=1),
            {(dataset_id, column): internal for column, internal in renamed.items()},
            {dataset_id: row_number},
        )

    def column(self, ref: Ref) -> str:
        return self.columns[(ref.dataset_id, ref.column)]


@dataclass
class RunLog:
    """What a run did, step by step. The only place a cell value may be written."""

    lines: list[str] = field(default_factory=list)

    def write(self, line: str) -> None:
        self.lines.append(line)

    def text(self) -> str:
        return "".join(f"{line}\n" for line in self.lines)
