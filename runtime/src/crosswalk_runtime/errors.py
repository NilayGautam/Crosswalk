"""The errors the runtime raises: about a plan or its data, and when asked to stop."""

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


class Stopped(Exception):
    """The work was asked to stop, and stopped before its next step.

    `reason` is the sentence of whoever asked, such as "Stopped in the terminal."
    """

    def __init__(self, reason: str) -> None:
        self.reason = reason
        super().__init__(reason)
