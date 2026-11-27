"""What the command does when the canvas asks it to estimate or carry out a run.

Plans run on one background thread, so the command keeps listening to the
server while a run reads and writes files, and a second request that arrives
during a run is answered at once instead of waiting.

Every report goes to the server, so nothing in one may quote a cell value:
the runtime's `PlanError` messages are written for that. Any other failure is
described by what was being done, and its details are printed only here, in
the terminal.
"""

from __future__ import annotations

import threading
import traceback
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import Any

from crosswalk_runtime import PlanError, estimate, run, synthetic_check

Report = Callable[[dict[str, Any]], None]
Say = Callable[[str], None]

OUTPUT_FOLDER = "crosswalk_out"


# The longest step and error the server takes in a report (reportBodySchema in folder.ts).
MOST_STEP = 200
MOST_ERROR = 2000


def _shorten(text: str, most: int) -> str:
    if len(text) <= most:
        return text
    return text[: most - 3].rstrip() + "..."


def _body(run_id: str, state: str, step: str, result=None, error=None) -> dict[str, Any]:
    return {
        "runId": run_id,
        "state": state,
        "step": _shorten(step, MOST_STEP),
        "result": result,
        "error": None if error is None else _shorten(error, MOST_ERROR),
    }


def handle_plan_command(
    command: dict[str, Any], folder: Path, report: Report, say: Say = print
) -> None:
    """Answer an `estimate` or `run` command from the server, on this thread.

    `command` is the command as packages/contract/src/folder.ts defines it,
    with its `runId`, `plan`, and `datasets`. `folder` is the folder the
    command runs in, which every dataset path is relative to. `report` posts
    one report body, as `reportBodySchema` defines it.

    The reports are sent outside the work, so a report the server could not
    take is never mistaken for the work failing.
    """
    estimating = command["type"] == "estimate"
    what = "estimate" if estimating else "run"

    def send(body: dict[str, Any]) -> None:
        try:
            report(body)
        except Exception as error:
            done = (
                "finished" if body["state"] in ("estimated", "succeeded", "failed") else "moved on"
            )
            say(f"Crosswalk could not be told the {what} {done}: {error}")

    send(_final(command, folder, send, say))


def _final(command: dict[str, Any], folder: Path, send: Report, say: Say) -> dict[str, Any]:
    """Carry out the command, sending each step as it starts, and give the last report."""
    run_id = command["runId"]
    plan = command["plan"]
    datasets = command["datasets"]
    estimating = command["type"] == "estimate"
    started = "estimating" if estimating else "running"
    try:
        send(_body(run_id, started, "Checking the plan on made-up rows"))
        # The made-up rows are shaped by each dataset's profiled columns.
        cards = [{**dataset, "id": dataset["datasetId"]} for dataset in datasets]
        problems = synthetic_check(plan, cards)
        if problems:
            return _body(run_id, "failed", "", error=" ".join(problems))
        if estimating:
            send(_body(run_id, started, "Reading the files"))
            return _body(run_id, "estimated", "", result=estimate(plan, datasets, folder))
        send(_body(run_id, started, "Building the output file"))
        result = run(plan, datasets, folder, folder / OUTPUT_FOLDER, datetime.now())
        say(f"Wrote {result['outputPath']}")
        return _body(run_id, "succeeded", "", result=result)
    except PlanError as error:
        return _body(run_id, "failed", "", error=" ".join(error.problems) or str(error))
    except Exception:
        # The details may quote a cell, so they stay in this terminal.
        say(traceback.format_exc())
        what = "estimate" if estimating else "run"
        return _body(
            run_id,
            "failed",
            "",
            error=f"The {what} stopped because of a problem reading or writing the files. "
            "The terminal where crosswalk is running shows the details.",
        )


class PlanWorker:
    """Runs one plan at a time on a background thread."""

    def __init__(self, folder: Path, say: Say = print) -> None:
        self.folder = folder
        self.say = say
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None

    def submit(self, command: dict[str, Any], report: Report) -> bool:
        """Start the command, or report that another one is still going. True when started."""
        with self._lock:
            if self._thread is not None and self._thread.is_alive():
                report(
                    _body(
                        command["runId"],
                        "failed",
                        "",
                        error="Another estimate or run is still going in this folder. "
                        "Wait for it to finish, then try again.",
                    )
                )
                return False
            self._thread = threading.Thread(
                target=handle_plan_command,
                args=(command, self.folder, report, self.say),
                name="crosswalk-run",
                daemon=True,
            )
            self._thread.start()
            return True

    @property
    def busy(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def join(self, timeout: float | None = None) -> None:
        thread = self._thread
        if thread is not None:
            thread.join(timeout)
