"""Step results kept on this machine, so the run after an estimate, or a resumed run, reuses them.

Each entry is a folder named by its key, holding the step's table as Parquet
and `entry.json` with what else the step gave. An entry is written whole in a
folder of its own and then renamed into place, so a reader only ever finds a
complete one. An entry that does not read back exactly as it was written is
removed and worked out again.

Everything in the cache was read from the user's own files, and none of it is
ever sent anywhere.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import time
import uuid
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import polars as pl

from crosswalk_runtime.templates.read import file_hash
from crosswalk_runtime.version import VERSION

_TABLE = "table.parquet"
_ENTRY = "entry.json"
_UNFINISHED = ".unfinished-"
# An entry still unfinished after this long was left by a command that was ended at once.
_ABANDONED_SECONDS = 24 * 60 * 60


def canonical(value: object) -> str:
    """JSON with sorted keys and no spaces, so equal parts always read the same."""
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def step_key(kind: str, part: Mapping[str, Any], inputs: list[str]) -> str:
    """The key of a step: the runtime's version, the plan part it carries out, and its inputs.

    `inputs` are the SHA-256 of each file the step reads and the keys of the
    steps whose results it starts from.
    """
    text = canonical({"runtime": VERSION, "kind": kind, "part": part, "inputs": inputs})
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class Cache:
    """The entries in one folder: a run's `cache/`, or `crosswalk_out/estimate-cache/`."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self._cleared = False

    def load(self, key: str) -> tuple[pl.DataFrame, dict[str, Any]] | None:
        """The table and details saved under the key, or None when there is no sound entry."""
        entry = self.folder / key
        if not entry.is_dir():
            return None
        try:
            saved = json.loads((entry / _ENTRY).read_text(encoding="utf-8"))
            table = entry / _TABLE
            if saved["key"] != key or saved["sha256"] != file_hash(table):
                raise ValueError("The entry does not match what was saved.")
            return pl.read_parquet(table), saved["details"]
        except (OSError, ValueError, KeyError, TypeError, pl.exceptions.PolarsError):
            shutil.rmtree(entry, ignore_errors=True)
            return None

    def save(self, key: str, frame: pl.DataFrame, details: Mapping[str, Any]) -> None:
        """Keep the table and details under the key. Raises OSError when they cannot be written."""
        self.folder.mkdir(parents=True, exist_ok=True)
        self._clear_abandoned()
        unfinished = self.folder / f"{_UNFINISHED}{uuid.uuid4().hex}"
        unfinished.mkdir()
        try:
            frame.write_parquet(unfinished / _TABLE)
            entry = {"key": key, "sha256": file_hash(unfinished / _TABLE), "details": details}
            (unfinished / _ENTRY).write_text(canonical(entry), encoding="utf-8")
            try:
                unfinished.rename(self.folder / key)
            except OSError:
                # An entry with this key is in place already, from another step that made it.
                if not (self.folder / key).is_dir():
                    raise
        finally:
            shutil.rmtree(unfinished, ignore_errors=True)

    def _clear_abandoned(self) -> None:
        """Remove entries left unfinished long ago, once per cache."""
        if self._cleared:
            return
        self._cleared = True
        cutoff = time.time() - _ABANDONED_SECONDS
        for path in self.folder.glob(f"{_UNFINISHED}*"):
            try:
                if path.stat().st_mtime < cutoff:
                    shutil.rmtree(path, ignore_errors=True)
            except OSError:
                continue
