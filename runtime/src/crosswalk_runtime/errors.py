"""The one error the runtime raises about a plan or its data."""

from __future__ import annotations


class PlanError(Exception):
    """A plan that cannot be carried out, in plain sentences.

    Every sentence is safe to show on the canvas: it may name datasets,
    columns, matches, and formulas, which are part of the plan, but it never
    contains a cell value.
    """

    def __init__(self, *problems: str) -> None:
        if not problems:
            raise ValueError("A PlanError needs at least one problem.")
        self.problems: list[str] = list(problems)
        super().__init__(" ".join(self.problems))
