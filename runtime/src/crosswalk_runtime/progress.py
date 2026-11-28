"""Where an estimate or run is, for whoever watches it, and the way to stop it.

The runtime calls `begin` as each step starts and `end` as it finishes. A
watcher on another thread may read a `snapshot` at any time, and may ask the
work to `stop`: the next step that begins raises `Stopped` instead, so the
work only ever stops between two steps. Work asked to stop stays stopped:
when its last step finishes anyway, `finish` raises `Stopped` too, and once
the work has finished it can no longer be stopped.

Everything here is a count, a duration, or a step's name, which names a
dataset or a match but never holds a cell value.
"""

from __future__ import annotations

import os
import threading
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from pathlib import Path

from crosswalk_runtime.errors import Stopped


@dataclass(frozen=True)
class Snapshot:
    """The work at one moment."""

    # The step going on, or the last one when none is.
    step: str
    steps_done: int
    steps_total: int
    # Steps whose result was taken from the cache instead of being worked out.
    cached_steps: int
    # Rows in the result of the last step that finished, when one has.
    rows: int | None
    seconds: float
    # An estimate of the time left, once a step that was worked out has finished.
    seconds_left: float | None
    # The size on disk of what the run has written so far, but its cache, or None for an estimate.
    output_bytes: int | None

    def to_json(self) -> dict[str, object]:
        """The report's progress, as runProgressSchema in packages/contract/src/folder.ts has it."""
        return {
            "stepsDone": self.steps_done,
            "stepsTotal": self.steps_total,
            "cachedSteps": self.cached_steps,
            "rows": self.rows,
            "seconds": round(self.seconds, 3),
            "secondsLeft": None if self.seconds_left is None else round(self.seconds_left, 3),
            "outputBytes": self.output_bytes,
        }


def folder_size(folder: Path, without: Path | None = None) -> int:
    """The bytes of every file in the folder and below it but `without`.

    Files that go away meanwhile are skipped.
    """
    total = 0
    for current, folders, names in os.walk(folder):
        if without is not None:
            folders[:] = [name for name in folders if Path(current) / name != without]
        for name in names:
            try:
                total += (Path(current) / name).stat().st_size
            except OSError:
                continue
    return total


class Progress:
    """The steps of one estimate or run, as they begin and end.

    Each step has a weight, roughly the bytes of input it works through, and
    the time left is the weight still to do at the pace of the steps worked
    out so far. A step taken from the cache counts as done but says nothing
    about that pace.
    """

    def __init__(
        self,
        on_step: Callable[[Snapshot], None] | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._on_step = on_step
        self._clock = clock
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._reason = ""
        self._started = clock()
        self._total = 0
        self._total_weight = 0
        self._done = 0
        self._done_weight = 0
        self._cached = 0
        self._worked_seconds = 0.0
        self._worked_weight = 0
        self._step = ""
        self._weight = 0
        self._step_started: float | None = None
        self._rows: int | None = None
        self._output: Path | None = None
        self._not_output: Path | None = None
        self._finished = False

    def stop(self, reason: str) -> bool:
        """Ask the work to stop before its next step, saying why in a sentence.

        False when the work had finished already, so it did not stop.
        """
        with self._lock:
            if self._finished:
                return False
            self._reason = reason
            self._stop.set()
        return True

    def finish(self) -> None:
        """The work is done. Raises Stopped instead when it was asked to stop before now."""
        with self._lock:
            if self._stop.is_set():
                raise Stopped(self._reason)
            self._finished = True

    @property
    def stopping(self) -> bool:
        return self._stop.is_set()

    def expect(self, weights: Sequence[int]) -> None:
        """Steps still to come, by their weights."""
        with self._lock:
            self._total += len(weights)
            self._total_weight += sum(max(weight, 1) for weight in weights)

    def writes_to(self, folder: Path, without: Path | None = None) -> None:
        """The folder the run writes its output in, measured but for `without` in each snapshot."""
        with self._lock:
            self._output = folder
            self._not_output = without

    def begin(self, step: str, weight: int) -> None:
        """A step starts. Raises Stopped instead when the work was asked to stop."""
        if self.stopping:
            raise Stopped(self._reason)
        with self._lock:
            self._step = step
            self._weight = max(weight, 1)
            self._step_started = self._clock()
        if self._on_step is not None:
            self._on_step(self.snapshot())

    def end(self, rows: int | None, *, cached: bool = False) -> None:
        """The step that began last has finished, with this many rows in its result."""
        with self._lock:
            now = self._clock()
            started = now if self._step_started is None else self._step_started
            self._done += 1
            self._done_weight += self._weight
            if cached:
                self._cached += 1
            else:
                self._worked_seconds += now - started
                self._worked_weight += self._weight
            self._rows = rows if rows is not None else self._rows
            self._step_started = None

    def snapshot(self) -> Snapshot:
        with self._lock:
            now = self._clock()
            left = None
            if self._worked_weight > 0:
                pace = self._worked_seconds / self._worked_weight
                going = 0.0 if self._step_started is None else now - self._step_started
                left = max(0.0, (self._total_weight - self._done_weight) * pace - going)
            output, without = self._output, self._not_output
            snapshot = Snapshot(
                step=self._step,
                steps_done=self._done,
                steps_total=self._total,
                cached_steps=self._cached,
                rows=self._rows,
                seconds=now - self._started,
                seconds_left=left,
                output_bytes=None,
            )
        if output is None:
            return snapshot
        return replace(snapshot, output_bytes=folder_size(output, without))
