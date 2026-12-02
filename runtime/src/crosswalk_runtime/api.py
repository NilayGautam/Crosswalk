"""Estimate, run, and try a plan: the runtime's entry points."""

from __future__ import annotations

import bisect
import contextlib
import dataclasses
import datetime as dt
import fcntl
import itertools
import json
import os
import random
import re
import shutil
import sys
import time
from collections.abc import Iterator, Mapping, Sequence
from pathlib import Path
from types import EllipsisType
from typing import Any, BinaryIO

import polars as pl

from crosswalk_runtime.ai.decide import ClientFactory, make_client
from crosswalk_runtime.ai.keys import AiKeys
from crosswalk_runtime.audit import AUDITS, audit_problems, run_audits
from crosswalk_runtime.cache import Cache
from crosswalk_runtime.compile import VERSION, check_plan, script_text
from crosswalk_runtime.engine import (
    Engine,
    Outcome,
    Prepared,
    carry_out,
    prepare,
    resolve_pairing,
    resolve_reviewed,
    result,
    reviewed_card,
)
from crosswalk_runtime.errors import PlanError, Stopped
from crosswalk_runtime.offline import refuse_offline
from crosswalk_runtime.plan import Dataset, Plan, header_row, load_datasets, load_plan
from crosswalk_runtime.progress import Progress
from crosswalk_runtime.synthetic import synthetic_frame
from crosswalk_runtime.table import RunLog, State
from crosswalk_runtime.templates.ai_match import AiRun
from crosswalk_runtime.templates.bring import find_decisions, find_partners, reviewed_pairs
from crosswalk_runtime.templates.match import (
    FUZZY,
    Decision,
    ReviewedPair,
    fuzzy_of,
    normalize_cell,
)
from crosswalk_runtime.templates.read import file_hash, locate, read_dataset
from crosswalk_runtime.templates.write import write_output
from crosswalk_runtime.work import Work

# Inside a canvas's folder, crosswalk/<canvas>/: one folder per run.
RUNS = "runs"
# A run's own cache, inside its folder. It is deleted once the run has written its file.
RUN_CACHE = "cache"
# Held by a run while it works, so it is never offered to resume, or resumed, meanwhile.
RUNNING = "running.lock"
# The cache of the estimates since the last run, inside the canvas's folder. The next run takes it.
ESTIMATE_CACHE = "estimate-cache"
# An estimate's cache not used for this long is deleted instead of reused.
ESTIMATE_CACHE_SECONDS = 24 * 60 * 60
# Inside a run's folder: each name match's decisions, one Parquet file per Bring over.
DECISIONS = "decisions"
_SAFE_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
_RUN_NAME = re.compile(r"(\d{4}-\d{2}-\d{2}-\d{6})(?:-(\d+))?")


class _Files:
    """The datasets' files in the linked folder: read, hashed once each, and measured."""

    def __init__(self, folder: Path) -> None:
        self.root = folder.resolve()
        self.hashes: dict[str, str] = {}

    def read(self, dataset: Dataset) -> pl.DataFrame:
        """The dataset's rows, refused when its file changed while it was read.

        So the file's SHA-256, which keys the cache and is kept in the run
        record, is always that of the bytes the rows came from.
        """
        before = self.fingerprint(dataset)
        frame = read_dataset(self.root, dataset)
        if self._hash(dataset) != before:
            raise PlanError(
                f"{dataset.name} changed while it was being read. Save it, then try again."
            )
        return frame

    def fingerprint(self, dataset: Dataset) -> str:
        if dataset.path not in self.hashes:
            self.hashes[dataset.path] = self._hash(dataset)
        return self.hashes[dataset.path]

    def _hash(self, dataset: Dataset) -> str:
        try:
            return file_hash(locate(self.root, dataset))
        except OSError:
            raise PlanError(
                f"{dataset.name} could not be read. "
                "Check that the file is complete and not open in another program."
            ) from None

    def size(self, dataset: Dataset) -> int:
        try:
            return locate(self.root, dataset).stat().st_size
        except (PlanError, OSError):
            # Reading it says what is wrong, in its own step.
            return 0

    def work(self, progress: Progress | None, cache: Path | None) -> Work:
        kept = None if cache is None else Cache(cache)
        return Work(progress, kept, self.fingerprint, self.size)


def _estimate_cache(work: Path) -> Path:
    """The estimates' cache, emptied first when it has not been used for a day."""
    folder = work / ESTIMATE_CACHE
    with contextlib.suppress(OSError):
        if time.time() - folder.stat().st_mtime > ESTIMATE_CACHE_SECONDS:
            shutil.rmtree(folder, ignore_errors=True)
        else:
            os.utime(folder)
    return folder


def _runs(runs: Path) -> list[Path]:
    """The run folders in `runs`, oldest first."""
    try:
        children = list(runs.iterdir())
    except OSError:
        return []
    named = [(_RUN_NAME.fullmatch(path.name), path) for path in children if path.is_dir()]
    return [
        path
        for found, path in sorted(
            ((found, path) for found, path in named if found is not None),
            key=lambda item: (item[0][1], int(item[0][2] or 1)),
        )
    ]


def _succeeded(run_folder: Path) -> bool:
    try:
        record = json.loads((run_folder / "run.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    return isinstance(record, dict) and record.get("state") == "succeeded"


def _running(run_folder: Path) -> bool:
    """Whether a run is working in this folder now, in this process or another."""
    try:
        handle = os.open(run_folder / RUNNING, os.O_RDONLY)
    except OSError:
        return False
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return True
    finally:
        os.close(handle)
    return False


@contextlib.contextmanager
def _hold_running(run_folder: Path) -> Iterator[None]:
    """Marks the run folder as in use until the run ends. A run that dies lets go at once."""
    handle = os.open(run_folder / RUNNING, os.O_RDWR | os.O_CREAT, 0o644)
    try:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise PlanError(
                "That run is being carried out right now, by another crosswalk command."
            ) from None
        try:
            yield
        finally:
            (run_folder / RUNNING).unlink(missing_ok=True)
    finally:
        os.close(handle)


def incomplete_run(work: Path) -> str | None:
    """The name of the most recent run in `work/runs/` that can be resumed, if any.

    `work` is a canvas's folder, crosswalk/<canvas>/. A run that can be
    resumed stopped or failed, or was ended at once, still holds its cache,
    and is not being carried out right now. Starting a run that is not a
    resume deletes the cache of every run before it, so at most one run can
    be resumed.
    """
    for run_folder in reversed(_runs(work.resolve() / RUNS)):
        if (run_folder / RUN_CACHE).is_dir() and not _succeeded(run_folder):
            return None if _running(run_folder) else run_folder.name
    return None


def estimate(
    plan: Mapping[str, Any],
    datasets: Sequence[Mapping[str, Any]],
    folder: Path,
    work: Path,
    *,
    progress: Progress | None = None,
    cache: bool = True,
    offline: bool = False,
) -> dict[str, object]:
    """Every step of the plan on the real files in `folder`, writing nothing but the cache.

    Gives the RunResult (runResultSchema in folder.ts) with no paths.
    Bring over reports are in the order they were carried out. Each step is
    told to `progress`, which can stop the estimate before any step with
    Stopped. With `cache`, every step is kept in and reused from
    `work/estimate-cache/`, where `work` is the canvas's folder; the next
    run takes it over. With `offline`, a plan that calls a model is refused.
    """
    started = time.perf_counter()
    if offline:
        refuse_offline(plan)
    prepared = check_plan(plan, datasets)
    files = _Files(folder)
    kept = _estimate_cache(work) if cache else None
    outcome = carry_out(prepared, files.read, RunLog(), files.work(progress, kept))
    if progress is not None:
        progress.finish()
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


def _write_decisions(outcome: Outcome, run_folder: Path, log: RunLog) -> list[dict[str, object]]:
    """Each name match's decisions, and each Classify or Extract step's answers, as
    `decisions/<stepId>.parquet` in the run's folder.

    Gives what run.json lists of them: the step, the file relative to the
    run's folder, and its rows. A step id that is not a plain file name is
    written under a numbered name instead.
    """
    listed: list[dict[str, object]] = []
    taken: set[str] = set()
    for number, decided in enumerate(outcome.decisions, start=1):
        stem = decided.step_id
        if _SAFE_NAME.fullmatch(stem) is None or stem.lower() in taken:
            stem = f"bring-over-{number}" if decided.kind == "match" else f"ai-step-{number}"
        taken.add(stem.lower())
        path = run_folder / DECISIONS / f"{stem}.parquet"
        path.parent.mkdir(exist_ok=True)
        decided.frame.write_parquet(path)
        what = "match decisions" if decided.kind == "match" else "AI answers"
        log.write(f"Wrote {DECISIONS}/{path.name}: {decided.frame.height} {what}.")
        listed.append(
            {
                "stepId": decided.step_id,
                "file": path.relative_to(run_folder).as_posix(),
                "rows": decided.frame.height,
            }
        )
    return listed


def _start_cache(work: Path, run_folder: Path) -> Path:
    """A new run's cache: the estimates' cache, taken over. Every earlier run's cache is deleted.

    A run another command is carrying out keeps its cache.
    """
    kept = run_folder / RUN_CACHE
    for earlier in _runs(work / RUNS):
        if earlier != run_folder and not _running(earlier):
            shutil.rmtree(earlier / RUN_CACHE, ignore_errors=True)
    # When there is no estimate to take over, the run starts with an empty cache.
    with contextlib.suppress(OSError):
        _estimate_cache(work).rename(kept)
    kept.mkdir(exist_ok=True)
    return kept


def run(
    plan: Mapping[str, Any],
    datasets: Sequence[Mapping[str, Any]],
    folder: Path,
    work: Path,
    now: dt.datetime,
    *,
    progress: Progress | None = None,
    cache: bool = True,
    resume: str | None = None,
    ai_keys: AiKeys | None = None,
    ai_clients: ClientFactory = make_client,
    offline: bool = False,
) -> dict[str, object]:
    """Carry out the plan and write a new folder `work/runs/<YYYY-MM-DD-HHMMSS>[-n]/`.

    `folder` is the data folder and `work` the canvas's folder in it,
    crosswalk/<canvas>/. The run's folder holds every output file, each under
    its own name, `script.py`, `run.json`, and `log.txt`, and is marked as in
    use while the run works. `work` must be inside `folder`. Inputs are only
    read. Gives the RunResult with each path relative to `folder`. When the plan stops on
    the data, or `progress` is asked to stop, `run.json` and `log.txt` are
    still written, and PlanError or Stopped is raised. A run asked to stop
    stays stopped, even when its file was written meanwhile.

    With `cache`, every step but writing is kept in and reused from the run
    folder's `cache/`, which starts as the estimates' cache and is deleted
    once the file is written. `resume` names the run folder of a run that
    did not finish, as `incomplete_run` gives it: the run is carried out
    again in that folder, in place of what it wrote before, reusing its cache.

    `ai_keys` are the keys the run was handed for the providers its AI steps
    use, held for this run only; `ai_clients` makes the client for a step's
    provider and model, which tests replace with a fake. The answers are
    kept in `work/ai-cache/`, which outlives the run. With `offline`, a plan that
    calls a model is refused before anything is read.
    """
    started = time.perf_counter()
    if offline:
        refuse_offline(plan)
    prepared = check_plan(plan, datasets)
    # An estimate needs no audit, but a run of a name match with fuzzy or AI decisions does.
    problems = audit_problems(prepared.plan)
    if problems:
        raise PlanError(*problems)
    root = folder.resolve()
    canvas = work.resolve()
    if not canvas.is_relative_to(root):
        raise PlanError("The canvas's folder must be inside the data folder.")
    if resume is None:
        run_folder = _new_folder(canvas / RUNS, now)
    elif resume != incomplete_run(canvas):
        raise PlanError("That run can no longer be resumed. Press Run to carry out the plan again.")
    else:
        run_folder = canvas / RUNS / resume
    with _hold_running(run_folder):
        if resume is None:
            kept = _start_cache(canvas, run_folder) if cache else None
        else:
            # What the run wrote before it stopped is written again, so only its cache is kept.
            for path in run_folder.iterdir():
                if path.name not in (RUN_CACHE, RUNNING) and not path.is_dir():
                    path.unlink()
            shutil.rmtree(run_folder / DECISIONS, ignore_errors=True)
            shutil.rmtree(run_folder / AUDITS, ignore_errors=True)
            kept = run_folder / RUN_CACHE if cache else None
        ai = AiRun(AiKeys() if ai_keys is None else ai_keys, root, canvas, ai_clients)
        return _carry_out_run(
            plan, datasets, prepared, root, run_folder, kept, now, progress, resume, started, ai
        )


def _carry_out_run(
    plan: Mapping[str, Any],
    datasets: Sequence[Mapping[str, Any]],
    prepared: Prepared,
    root: Path,
    run_folder: Path,
    kept: Path | None,
    now: dt.datetime,
    progress: Progress | None,
    resume: str | None,
    started: float,
    ai: AiRun,
) -> dict[str, object]:
    """The run itself, in its folder, once that folder is held."""
    (run_folder / "script.py").write_text(script_text(plan, datasets), encoding="utf-8")
    log = RunLog()
    begun = "resumed" if resume is not None else "started"
    log.write(f"Crosswalk runtime {VERSION}. Run {begun} {now.isoformat()}.")
    files = _Files(root)
    work = files.work(progress, kept)

    def read(dataset: Dataset) -> pl.DataFrame:
        files.fingerprint(dataset)
        return files.read(dataset)

    record: dict[str, object] = {
        "runtimeVersion": VERSION,
        "startedAt": now.isoformat(),
        "plan": plan,
        "datasets": list(datasets),
    }
    outputs = [
        (file, run_folder / f"{file['fileName']}.{file['format']}")
        for file in prepared.plan.outputs
    ]
    # Writing is weighed by the inputs, as the steps before it are.
    writing = sum(files.size(prepared.datasets[key]) for key in prepared.needed)
    if progress is not None:
        progress.writes_to(run_folder, without=kept)
        progress.expect([writing for _ in outputs])
    try:
        outcome = carry_out(prepared, read, log, work, ai=ai)
        tables = {str(file["id"]): frame for file, frame in outcome.files}
        paths: dict[str, str] = {}
        stata: dict[str, dict[str, str]] = {}
        for file, output in outputs:
            frame = tables[str(file["id"])]
            if progress is not None:
                progress.begin(f"Writing {output.name}", writing)
            renamed = write_output(frame, output, str(file["format"]))
            if progress is not None:
                progress.end(frame.height)
            if renamed:
                stata[str(file["fileName"])] = renamed
                log.write(
                    f"Renamed {len(renamed)} columns of {output.name} to names Stata accepts; "
                    "see run.json."
                )
            log.write(f"Wrote {output.name}: {frame.height} rows.")
            paths[str(file["id"])] = output.relative_to(root).as_posix()
        record["decisions"] = _write_decisions(outcome, run_folder, log)
        # The audits read the decisions just written, and never change an output.
        audits, shown = run_audits(
            prepared.plan,
            outcome,
            record["decisions"],  # type: ignore[arg-type]
            run_folder,
            ai,
            log,
        )
        record["audits"] = audits
        if progress is not None:
            progress.finish()
        if stata:
            record["stataNames"] = stata
        outcome.timings["total"] = round(time.perf_counter() - started, 6)
        record["timings"] = outcome.timings
        done = result(
            outcome,
            time.perf_counter() - started,
            run_folder.relative_to(root).as_posix(),
            paths,
        )
        done["audits"] = shown
        record["state"] = "succeeded"
        record["result"] = done
        record["files"] = [
            {key: item[key] for key in ("fileName", "format", "cardId", "rows", "columns", "path")}
            for item in done["files"]  # type: ignore[union-attr]
        ]
        if kept is not None:
            shutil.rmtree(kept, ignore_errors=True)
        return done
    except PlanError as error:
        log.write(f"Stopped: {error}")
        record["state"] = "failed"
        record["error"] = str(error)
        raise
    except Stopped as stopped:
        log.write(stopped.reason)
        record["state"] = "stopped"
        record["error"] = stopped.reason
        raise
    except KeyboardInterrupt:
        # Polars raises Ctrl+C inside whichever thread is collecting. The record says what
        # the canvas shows for a stop; the interrupt itself goes on to the caller as it
        # does for any script, so a compiled script still ends on Ctrl+C with status 130.
        reason = "Stopped in the terminal."
        log.write(reason)
        record["state"] = "stopped"
        record["error"] = reason
        raise
    except Exception as error:
        # The message of an unexpected error may quote a cell, so only the log keeps it.
        log.write(f"Stopped by an internal error: {type(error).__name__}: {error}")
        record["state"] = "failed"
        record["error"] = f"The run stopped with an internal error ({type(error).__name__})."
        raise
    finally:
        record["inputs"] = [
            {"path": path, "sha256": digest} for path, digest in sorted(files.hashes.items())
        ]
        (run_folder / "run.json").write_text(_json(record), encoding="utf-8")
        (run_folder / "log.txt").write_text(log.text(), encoding="utf-8")


def run_script(
    plan: Mapping[str, Any],
    datasets: Sequence[Mapping[str, Any]],
    *,
    made_with: str,
    script: str | None = None,
) -> dict[str, object]:
    """What a compiled script calls: run the plan again from the current folder.

    The script sits where Crosswalk saved it, in crosswalk/<canvas>/runs/<run>/,
    and the new run goes beside it, in that canvas's runs/. The current
    folder is the data folder its datasets are read from.
    """
    if made_with != VERSION:
        raise PlanError(
            f"This script was compiled by crosswalk-runtime {made_with}, but {VERSION} is "
            f"installed. Install {made_with} to run it as it was compiled."
        )
    where = Path(script if script is not None else sys.argv[0]).resolve()
    if len(where.parents) < 3 or where.parents[1].name != RUNS:
        raise PlanError(
            "Run this script where Crosswalk saved it, in its canvas's runs folder, "
            "from the data folder."
        )
    folder = Path.cwd()
    outcome = run(plan, datasets, folder, where.parents[2], dt.datetime.now().astimezone())
    for file in outcome["files"]:  # type: ignore[union-attr]
        print(file["path"])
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
                columns=tuple(str(column["name"]) for column in card["columns"]),
                header=header_row(card.get("header")),
            )
            for card in cards
        }
        frames = {str(card["id"]): synthetic_frame(card) for card in cards}
    except PlanError as error:
        return [str(error)]
    except (KeyError, TypeError, ValueError) as error:
        return [f"A dataset card is not in the expected form ({error})."]
    try:
        prepared = prepare(load_plan(plan, datasets), datasets)
        carry_out(prepared, lambda dataset: frames[dataset.id], RunLog(), made_up=True)
    except PlanError as error:
        return error.problems
    except Exception as error:
        return [
            f"The plan stopped on made-up data with an internal error ({type(error).__name__}). "
            "This is a fault in Crosswalk, not in the plan; please report it."
        ]
    return []


def _count(found: Sequence[Sequence[int]], near_rows: int, far_rows: int) -> dict[str, object]:
    matched = sum(1 for rows in found if rows)
    pairs = sum(len(rows) for rows in found)
    return {
        "nearRows": near_rows,
        "farRows": far_rows,
        "pairs": pairs,
        "matchedRows": matched,
        "multipleRows": sum(1 for rows in found if len(rows) > 1),
        "unmatchedRows": near_rows - matched,
        "rowsWithAll": pairs + near_rows - matched,
        "error": None,
    }


def _key_count(
    found: Sequence[Sequence[int]],
    near_keys: Sequence[str | None],
    far_keys: Sequence[str | None],
) -> dict[str, int]:
    """How the distinct keys pair, as read: never a key, only how many.

    A near key is matched when any of its rows has a partner, and counted
    among the multiple when its partners hold more than one distinct far key,
    which is what a cleaning that merges names written apart does.
    """
    met: dict[str, set[str]] = {}
    for row, rows in enumerate(found):
        key = near_keys[row]
        if key is None or not rows:
            continue
        met.setdefault(key, set()).update(
            far for far in (far_keys[other] for other in rows) if far is not None
        )
    return {
        "nearKeys": len({key for key in near_keys if key is not None}),
        "farKeys": len({key for key in far_keys if key is not None}),
        "matchedKeys": len(met),
        "multipleKeys": sum(1 for fars in met.values() if len(fars) > 1),
    }


# The cleanings match evidence is measured under for each kind, weakest
# first, as CLEANINGS in folder.ts names them.
CLEANINGS_OF: dict[str, tuple[str, ...]] = {
    "normalized_id": ("as_is", "trim_case", "punctuation", "pad_zeros", "all"),
    "name_match": ("as_is", "trim_case", "punctuation", "legal_suffixes", "all"),
}
# The widest a key is padded to (normalizeSchema in plan.ts).
MOST_PAD = 64


def _id_cleaning(cleaning: str, width: int | None) -> dict[str, Any]:
    """A normalized ID's key cleaning for one cleaning of CLEANINGS_OF."""
    return {
        "trim": cleaning in ("trim_case", "pad_zeros", "all"),
        "stripPunctuation": cleaning in ("punctuation", "all"),
        "case": "upper" if cleaning in ("trim_case", "all") else "keep",
        "padZerosTo": width if cleaning in ("pad_zeros", "all") else None,
    }


def _name_cleaning(cleaning: str) -> dict[str, Any]:
    """A name match's cleaning for one cleaning of CLEANINGS_OF; extra spaces always go."""
    return {
        "expectExact": cleaning == "as_is",
        "clean": {
            "case": cleaning in ("trim_case", "all"),
            "punctuation": cleaning in ("punctuation", "all"),
            "legalSuffixes": cleaning in ("legal_suffixes", "all"),
            "spaces": True,
        },
    }


def _pad_width(cells: Sequence[str | None], strip: bool) -> int | None:
    """The longest key once trimmed (and stripped), to pad to: a length, never a key."""
    settings = {"trim": True, "stripPunctuation": strip, "case": "keep", "padZerosTo": None}
    widths = [len(key) for key in (normalize_cell(cell, settings) for cell in cells) if key]
    return min(max(widths), MOST_PAD) if widths else None


def _cleaned_options(
    option: Mapping[str, Any], near_cells: Sequence[str | None], far_cells: Sequence[str | None]
) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    """The option under each cleaning of its kind, with the settings each measured."""
    rule = option.get("rule") if option.get("kind") == "columns" else None
    kind = None if rule is None else rule["kind"]
    if rule is None or kind not in CLEANINGS_OF:
        raise PlanError("Cleanings are measured for a name match or a normalized ID.")
    made: list[tuple[dict[str, Any], dict[str, Any]]] = []
    for cleaning in CLEANINGS_OF[kind]:
        if kind == "name_match":
            names = _name_cleaning(cleaning)
            # Match evidence is about the cleaning, so it is measured by the rules alone.
            rules_only = {k: v for k, v in rule["nameMatch"].items() if k != "depth"}
            cleaned = {**rule, "nameMatch": {**rules_only, **names}}
            measured = {"cleaning": cleaning, "normalize": None, "names": names}
        else:
            width = None
            if cleaning in ("pad_zeros", "all"):
                strip = cleaning == "all"
                widths = [
                    w for w in (_pad_width(near_cells, strip), _pad_width(far_cells, strip)) if w
                ]
                width = max(widths) if widths else 1
            normalize = _id_cleaning(cleaning, width)
            cleaned = {**rule, "normalize": normalize}
            measured = {"cleaning": cleaning, "normalize": normalize, "names": None}
        made.append(({**option, "rule": cleaned}, measured))
    return made


def _paired_engine(
    plan: Mapping[str, Any],
    datasets: Sequence[Mapping[str, Any]],
    folder: Path,
    work: Path,
    near_id: str,
    far_id: str,
    options: Sequence[Mapping[str, Any]],
    *,
    after_step: str | EllipsisType | None = ...,
    defer_formulas: bool = False,
    cache: bool = True,
) -> tuple[Plan, Engine, int]:
    """The plan, with its proposed parts read as if accepted, an engine for two cards,
    and how many of the near card's steps it pairs after.

    Only the two cards, and the cards of any reviewed pairs the options take,
    are worked out, on the real files in `folder`, reusing the estimates'
    cache in `work`. The near card is worked out after the step `after_step`
    (before any with None), or after all its steps when it is left out; its
    later steps are neither checked nor worked out, so one that cannot be
    worked out does not stop pairing before it. With `defer_formulas`, a
    formula that does not parse stops only a step it is on that is worked out.
    """
    loaded = load_datasets(datasets)
    raw_plan = load_plan(plan, loaded, proposed=True, defer_formulas=defer_formulas)
    for card_id in (near_id, far_id):
        if raw_plan.card(card_id) is None:
            raise PlanError("A card to measure is no longer on the canvas.")
    if near_id == far_id:
        raise PlanError("A card cannot be paired with itself.")
    near_card = raw_plan.card(near_id)
    assert near_card is not None
    near_count = len(near_card.steps) if after_step is ... else near_card.step_index(after_step)
    if near_count is None:
        raise PlanError(f"That step is no longer on {raw_plan.name(near_id)}.")
    reviewed_cards = [
        card_id
        for card_id in (reviewed_card(raw_plan, option) for option in options)
        if card_id is not None and raw_plan.card(card_id) is not None
    ]
    finals = [
        (card_id, len(raw_plan.cards[card_id].steps))
        for card_id in dict.fromkeys((far_id, *reviewed_cards))
    ]
    prepared = prepare(raw_plan, loaded, [(near_id, near_count), *finals])
    files = _Files(folder)
    kept = _estimate_cache(work) if cache else None
    engine = Engine(prepared, files.read, RunLog(), files.work(None, kept))
    return raw_plan, engine, near_count


def _partners_of(
    raw_plan: Plan,
    engine: Engine,
    option: Mapping[str, Any],
    near_id: str,
    far_id: str,
    near: State,
    far: State,
    label: str,
) -> tuple[list[list[int]], list[Decision] | None, str, str]:
    """Each near row's partners under one pairing, by the rules alone, never an AI step.

    Gives the partners, a name match's decisions when it has a fuzzy step
    (else None), and the two key columns as resolved on their cards. Raises
    PlanError, in a plain sentence, when the pairing cannot be followed.
    """
    left, right, rule, _link = resolve_pairing(raw_plan, option, near_id, far_id, near, far, label)
    pairs: list[ReviewedPair] = []
    reviewed_id = reviewed_card(raw_plan, option)
    if reviewed_id is not None:
        if raw_plan.card(reviewed_id) is None:
            raise PlanError(
                f"{label} takes reviewed pairs from a card that is no longer on the canvas."
            )
        state = engine.final(reviewed_id).state
        columns = resolve_reviewed(raw_plan, rule, state, label)
        assert columns is not None
        pairs = reviewed_pairs(state, *columns, label, raw_plan.name(reviewed_id))
    if rule["kind"] == "name_match" and fuzzy_of(rule["nameMatch"]) is not None:
        decided = find_decisions(near, far, left, right, rule, pairs)
        return [list(decision.partnerRows) for decision in decided], decided, left, right
    return find_partners(near, far, left, right, rule, pairs), None, left, right


def measure(
    plan: Mapping[str, Any],
    datasets: Sequence[Mapping[str, Any]],
    folder: Path,
    work: Path,
    request: Mapping[str, Any],
    *,
    cache: bool = True,
) -> dict[str, object]:
    """How the rows of two cards pair under each option, in counts only.

    `request` is measureRequestSchema in folder.ts: the near and far cards,
    and the pairing options. Both cards are worked out on the real files in
    `folder` as they stand after all their steps, with the plan's proposed
    parts read as if accepted, reusing the estimates' cache in `work`.
    Gives `{"counts": [...]}`, one measureCountSchema for each option in
    order, with how many distinct keys pair as well as rows; an option that
    cannot be measured has a plain sentence as its `error` and zero counts.
    With `cleanings`, the one option, a name match or normalized ID by its
    own columns, is measured under each cleaning of CLEANINGS_OF instead,
    each count saying which cleaning and the settings it measured: match
    evidence. Never a key or a cell. Raises PlanError when the cards cannot
    be worked out at all.
    """
    near_id, far_id = str(request["near"]), str(request["far"])
    raw_plan, engine, _near_count = _paired_engine(
        plan, datasets, folder, work, near_id, far_id, request["options"], cache=cache
    )
    near = engine.final(near_id).state
    far = engine.final(far_id).state

    def counted(option: Mapping[str, Any]) -> dict[str, object]:
        try:
            found, decided, left, right = _partners_of(
                raw_plan, engine, option, near_id, far_id, near, far, "This option"
            )
        except PlanError as error:
            return {
                **_count([[] for _ in range(near.height)], near.height, far.height),
                "error": str(error),
            }
        # The rows a fuzzy step would match at its similarity: a count, never a name.
        fuzzy_rows = (
            {"fuzzyRows": sum(1 for decision in decided if decision.source == FUZZY)}
            if decided is not None
            else {}
        )
        return {
            **_count(found, near.height, far.height),
            **_key_count(found, near.values(left), far.values(right)),
            **fuzzy_rows,
        }

    if not request.get("cleanings"):
        return {"counts": [counted(option) for option in request["options"]]}
    (option,) = request["options"]
    # The key columns' cells, for the width to pad to; a column no longer on its card
    # leaves every cleaning to say so in its own count.
    left = near.resolve(str(option.get("left")))
    right = far.resolve(str(option.get("right")))
    near_cells = [] if left is None else near.values(left)
    far_cells = [] if right is None else far.values(right)
    counts = [
        {**counted(cleaned), "cleaning": measured}
        for cleaned, measured in _cleaned_options(option, near_cells, far_cells)
    ]
    return {"counts": counts}


# Inside a canvas's folder: the sample pairs drawn before a run, one CSV file per draw.
SAMPLE_PAIRS = "sample-pairs"
# The most sample pairs drawn at once (SAMPLE_PAIRS_MAX in folder.ts).
MOST_SAMPLE_PAIRS = 500


@dataclasses.dataclass(frozen=True)
class SampledPairs:
    """What a draw of sample pairs wrote: the file, how many pairs it holds, and of how many."""

    path: Path
    pairs: int
    total: int
    seed: int
    # The two cards as the canvas names them, such as "cases.csv and firms.csv".
    label: str
    # True when a cell or heading begins like a spreadsheet formula: the file then holds
    # the same CSV but is named .txt, for the command to open in a known text editor, never a
    # spreadsheet, which could run a cell as a formula.
    as_text: bool = False


def _slug(name: str) -> str:
    """A card's name as part of a file name: letters, digits and dashes, without its extension."""
    stem = Path(name).stem if Path(name).suffix else name
    return re.sub(r"[^a-z0-9]+", "-", stem.lower()).strip("-")[:40] or "card"


def _headers(names: Sequence[str]) -> list[str]:
    """The headers in order, a repeated one numbered, since a file's headers must differ."""
    made: list[str] = []
    for name in names:
        header, number = name, 2
        while header in made:
            header = f"{name} ({number})"
            number += 1
        made.append(header)
    return made


def sample_pairs(
    plan: Mapping[str, Any],
    datasets: Sequence[Mapping[str, Any]],
    folder: Path,
    work: Path,
    request: Mapping[str, Any],
    seed: int,
    *,
    cache: bool = True,
) -> SampledPairs:
    """Draws seeded pairs of rows a pairing makes, before any run, into a file for the person.

    `request` is pairsRequestSchema in folder.ts: the near and far
    cards, the pairing, where on the near card to pair (after the step
    `afterStep`, before any with null, or after all its steps when left out),
    and how many pairs. Both cards are worked out on the real files in
    `folder`, as `measure` works them out, and paired by the rules alone: an
    AI step is never asked. `count` pairs are drawn with `seed` from every
    pair, so the same seed always gives the same pairs, and written in the
    near card's order to `sample-pairs/<near>-<far>-<seed>.csv` in `work`,
    the canvas's folder, with -2, -3, ... when that name is taken; named
    .txt instead when a cell or heading begins like a spreadsheet formula,
    for the command to open in a known text editor with every value as written.
    Each row is one pair:
    its rows on each card, counting from 1, how many partners the near row
    has, and every column of both rows. Beside the file, only the estimates'
    cache in `work` is written, when `cache` is on, so drawing pairs never
    changes the plan or an output. Raises PlanError, in a plain sentence that
    quotes no cell, when there are no pairs to draw.
    """
    count = int(request["count"])
    if not 1 <= count <= MOST_SAMPLE_PAIRS:
        raise PlanError(f"Ask for between 1 and {MOST_SAMPLE_PAIRS} pairs.")
    near_id, far_id = str(request["near"]), str(request["far"])
    option = request["pairing"]
    raw_plan, engine, near_count = _paired_engine(
        plan,
        datasets,
        folder,
        work,
        near_id,
        far_id,
        [option],
        after_step=request.get("afterStep", ...),
        defer_formulas=True,
        cache=cache,
    )
    near = engine.at(near_id, near_count).state
    far = engine.final(far_id).state
    found, _decided, _left, _right = _partners_of(
        raw_plan, engine, option, near_id, far_id, near, far, "This pairing"
    )
    # Pairs are drawn by their place among every pair, so a key with many partners
    # never makes a list of every pair.
    ends = list(itertools.accumulate(len(partners) for partners in found))
    total = ends[-1] if ends else 0
    near_name, far_name = raw_plan.name(near_id), raw_plan.name(far_id)
    if total == 0:
        raise PlanError(
            f"No row of {near_name} pairs with a row of {far_name} this way, "
            "so there are no pairs to see."
        )
    places = sorted(random.Random(seed).sample(range(total), min(count, total)))
    near_rows = [bisect.bisect_right(ends, place) for place in places]
    far_rows = [
        found[row][place - (ends[row] - len(found[row]))]
        for row, place in zip(near_rows, places, strict=True)
    ]
    drawn = places
    headers = _headers(
        [
            "Pair",
            f"Row in {near_name}",
            f"Row in {far_name}",
            "Partners",
            *(f"{near_name}: {near.names[column]}" for column in near.ids),
            *(f"{far_name}: {far.names[column]}" for column in far.ids),
        ]
    )
    cells: list[pl.Series] = [
        pl.Series(range(1, len(drawn) + 1), dtype=pl.Int64),
        pl.Series([row + 1 for row in near_rows], dtype=pl.Int64),
        pl.Series([row + 1 for row in far_rows], dtype=pl.Int64),
        pl.Series([len(found[row]) for row in near_rows], dtype=pl.Int64),
        *(near.frame.get_column(column)[near_rows] for column in near.ids),
        *(far.frame.get_column(column)[far_rows] for column in far.ids),
    ]
    table = pl.DataFrame(
        [series.alias(header) for header, series in zip(headers, cells, strict=True)]
    )
    as_text = _formula_like(table)
    path, handle = _new_file(
        work, f"{_slug(near_name)}-{_slug(far_name)}-{seed}", ".txt" if as_text else ".csv"
    )
    with handle:
        # With a byte order mark, a spreadsheet opened by double-clicking reads accents as written.
        table.write_csv(handle, include_bom=True)
    return SampledPairs(path, len(drawn), total, seed, f"{near_name} and {far_name}", as_text)


# A cell a spreadsheet may run as a formula: one that begins with =, +, -, @, a tab or a
# carriage return, unless it is only a number, which a spreadsheet reads as that number.
_FORMULA_START = re.compile(r"^[=+\-@\t\r]")
_NUMBER = re.compile(r"^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$")


def _formula_like(table: pl.DataFrame) -> bool:
    """Whether any heading or cell of the sample would begin like a spreadsheet formula."""

    def risky(text: str) -> bool:
        return bool(_FORMULA_START.match(text)) and not _NUMBER.match(text)

    if any(risky(header) for header in table.columns):
        return True
    for column in table.columns:
        texts = table.get_column(column).cast(pl.String, strict=False)
        if any(risky(text) for text in texts.drop_nulls().unique().to_list()):
            return True
    return False


def _new_file(work: Path, stem: str, suffix: str) -> tuple[Path, BinaryIO]:
    """A new file `<stem><suffix>` in the canvas's sample-pairs folder, -2, -3, ... when taken.

    The folder is opened from the canvas's own folder and held while the file
    is made in it, so it cannot be a link out of the canvas, even one put
    there meanwhile. Each name is made only if nothing has it, not even a
    link, so two draws at once each get a file and neither writes over the
    other's.
    """
    canvas = work.resolve()
    canvas.mkdir(parents=True, exist_ok=True)
    held = os.open(canvas, os.O_RDONLY | os.O_DIRECTORY)
    try:
        with contextlib.suppress(FileExistsError):
            os.mkdir(SAMPLE_PAIRS, dir_fd=held)
        try:
            folder = os.open(
                SAMPLE_PAIRS, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=held
            )
        except OSError:
            raise PlanError(
                f"The canvas's {SAMPLE_PAIRS} folder leads out of the canvas, "
                "so no pairs were written."
            ) from None
    finally:
        os.close(held)
    try:
        number = 1
        while True:
            name = f"{stem}{suffix}" if number == 1 else f"{stem}-{number}{suffix}"
            try:
                made = os.open(
                    name,
                    os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                    0o666,
                    dir_fd=folder,
                )
            except FileExistsError:
                number += 1
                continue
            return canvas / SAMPLE_PAIRS / name, os.fdopen(made, "wb")
    finally:
        os.close(folder)
