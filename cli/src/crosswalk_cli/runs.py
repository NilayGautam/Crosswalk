"""What the command does when the canvas asks it to estimate or carry out a run."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

Report = Callable[[dict[str, Any]], None]


def handle_plan_command(command: dict[str, Any], folder: Path, report: Report) -> None:
    """Answer an `estimate` or `run` command from the server.

    `command` is the command as packages/contract/src/folder.ts defines it,
    with its `runId`, `plan`, and `datasets`. `folder` is the folder the
    command runs in, which every dataset path is relative to. `report` posts
    one report body, as `reportBodySchema` defines it, and may be called as
    often as the run has something to say.
    """
    report(
        {
            "runId": command["runId"],
            "state": "failed",
            "step": "",
            "result": None,
            "error": "This version of crosswalk cannot run plans yet.",
        }
    )
