"""A card's rows as they stand at one point of its steps, and the run log."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

import polars as pl

from crosswalk_runtime.formula import column_key


def free_name(taken: Sequence[str], name: str) -> str:
    """A name the card does not have yet: the name, or with a number after it, as cards.ts does."""
    keys = {column_key(item) for item in taken}
    if column_key(name) not in keys:
        return name
    number = 2
    while column_key(f"{name} {number}") in keys:
        number += 1
    return f"{name} {number}"


@dataclass(frozen=True)
class State:
    """A card at one point: its rows, and the names of its columns.

    The frame holds the columns that are not going away, in the card's order,
    each named by its column id, every cell text or blank. `names` gives each
    column's name, and `redirects` where each column that went away now
    points, as `resolveColumn` in cards.ts follows them. `pairs` gives the
    name a Stack pairs a column by when that is not its name, as `pairsAs`
    in cards.ts does: None for a restored column, which a Stack keeps apart.
    """

    frame: pl.DataFrame
    names: dict[str, str]
    redirects: dict[str, str] = field(default_factory=dict)
    pairs: dict[str, str | None] = field(default_factory=dict)

    @property
    def ids(self) -> list[str]:
        return list(self.frame.columns)

    @property
    def live_names(self) -> list[str]:
        return [self.names[column] for column in self.frame.columns]

    @property
    def height(self) -> int:
        return self.frame.height

    def resolve(self, column_id: str) -> str | None:
        """The id of the column an id names now, following columns that went away, or None."""
        current = column_id
        for _ in range(1000):
            following = self.redirects.get(current)
            if following is None:
                break
            current = following
        return current if current in self.frame.columns else None

    def pair(self, column_id: str) -> str | None:
        """The name a Stack pairs the column by, or None when a Stack keeps it apart."""
        return self.pairs[column_id] if column_id in self.pairs else self.names[column_id]

    def values(self, column_id: str) -> list[str | None]:
        return self.frame.get_column(column_id).to_list()

    def details(self) -> dict[str, Any]:
        """What a cached step keeps beside the rows, to make the same State again."""
        return {"names": self.names, "redirects": self.redirects, "pairs": self.pairs}

    @staticmethod
    def from_details(frame: pl.DataFrame, details: dict[str, Any]) -> State:
        return State(
            frame, dict(details["names"]), dict(details["redirects"]), dict(details["pairs"])
        )

    def carried(self) -> State:
        """The card's columns as a derived card starts with them: only those not going away."""
        return State(
            self.frame,
            {column: self.names[column] for column in self.ids},
            {},
            {column: self.pairs[column] for column in self.ids if column in self.pairs},
        )


def text_frame(columns: dict[str, list[str | None]], height: int) -> pl.DataFrame:
    """A frame of text columns, in the given order."""
    return pl.DataFrame(
        [pl.Series(name, values, pl.String) for name, values in columns.items()], height=height
    )


@dataclass
class RunLog:
    """What a run did, step by step. The only place a cell value may be written."""

    lines: list[str] = field(default_factory=list)

    def write(self, line: str) -> None:
        self.lines.append(line)

    def text(self) -> str:
        return "".join(f"{line}\n" for line in self.lines)
