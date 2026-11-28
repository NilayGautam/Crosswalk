"""What the command does when the canvas asks it to estimate or carry out a run.

Plans run on one background thread, so the command keeps listening to the
server while a run reads and writes files, and a second request that arrives
during a run is answered at once instead of waiting.

While the work goes, each step is reported as it begins, and the figures
again every few seconds, so the canvas shows what the terminal shows. A
stop asked for in the terminal is reported at once, and the work stops
before its next step. Work asked to stop stays stopped, even when its last
step finishes meanwhile.

Every report goes to the server, so nothing in one may quote a cell value:
the runtime's `PlanError` messages are written for that, and progress is
counts and times only. Any other failure is described by what was being
done, and its details are printed only here, in the terminal.
"""

from __future__ import annotations

import threading
import traceback
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import Any, Protocol

from crosswalk_runtime import (
    PlanError,
    Progress,
    Snapshot,
    Stopped,
    estimate,
    run,
    synthetic_check,
)

from crosswalk_cli.limits import shorten

Report = Callable[[dict[str, Any]], None]
Say = Callable[[str], None]

OUTPUT_FOLDER = "crosswalk_out"
STOPPED = "Stopped in the terminal."
# How often the figures of the work going on are reported between its steps.
HEARTBEAT_SECONDS = 2.0

# The longest step and error the server takes in a report (reportBodySchema in folder.ts).
MOST_STEP = 200
MOST_ERROR = 2000


class Watch(Protocol):
    """How the terminal shows an estimate or run while it works."""

    def begin(self, what: str, progress: Progress) -> None: ...

    def step(self, snapshot: Snapshot) -> None: ...

    def end(self) -> None: ...


class PlainWatch:
    """A line for each step, for a terminal that cannot redraw, such as a log."""

    def __init__(self, say: Say) -> None:
        self.say = say

    def begin(self, what: str, progress: Progress) -> None:
        del what, progress

    def step(self, snapshot: Snapshot) -> None:
        number = snapshot.steps_done + 1
        self.say(f"{snapshot.step} (step {number} of {snapshot.steps_total}).")

    def end(self) -> None:
        return None


def _body(
    run_id: str,
    state: str,
    step: str,
    result=None,
    error=None,
    progress: Snapshot | None = None,
) -> dict[str, Any]:
    return {
        "runId": run_id,
        "state": state,
        "step": shorten(step, MOST_STEP),
        "progress": None if progress is None else progress.to_json(),
        "result": result,
        "error": None if error is None else shorten(error, MOST_ERROR),
    }


class Job:
    """One estimate or run, from the command that asked for it to its last report."""

    def __init__(
        self, command: dict[str, Any], folder: Path, report: Report, say: Say, watch: Watch
    ) -> None:
        self.command = command
        self.folder = folder
        self.say = say
        self.watch = watch
        self.run_id = command["runId"]
        self.estimating = command["type"] == "estimate"
        self.what = "estimate" if self.estimating else "run"
        self.started = "estimating" if self.estimating else "running"
        self.progress = Progress(on_step=self._stepped)
        self._report = report
        self._lock = threading.Lock()
        self._finished = False
        self._done = threading.Event()

    def send(self, body: dict[str, Any], *, last: bool = False) -> None:
        """Report to the server, unless the last report has been sent already.

        A report the server could not take is said in the terminal, never
        mistaken for the work failing.
        """
        with self._lock:
            if self._finished:
                return
            self._finished = last
        try:
            self._report(body)
        except Exception as error:
            done = "finished" if last else "moved on"
            self.say(f"Crosswalk could not be told the {self.what} {done}: {error}")

    def stop(self) -> None:
        """Stop before the next step, and tell the canvas now, unless the work has finished.

        Work asked to stop stays stopped, so nothing it reports after this is sent.
        """
        if self.progress.stop(STOPPED):
            self.send(_body(self.run_id, "failed", "", error=STOPPED), last=True)

    def carry_out(self) -> None:
        """Do the work on this thread, reporting as it goes, and send the last report."""
        beat = threading.Thread(target=self._beat, name="crosswalk-progress", daemon=True)
        beat.start()
        self.watch.begin(self.what, self.progress)
        try:
            final = self._final()
        finally:
            self._done.set()
            self.watch.end()
        self.send(final, last=True)

    def _stepped(self, snapshot: Snapshot) -> None:
        self.send(_body(self.run_id, self.started, snapshot.step, progress=snapshot))
        self.watch.step(snapshot)

    def _beat(self) -> None:
        while not self._done.wait(HEARTBEAT_SECONDS):
            snapshot = self.progress.snapshot()
            if snapshot.steps_total > 0 and not self._done.is_set():
                self.send(_body(self.run_id, self.started, snapshot.step, progress=snapshot))

    def _final(self) -> dict[str, Any]:
        """Carry out the command, and give its last report."""
        run_id, plan, datasets = self.run_id, self.command["plan"], self.command["datasets"]
        try:
            self.send(_body(run_id, self.started, "Checking the plan on made-up rows"))
            # The made-up rows are shaped by each dataset's profiled columns.
            cards = [{**dataset, "id": dataset["datasetId"]} for dataset in datasets]
            problems = synthetic_check(plan, cards)
            if problems:
                return _body(run_id, "failed", "", error=" ".join(problems))
            if self.estimating:
                result = estimate(plan, datasets, self.folder, progress=self.progress)
                return _body(run_id, "estimated", "", result=result)
            result = run(
                plan,
                datasets,
                self.folder,
                self.folder / OUTPUT_FOLDER,
                datetime.now(),
                progress=self.progress,
                resume=self.command.get("resume"),
            )
            self.say(f"Wrote {result['outputPath']}")
            return _body(run_id, "succeeded", "", result=result)
        except Stopped as stopped:
            where = (
                ""
                if self.estimating
                else f" Its folder in {OUTPUT_FOLDER} keeps what it worked out, to resume it."
            )
            self.say(f"The {self.what} stopped.{where}")
            return _body(run_id, "failed", "", error=stopped.reason)
        except PlanError as error:
            return _body(run_id, "failed", "", error=" ".join(error.problems) or str(error))
        except Exception:
            # The details may quote a cell, so they stay in this terminal.
            self.say(traceback.format_exc())
            return _body(
                run_id,
                "failed",
                "",
                error=f"The {self.what} stopped because of a problem reading or writing the "
                "files. The terminal where crosswalk is running shows the details.",
            )


class PlanWorker:
    """Runs one plan at a time on a background thread."""

    def __init__(self, folder: Path, say: Say = print, watch: Watch | None = None) -> None:
        self.folder = folder
        self.say = say
        self.watch = PlainWatch(say) if watch is None else watch
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._job: Job | None = None

    def submit(self, command: dict[str, Any], report: Report) -> bool:
        """Start the command, or report that another one is still going. True when started."""
        with self._lock:
            if self.busy:
                try:
                    report(
                        _body(
                            command["runId"],
                            "failed",
                            "",
                            error="Another estimate or run is still going in this folder. "
                            "Wait for it to finish, then try again.",
                        )
                    )
                except Exception as error:
                    self.say(f"Crosswalk could not be told the folder is busy: {error}")
                return False
            self._job = Job(command, self.folder, report, self.say, self.watch)
            self._thread = threading.Thread(
                target=self._job.carry_out, name="crosswalk-run", daemon=True
            )
            self._thread.start()
            return True

    @property
    def busy(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    @property
    def doing(self) -> str | None:
        """ "estimate" or "run" while one is going, else None."""
        job = self._job
        return job.what if job is not None and self.busy else None

    def stop(self) -> bool:
        """Stop the work going on before its next step, and report it stopped. True if any was."""
        job = self._job
        if job is None or not self.busy:
            return False
        job.stop()
        return True

    def join(self, timeout: float | None = None) -> None:
        thread = self._thread
        if thread is not None:
            thread.join(timeout)
