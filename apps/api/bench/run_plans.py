"""Runs bench plans with Crosswalk's local runner and prints the files each made.

Reads a JSON list of jobs on stdin, each {"id", "folder", "plan", "datasets"},
where folder holds the job's input files and datasets are the run's datasets
as the server sends them. Each plan is run with crosswalk_runtime.run in a
scratch folder holding only copies of the datasets' own files, as the command
runs it, and the answer on stdout is a JSON list of {"id", "error", "files"}:
error is the runner's refusal in its own words, or null, and files are the
files it wrote, each {"fileName", "columns", "rows"}, read with the runtime's
own readers whatever their format, every cell as written.
"""

from __future__ import annotations

import datetime as dt
import json
import shutil
import sys
import tempfile
from pathlib import Path

import polars as pl

from crosswalk_runtime import PlanError, run
from crosswalk_runtime.plan import Dataset
from crosswalk_runtime.templates.read import _as_text, _read


def stage(source: Path, datasets: list[dict], folder: Path) -> None:
    """Copies each dataset's own file, a plain file directly in the case folder, and no other."""
    folder.mkdir()
    for dataset in datasets:
        name = dataset["path"]
        file = source / name
        if Path(name).name != name or file.is_symlink() or not file.is_file():
            raise ValueError(f"{name} is not a plain file in {source}.")
        shutil.copyfile(file, folder / name, follow_symlinks=False)


def made_file(folder: Path, path: str) -> dict:
    """A written file's cells as text, exactly as written: the runner's own reader trims them, so
    a value that pads with spaces would read as the same value without them."""
    file = folder / path
    frame = _read(
        file, Dataset(id=path, name=file.name, path=path, sheet=None, format=file.suffix[1:])
    )
    text = frame.select(
        _as_text(pl.col(column), dtype, column, file.name).alias(column)
        for column, dtype in frame.schema.items()
    )
    return {
        "fileName": file.stem,
        "columns": text.columns,
        "rows": [["" if cell is None else cell for cell in row] for row in text.rows()],
    }


def carry(job: dict) -> dict:
    with tempfile.TemporaryDirectory() as scratch:
        folder = Path(scratch) / "data"
        stage(Path(job["folder"]), job["datasets"], folder)
        try:
            outcome = run(
                job["plan"],
                job["datasets"],
                folder,
                folder / "crosswalk" / "bench",
                dt.datetime(2026, 1, 1, tzinfo=dt.UTC),
                cache=False,
            )
            files = [made_file(folder, made["path"]) for made in outcome["files"]]
        except PlanError as error:
            return {"id": job["id"], "error": str(error), "files": []}
        return {"id": job["id"], "error": None, "files": files}


def main() -> None:
    jobs = json.load(sys.stdin)
    json.dump([carry(job) for job in jobs], sys.stdout)


if __name__ == "__main__":
    main()
