"""Runs bench plans with Crosswalk's local runner and prints the files each made.

Reads a JSON list of jobs on stdin, each {"id", "folder", "plan", "datasets"},
where folder holds the job's CSV files and datasets are the run's datasets as
the server sends them. Each plan is run with crosswalk_runtime.run in a copy
of its folder, as the command runs it, and the answer on stdout is a JSON list
of {"id", "error", "files"}: error is the runner's refusal in its own words, or
null, and files are the CSV files it wrote, each {"fileName", "columns", "rows"}.
"""

from __future__ import annotations

import csv
import datetime as dt
import json
import shutil
import sys
import tempfile
from pathlib import Path

from crosswalk_runtime import PlanError, run


def carry(job: dict) -> dict:
    with tempfile.TemporaryDirectory() as scratch:
        folder = Path(scratch) / "data"
        shutil.copytree(job["folder"], folder)
        try:
            outcome = run(
                job["plan"],
                job["datasets"],
                folder,
                folder / "crosswalk" / "bench",
                dt.datetime(2026, 1, 1, tzinfo=dt.UTC),
                cache=False,
            )
        except PlanError as error:
            return {"id": job["id"], "error": str(error), "files": []}
        files = []
        for made in outcome["files"]:
            path = folder / made["path"]
            if path.suffix != ".csv":
                continue
            with path.open(encoding="utf-8", newline="") as handle:
                header, *rows = list(csv.reader(handle)) or [[]]
            files.append({"fileName": path.stem, "columns": header, "rows": rows})
        return {"id": job["id"], "error": None, "files": files}


def main() -> None:
    jobs = json.load(sys.stdin)
    json.dump([carry(job) for job in jobs], sys.stdout)


if __name__ == "__main__":
    main()
