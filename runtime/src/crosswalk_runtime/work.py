"""How the engine does each step: watched, stopped between steps when asked, and cached.

A step's result is a table and a few details. When the cache holds a sound
entry under the step's key, that entry is the result and the step is not
worked out again. The key covers everything the result depends on, so
caching never changes a result: see "Caching" in packages/contract/PLAN.md.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

import polars as pl

from crosswalk_runtime.cache import Cache, step_key
from crosswalk_runtime.plan import Dataset
from crosswalk_runtime.progress import Progress
from crosswalk_runtime.table import RunLog

type Result = tuple[pl.DataFrame, dict[str, Any]]


@dataclass(frozen=True)
class Done:
    frame: pl.DataFrame
    details: dict[str, Any]
    # The step's key, which the steps that start from its result are keyed by,
    # or None when the step is not cached.
    key: str | None


@dataclass
class Work:
    """The progress to tell and the cache to keep, either of which may be left out.

    `fingerprint` gives the SHA-256 of a dataset's file, and `size` its bytes,
    which weigh the steps for the time left.
    """

    progress: Progress | None = None
    cache: Cache | None = None
    fingerprint: Callable[[Dataset], str] | None = None
    size: Callable[[Dataset], int] = lambda _dataset: 1

    def expect(self, weights: list[int]) -> None:
        if self.progress is not None:
            self.progress.expect(weights)

    def read(
        self,
        log: RunLog,
        dataset: Dataset,
        label: str,
        weight: int,
        read: Callable[[], pl.DataFrame],
    ) -> Done:
        """Read a dataset, keyed by its file's SHA-256 and how it is read."""

        def file_inputs() -> list[str] | None:
            if self.fingerprint is None:
                return None
            return [self.fingerprint(dataset)]

        part = {
            "path": dataset.path,
            "sheet": dataset.sheet,
            "format": dataset.format,
            "header": dataset.header,
        }
        return self._do(log, label, weight, "read", part, file_inputs, lambda: (read(), {}))

    def step(
        self,
        log: RunLog,
        label: str,
        weight: int,
        kind: str,
        part: Mapping[str, Any],
        after: list[str | None],
        compute: Callable[[], Result],
        *,
        watched: bool = True,
    ) -> Done:
        """Carry out a step that starts from the results of the steps keyed `after`.

        A step that is not `watched` is part of another and is not told to
        the progress, though it is cached as any step is.
        """

        def inputs() -> list[str] | None:
            return None if any(key is None for key in after) else [str(key) for key in after]

        return self._do(log, label, weight, kind, part, inputs, compute, watched=watched)

    def _do(
        self,
        log: RunLog,
        label: str,
        weight: int,
        kind: str,
        part: Mapping[str, Any],
        inputs: Callable[[], list[str] | None],
        compute: Callable[[], Result],
        *,
        watched: bool = True,
    ) -> Done:
        progress = self.progress if watched else None
        if progress is not None:
            progress.begin(label, weight)
        found = None if self.cache is None else inputs()
        key = None if found is None else step_key(kind, part, found)
        saved = None if key is None or self.cache is None else self.cache.load(key)
        if saved is not None:
            frame, details = saved
            log.write(f"{label}: reused from the cache.")
        else:
            frame, details = compute()
            if key is not None and self.cache is not None:
                try:
                    self.cache.save(key, frame, details)
                except OSError as error:
                    # The result stands; only the next run has to work it out again.
                    log.write(f"{label}: could not be kept in the cache ({error.strerror}).")
        if progress is not None:
            progress.end(frame.height, cached=saved is not None)
        return Done(frame, details, key)
