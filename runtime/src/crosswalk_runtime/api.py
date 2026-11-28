"""Estimate, run, and try a plan: the runtime's entry points."""

from __future__ import annotations

import datetime as dt
import json
import time
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import polars as pl

from crosswalk_runtime.cache import CACHE_FOLDER, Cache
from crosswalk_runtime.compile import VERSION, check_plan, script_text
from crosswalk_runtime.engine import carry_out, prepare, result
from crosswalk_runtime.errors import PlanError, Stopped
from crosswalk_runtime.plan import Dataset, load_plan
from crosswalk_runtime.progress import Progress
from crosswalk_runtime.synthetic import synthetic_frame
from crosswalk_runtime.table import RunLog
from crosswalk_runtime.templates.read import file_hash, locate, read_dataset
from crosswalk_runtime.templates.write import write_output
from crosswalk_runtime.work import Work

OUT_FOLDER = "crosswalk_out"


class _Files:
    """The datasets' files in the linked folder: read, hashed once each, and measured."""

    def __init__(self, folder: Path) -> None:
        self.root = folder.resolve()
        self.hashes: dict[str, str] = {}

    def read(self, dataset: Dataset) -> pl.DataFrame:
        return read_dataset(self.root, dataset)

    def fingerprint(self, dataset: Dataset) -> str:
        if dataset.path not in self.hashes:
            self.hashes[dataset.path] = file_hash(locate(self.root, dataset))
        return self.hashes[dataset.path]

    def size(self, dataset: Dataset) -> int:
        try:
            return locate(self.root, dataset).stat().st_size
        except (PlanError, OSError):
            # Reading it says what is wrong, in its own step.
            return 0

    def work(self, progress: Progress | None, cache: bool) -> Work:
        kept = Cache(self.root / OUT_FOLDER / CACHE_FOLDER) if cache else None
        return Work(progress, kept, self.fingerprint, self.size)


def estimate(
    plan: Mapping[str, Any],
    datasets: Sequence[Mapping[str, Any]],
    folder: Path,
    *,
    progress: Progress | None = None,
    cache: bool = True,
) -> dict[str, object]:
    """Every step of the plan on the real files, writing nothing but the cache.

    Gives the RunResult (runResultSchema in folder.ts) with `outputPath` null.
    Match reports are in the order the matches were applied. Each step is
    told to `progress`, which can stop the estimate before any step with
    Stopped. With `cache`, every step is kept in and reused from
    `folder/crosswalk_out/.cache/`.
    """
    started = time.perf_counter()
    prepared = check_plan(plan, datasets)
    files = _Files(folder)
    outcome = carry_out(prepared, files.read, RunLog(), files.work(progress, cache))
    return result(outcome, time.perf_counter() - started, None)


def _new_folder(out_root: Path, now: dt.datetime) -> Path:
    """A folder that did not exist before, named after the time, with -2, -3, ... when taken."""
    out_root.mkdir(parents=True, exist_ok=True)
    stamp = now.strftime("%Y-%m-%d-%H%M%S")
    number = 1
    while True:
        folder = out_root / (stamp if number == 1 else f"{stamp}-{number}")
        try:
            folder.mkdir()
        except FileExistsError:
            number += 1
        else:
            return folder


def _json(value: object) -> str:
    return json.dumps(value, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def run(
    plan: Mapping[str, Any],
    datasets: Sequence[Mapping[str, Any]],
    folder: Path,
    out_root: Path,
    now: dt.datetime,
    *,
    progress: Progress | None = None,
    cache: bool = True,
) -> dict[str, object]:
    """Carry out the plan and write a new folder `out_root/<YYYY-MM-DD-HHMMSS>[-n]/`.

    The folder holds the output file, `script.py`, `run.json`, and `log.txt`.
    `out_root` must be inside `folder`. Inputs are only read. Gives the
    RunResult with `outputPath` relative to `folder`. When the plan stops on
    the data, or `progress` is asked to stop, `run.json` and `log.txt` are
    still written, and PlanError or Stopped is raised. With `cache`, every
    step but writing is kept in and reused from `folder/crosswalk_out/.cache/`.
    """
    started = time.perf_counter()
    prepared = check_plan(plan, datasets)
    root = folder.resolve()
    if not out_root.resolve().is_relative_to(root):
        raise PlanError("The output folder must be inside the linked folder.")
    run_folder = _new_folder(out_root.resolve(), now)
    (run_folder / "script.py").write_text(script_text(plan, datasets), encoding="utf-8")
    log = RunLog()
    log.write(f"Crosswalk runtime {VERSION}. Run started {now.isoformat()}.")
    files = _Files(root)
    work = files.work(progress, cache)

    def read(dataset: Dataset) -> pl.DataFrame:
        files.fingerprint(dataset)
        return files.read(dataset)

    record: dict[str, object] = {
        "runtimeVersion": VERSION,
        "startedAt": now.isoformat(),
        "plan": plan,
        "datasets": list(datasets),
    }
    output = run_folder / f"{prepared.plan.file_name}.{prepared.plan.format}"
    # Writing is weighed by the inputs, as the steps before it are.
    writing = sum(files.size(prepared.datasets[key]) for key in prepared.needed)
    if progress is not None:
        progress.writes_to(run_folder)
        progress.expect([writing])
    try:
        outcome = carry_out(prepared, read, log, work)
        if progress is not None:
            progress.begin(f"Writing {output.name}", writing)
        renamed = write_output(outcome.frame, output, prepared.plan.format, now)
        if progress is not None:
            progress.end(outcome.frame.height)
        if renamed:
            record["stataNames"] = renamed
            log.write(f"Renamed {len(renamed)} columns to names Stata accepts; see run.json.")
        log.write(f"Wrote {output.name}: {outcome.frame.height} rows.")
        outcome.timings["total"] = round(time.perf_counter() - started, 6)
        record["timings"] = outcome.timings
        done = result(outcome, time.perf_counter() - started, output.relative_to(root).as_posix())
        record["result"] = done
        return done
    except PlanError as error:
        log.write(f"Stopped: {error}")
        record["error"] = str(error)
        raise
    except Stopped as stopped:
        log.write(stopped.reason)
        record["error"] = stopped.reason
        raise
    except Exception as error:
        # The message of an unexpected error may quote a cell, so only the log keeps it.
        log.write(f"Stopped by an internal error: {type(error).__name__}: {error}")
        record["error"] = f"The run stopped with an internal error ({type(error).__name__})."
        raise
    finally:
        record["inputs"] = [
            {"path": path, "sha256": digest} for path, digest in sorted(files.hashes.items())
        ]
        (run_folder / "run.json").write_text(_json(record), encoding="utf-8")
        (run_folder / "log.txt").write_text(log.text(), encoding="utf-8")


def run_script(
    plan: Mapping[str, Any], datasets: Sequence[Mapping[str, Any]], *, made_with: str
) -> dict[str, object]:
    """What a compiled script calls: run the plan from the current folder."""
    if made_with != VERSION:
        raise PlanError(
            f"This script was compiled by crosswalk-runtime {made_with}, but {VERSION} is "
            f"installed. Install {made_with} to run it as it was compiled."
        )
    folder = Path.cwd()
    outcome = run(plan, datasets, folder, folder / OUT_FOLDER, dt.datetime.now().astimezone())
    print(outcome["outputPath"])
    return outcome


def synthetic_check(plan: Mapping[str, Any], cards: Sequence[Mapping[str, Any]]) -> list[str]:
    """Run the plan in memory on small made-up tables shaped like each dataset's card.

    Each card is a dataset as the server stores it: an "id", the "name" the
    canvas shows, "path", "sheet", "format", and "columns" as the CLI profiled
    them. Gives every problem as a plain sentence; none means the plan ran.
    """
    try:
        datasets = {
            str(card["id"]): Dataset(
                id=str(card["id"]),
                name=str(card["name"]),
                path=str(card["path"]),
                sheet=card.get("sheet"),
                format=str(card["format"]),
            )
            for card in cards
        }
        frames = {str(card["id"]): synthetic_frame(card) for card in cards}
    except (KeyError, TypeError, ValueError) as error:
        return [f"A dataset card is not in the expected form ({error})."]
    try:
        prepared = prepare(load_plan(plan), datasets)
        carry_out(prepared, lambda dataset: frames[dataset.id], RunLog())
    except PlanError as error:
        return error.problems
    except Exception as error:
        return [
            f"The plan stopped on made-up data with an internal error ({type(error).__name__}). "
            "This is a fault in Crosswalk, not in the plan; please report it."
        ]
    return []
