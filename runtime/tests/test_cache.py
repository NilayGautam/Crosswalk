"""Every step is cached by inputs, plan part, and runtime version, and never changes a result.

The cache lasts only until the file is written: estimates share one, the run
after them takes it over, and it is kept only by a run that did not finish.
"""

from __future__ import annotations

import datetime as dt
import importlib.metadata
import json
import os
import time
from pathlib import Path
from typing import Any

import pytest

from conftest import dataset, derived, output, plan, start, write_csv
from crosswalk_runtime import PlanError, Progress, Snapshot, Stopped, estimate, incomplete_run, run
from crosswalk_runtime import api as api_module
from crosswalk_runtime import cache as cache_module
from test_run import DATASETS, EXPECTED_CSV, EXPECTED_RESULT, RUN, full_plan, make_folder

NOW = dt.datetime(2026, 11, 27, 14, 2, 5)
# The steps of full_plan, in the order they are worked out: each card as its files need it.
STEPS = [
    "Reading cases.csv",
    "Reading firms.csv",
    "Step 1 on cases.csv (Bring over)",
    "Reading excluded.csv",
    "Step 2 on cases.csv (Keep)",
    "Step 3 on cases.csv (Keep)",
    "Step 4 on cases.csv (Formula)",
    "Step 5 on cases.csv (Formula)",
    "Making output",
    "Making firms",
]
WRITES = ["Writing output.csv", "Writing firms.csv"]


class Watched:
    """A Progress that records every step as it begins, and the last snapshot."""

    def __init__(self) -> None:
        self.steps: list[str] = []
        self.progress = Progress(on_step=lambda snapshot: self.steps.append(snapshot.step))

    @property
    def last(self) -> Snapshot:
        return self.progress.snapshot()


def entries(folder: Path) -> list[Path]:
    return sorted((folder / "crosswalk" / "panel" / "estimate-cache").iterdir())


def counts(result: dict) -> dict:
    return {
        "files": [{**file, "path": None} for file in result["files"]],
        **{
            key: value for key, value in result.items() if key not in ("seconds", "files", "folder")
        },
        "folder": None,
    }


def test_a_second_estimate_reuses_every_step(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    first, second = Watched(), Watched()
    assert counts(
        estimate(
            full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", progress=first.progress
        )
    ) == (EXPECTED_RESULT)
    assert first.steps == STEPS
    assert (first.last.steps_done, first.last.steps_total, first.last.cached_steps) == (10, 10, 0)
    assert len(entries(folder)) == 10

    assert counts(
        estimate(
            full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", progress=second.progress
        )
    ) == (EXPECTED_RESULT)
    assert (second.last.steps_done, second.last.cached_steps) == (10, 10)


def test_changing_one_files_columns_redoes_only_that_file(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    changed = full_plan()
    changed["outputs"][1] = output("firms-file", "firms", ["gvkey"], file_name="firms")
    watched = Watched()
    run(changed, DATASETS, folder, folder / "crosswalk" / "panel", NOW, progress=watched.progress)
    # Writing is never cached, so making that one file and writing are the only steps worked out.
    assert (watched.last.steps_total, watched.last.cached_steps) == (12, 9)
    run_folder = folder / RUN
    written = (run_folder / "firms.csv").read_text("utf-8")
    assert written.splitlines() == ["gvkey", "001004", "002000", "000077"]
    # The run took the estimates' cache over and deleted it once the file was written.
    assert sorted(path.name for path in (folder / "crosswalk" / "panel").iterdir()) == ["runs"]
    assert sorted(path.name for path in run_folder.iterdir()) == [
        "firms.csv",
        "log.txt",
        "output.csv",
        "run.json",
        "script.py",
    ]


def test_a_changed_input_file_redoes_what_reads_it(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    write_csv(folder, "firms.csv", ["gvkey", "name"], [["001004", "Acme"], ["000077", "Gamma"]])
    watched = Watched()
    cached = estimate(
        full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", progress=watched.progress
    )
    # cases.csv and excluded.csv are read from the cache; firms.csv and all after it are not.
    assert watched.last.cached_steps == 2
    assert counts(cached) == counts(
        estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", cache=False)
    )
    assert cached["bringOvers"][0]["matchedRows"] == 3


def test_a_changed_plan_part_redoes_it_and_what_follows(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    changed = full_plan()
    changed["links"][0]["rule"]["normalize"]["padZerosTo"] = None
    watched = Watched()
    cached = estimate(
        changed, DATASETS, folder, folder / "crosswalk" / "panel", progress=watched.progress
    )
    # The three reads and the firms file are reused; the Bring over and all after it are not.
    assert watched.last.cached_steps == 4
    assert counts(cached) == counts(
        estimate(changed, DATASETS, folder, folder / "crosswalk" / "panel", cache=False)
    )
    assert cached["bringOvers"][0]["matchedRows"] == 0


def test_a_step_cached_by_other_runtime_code_is_not_reused(tmp_path: Path, monkeypatch) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    # Another release of the runtime, or of a reader it uses, is another fingerprint.
    monkeypatch.setattr(cache_module, "runtime_fingerprint", lambda: "other code")
    watched = Watched()
    assert counts(
        estimate(
            full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", progress=watched.progress
        )
    ) == (EXPECTED_RESULT)
    assert watched.last.cached_steps == 0
    assert len(entries(folder)) == 20


@pytest.mark.parametrize(
    "change",
    [
        lambda monkeypatch: monkeypatch.setattr(cache_module, "VERSION", "99.0.0"),
        lambda monkeypatch: monkeypatch.setattr(
            cache_module,
            "version",
            lambda name: "0.0.1" if name == "polars" else importlib.metadata.version(name),
        ),
        lambda monkeypatch: monkeypatch.setattr(cache_module.sys, "version", "3.99.0 (other)"),
        # The name match's lexical stage reads these, so they decide its decisions too.
        lambda monkeypatch: monkeypatch.setattr(
            cache_module,
            "version",
            lambda name: "0.0.1" if name == "rapidfuzz" else importlib.metadata.version(name),
        ),
        lambda monkeypatch: monkeypatch.setattr(
            cache_module,
            "version",
            lambda name: "0.0.1" if name == "anyascii" else importlib.metadata.version(name),
        ),
        lambda monkeypatch: monkeypatch.setattr(
            cache_module.Path,
            "read_bytes",
            lambda path, read=cache_module.Path.read_bytes: (
                b"another list" if path.name == "nicknames.csv" else read(path)
            ),
        ),
    ],
    ids=[
        "the runtime's version",
        "a reader library's version",
        "the Python version",
        "the typo library's version",
        "the accent library's version",
        "the nickname list",
    ],
)
def test_the_fingerprint_changes_with_the_runtime_its_data_and_its_libraries(
    monkeypatch, change
) -> None:
    before = cache_module.runtime_fingerprint()
    change(monkeypatch)
    cache_module.runtime_fingerprint.cache_clear()
    try:
        assert cache_module.runtime_fingerprint() != before
    finally:
        monkeypatch.undo()
        cache_module.runtime_fingerprint.cache_clear()
    assert cache_module.runtime_fingerprint() == before


@pytest.mark.parametrize(
    "damage",
    [
        lambda entry: (entry / "table.parquet").write_bytes(b"not parquet"),
        lambda entry: (entry / "table.parquet").write_bytes(
            (entry / "table.parquet").read_bytes()[:-40]
        ),
        lambda entry: (entry / "entry.json").write_text("{", encoding="utf-8"),
        lambda entry: (entry / "entry.json").unlink(),
    ],
    ids=["replaced", "cut short", "unreadable details", "details missing"],
)
def test_a_damaged_entry_is_ignored_and_rebuilt(tmp_path: Path, damage) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    for entry in entries(folder):
        damage(entry)
    watched = Watched()
    assert counts(
        estimate(
            full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", progress=watched.progress
        )
    ) == (EXPECTED_RESULT)
    assert watched.last.cached_steps == 0
    again = Watched()
    estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", progress=again.progress)
    assert again.last.cached_steps == 10


def test_an_entry_that_no_longer_matches_its_saved_table_is_rebuilt(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    first, second = entries(folder)[:2]
    # Each table is whole and readable, but no longer the one its details were saved with.
    (first / "table.parquet").write_bytes((second / "table.parquet").read_bytes())
    watched = Watched()
    assert counts(
        estimate(
            full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", progress=watched.progress
        )
    ) == (EXPECTED_RESULT)
    assert watched.last.cached_steps < 10


def test_the_cache_holds_only_finished_entries(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    for entry in entries(folder):
        assert sorted(path.name for path in entry.iterdir()) == ["entry.json", "table.parquet"]
        saved = json.loads((entry / "entry.json").read_text(encoding="utf-8"))
        assert saved["key"] == entry.name


@pytest.mark.parametrize("format", ["csv", "xlsx", "dta"])
def test_the_output_is_byte_identical_with_and_without_the_cache(
    tmp_path: Path, format: str
) -> None:
    folder = make_folder(tmp_path)
    raw = full_plan(format=format)
    out = folder / "crosswalk" / "panel"
    without = run(raw, DATASETS, folder, out, NOW, cache=False)
    estimate(raw, DATASETS, folder, folder / "crosswalk" / "panel")
    watched = Watched()
    cached = run(raw, DATASETS, folder, out, NOW, progress=watched.progress)
    assert watched.last.cached_steps == 10
    # That run deleted its cache, so the next one works every step out again.
    again = Watched()
    filling = run(raw, DATASETS, folder, out, NOW, progress=again.progress)
    assert again.last.cached_steps == 0
    outputs = [
        (folder / done["files"][0]["path"]).read_bytes() for done in (without, filling, cached)
    ]
    assert outputs[0] == outputs[1] == outputs[2]
    expected = json.loads(json.dumps(EXPECTED_RESULT))
    expected["files"][0]["format"] = format
    assert counts(without) == counts(filling) == counts(cached) == expected
    if format == "csv":
        assert outputs[0].decode("utf-8") == EXPECTED_CSV


@pytest.mark.parametrize("format", ["csv", "xlsx", "dta"])
def test_runs_at_different_times_write_the_same_bytes(
    tmp_path: Path, format: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    import xlsxwriter.core

    class Clock(dt.datetime):
        ticks = 0

        @classmethod
        def now(cls, tz: dt.tzinfo | None = None) -> Clock:
            cls.ticks += 1
            return cls(2026, 11, 27, 14, 2, 5, tzinfo=tz) + dt.timedelta(hours=cls.ticks)

    monkeypatch.setattr(xlsxwriter.core, "datetime", Clock)
    folder = make_folder(tmp_path)
    raw = full_plan(format=format)
    out = folder / "crosswalk" / "panel"
    first = run(raw, DATASETS, folder, out, NOW, cache=False)
    later = run(raw, DATASETS, folder, out, NOW + dt.timedelta(days=1), cache=False)
    assert first["files"][0]["path"] != later["files"][0]["path"]
    assert (folder / first["files"][0]["path"]).read_bytes() == (
        folder / later["files"][0]["path"]
    ).read_bytes()


def test_a_cached_bring_over_keeps_the_same_column_names(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    # A plan that only changes a file's columns starts from the cached card and its names.
    changed = full_plan()
    changed["outputs"][0] = output("cases-file", "cases", ["b1:0", "gvkey"], file_name="output")
    cached = run(changed, DATASETS, folder, folder / "crosswalk" / "panel", NOW)
    fresh = run(changed, DATASETS, folder, folder / "crosswalk" / "panel", NOW, cache=False)
    assert (folder / cached["files"][0]["path"]).read_text("utf-8").startswith("name,gvkey\n")
    assert (folder / cached["files"][0]["path"]).read_bytes() == (
        folder / fresh["files"][0]["path"]
    ).read_bytes()


def test_progress_names_each_step_and_measures_the_output(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    snapshots: list[Snapshot] = []
    progress = Progress(on_step=snapshots.append)
    done = run(
        full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", NOW, progress=progress
    )
    assert [snapshot.step for snapshot in snapshots] == [*STEPS, *WRITES]
    assert [snapshot.steps_done for snapshot in snapshots] == list(range(12))
    assert {snapshot.steps_total for snapshot in snapshots} == {12}
    assert snapshots[3].rows == 5
    final = progress.snapshot()
    assert (final.steps_done, final.rows) == (12, 3)
    assert final.seconds_left == 0
    run_folder = folder / str(done["folder"])
    assert final.output_bytes == sum(path.stat().st_size for path in run_folder.iterdir())
    assert final.to_json()["stepsDone"] == 12


def test_what_is_written_so_far_leaves_out_the_cache(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    measured: list[int | None] = []

    def measure(snapshot: Snapshot) -> None:
        if snapshot.step == "Writing output.csv":
            measured.append(snapshot.output_bytes)

    done = run(
        full_plan(),
        DATASETS,
        folder,
        folder / "crosswalk" / "panel",
        NOW,
        progress=Progress(measure),
    )
    run_folder = folder / str(done["folder"])
    # As writing began, the run folder held its script and the cache it took over.
    assert measured == [(run_folder / "script.py").stat().st_size]


def test_an_estimate_measures_no_output(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    progress = Progress()
    estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", progress=progress)
    assert progress.snapshot().output_bytes is None


def test_time_left_follows_the_pace_of_the_steps_worked_out() -> None:
    now = [0.0]
    progress = Progress(clock=lambda: now[0])
    progress.expect([100, 100, 200])
    assert progress.snapshot().seconds_left is None
    progress.begin("first", 100)
    now[0] = 2.0
    progress.end(10)
    # 300 bytes are left at 2 seconds a hundred.
    assert progress.snapshot().seconds_left == pytest.approx(6.0)
    progress.begin("second", 100)
    now[0] = 3.0
    assert progress.snapshot().seconds_left == pytest.approx(5.0)
    progress.end(10, cached=True)
    assert progress.snapshot().seconds_left == pytest.approx(4.0)


def stop_at(step: str) -> Progress:
    """A Progress asked to stop, in the terminal's words, as soon as `step` begins."""

    def stop(snapshot: Snapshot) -> None:
        if snapshot.step == step:
            progress.stop("Stopped in the terminal.")

    progress = Progress(on_step=stop)
    return progress


def test_ctrl_c_raised_inside_a_run_ends_it_as_a_stopped_run(tmp_path: Path) -> None:
    """Polars raises Ctrl+C where it collects; the record says stopped, as the canvas does."""
    folder = make_folder(tmp_path)
    out = folder / "crosswalk" / "panel"

    def interrupt(snapshot: Snapshot) -> None:
        if snapshot.step == "Step 1 on cases.csv (Bring over)":
            raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        run(full_plan(), DATASETS, folder, out, NOW, progress=Progress(on_step=interrupt))
    left = out / "runs" / "2026-11-27-140205"
    record = json.loads((left / "run.json").read_text(encoding="utf-8"))
    assert (record["state"], record["error"]) == ("stopped", "Stopped in the terminal.")
    assert (left / "log.txt").read_text(encoding="utf-8").endswith("Stopped in the terminal.\n")
    assert incomplete_run(out) == left.name


def test_a_stopped_run_keeps_its_cache_and_resumes_from_it(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    out = folder / "crosswalk" / "panel"
    assert incomplete_run(folder / "crosswalk" / "panel") is None
    progress = stop_at("Step 1 on cases.csv (Bring over)")
    with pytest.raises(Stopped) as stopped:
        run(full_plan(), DATASETS, folder, out, NOW, progress=progress)
    assert stopped.value.reason == "Stopped in the terminal."
    # The Bring over began and finished; the step after it did not begin.
    assert progress.snapshot().steps_done == 3
    left = out / "runs" / "2026-11-27-140205"
    assert sorted(path.name for path in left.iterdir()) == [
        "cache",
        "log.txt",
        "run.json",
        "script.py",
    ]
    assert len(list((left / "cache").iterdir())) == 3
    record = json.loads((left / "run.json").read_text(encoding="utf-8"))
    assert (record["state"], record["error"]) == ("stopped", "Stopped in the terminal.")
    assert (left / "log.txt").read_text(encoding="utf-8").endswith("Stopped in the terminal.\n")
    assert incomplete_run(folder / "crosswalk" / "panel") == left.name

    again = Watched()
    later = NOW + dt.timedelta(minutes=5)
    done = run(full_plan(), DATASETS, folder, out, later, progress=again.progress, resume=left.name)
    assert again.last.cached_steps == 3
    assert done["files"][0]["path"] == f"{RUN}/output.csv"
    assert (folder / str(done["files"][0]["path"])).read_text(encoding="utf-8") == EXPECTED_CSV
    # The resumed run finished in the same folder, which no longer holds a cache.
    assert sorted(path.name for path in (out / "runs").iterdir()) == [left.name]
    assert sorted(path.name for path in left.iterdir()) == [
        "firms.csv",
        "log.txt",
        "output.csv",
        "run.json",
        "script.py",
    ]
    record = json.loads((left / "run.json").read_text(encoding="utf-8"))
    assert (record["state"], "error" in record) == ("succeeded", False)
    assert incomplete_run(folder / "crosswalk" / "panel") is None


def test_a_stop_while_the_file_is_written_still_stops_the_run(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    out = folder / "crosswalk" / "panel"
    progress = stop_at("Writing firms.csv")
    with pytest.raises(Stopped):
        run(full_plan(), DATASETS, folder, out, NOW, progress=progress)
    left = out / "runs" / "2026-11-27-140205"
    record = json.loads((left / "run.json").read_text(encoding="utf-8"))
    assert (record["state"], record["error"]) == ("stopped", "Stopped in the terminal.")
    assert "result" not in record
    log = (left / "log.txt").read_text(encoding="utf-8")
    assert log.endswith("Stopped in the terminal.\n")
    assert "succeeded" not in log
    assert incomplete_run(folder / "crosswalk" / "panel") == left.name

    # Resuming writes the file again in place of the one the stopped run left.
    again = Watched()
    done = run(full_plan(), DATASETS, folder, out, NOW, progress=again.progress, resume=left.name)
    assert again.last.cached_steps == 10
    assert (folder / str(done["files"][0]["path"])).read_text(encoding="utf-8") == EXPECTED_CSV


def test_a_stop_during_the_last_step_of_an_estimate_still_stops_it(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    with pytest.raises(Stopped):
        estimate(
            full_plan(),
            DATASETS,
            folder,
            folder / "crosswalk" / "panel",
            progress=stop_at("Making firms"),
        )


def test_work_that_has_finished_can_no_longer_be_stopped(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    progress = Progress()
    estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", progress=progress)
    assert progress.stop("Stopped in the terminal.") is False
    assert progress.stopping is False


def test_a_new_run_deletes_the_cache_of_the_runs_before_it(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    out = folder / "crosswalk" / "panel"
    with pytest.raises(Stopped):
        run(full_plan(), DATASETS, folder, out, NOW, progress=stop_at("Step 2 on cases.csv (Keep)"))
    stopped = out / "runs" / "2026-11-27-140205"
    watched = Watched()
    run(full_plan(), DATASETS, folder, out, NOW, progress=watched.progress)
    # Only a resume reuses a stopped run's cache; a new run starts with none.
    assert watched.last.cached_steps == 0
    assert not (stopped / "cache").exists()
    assert incomplete_run(folder / "crosswalk" / "panel") is None
    with pytest.raises(PlanError, match="can no longer be resumed"):
        run(full_plan(), DATASETS, folder, out, NOW, resume=stopped.name)


@pytest.mark.parametrize("name", ["2026-11-27-140205", "../outside", "estimate-cache"])
def test_only_the_run_that_did_not_finish_can_be_resumed(tmp_path: Path, name: str) -> None:
    folder = make_folder(tmp_path)
    out = folder / "crosswalk" / "panel"
    run(full_plan(), DATASETS, folder, out, NOW)
    estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    with pytest.raises(PlanError, match="can no longer be resumed"):
        run(full_plan(), DATASETS, folder, out, NOW, resume=name)


def test_a_run_ended_at_once_can_be_resumed(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    out = folder / "crosswalk" / "panel"
    estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    # A command ended at once writes no run.json, and leaves the cache it took over.
    ended = out / "runs" / "2026-11-27-140205"
    ended.mkdir(parents=True)
    (out / "estimate-cache").rename(ended / "cache")
    assert incomplete_run(folder / "crosswalk" / "panel") == ended.name
    watched = Watched()
    run(full_plan(), DATASETS, folder, out, NOW, progress=watched.progress, resume=ended.name)
    assert watched.last.cached_steps == 10


def test_an_estimate_cache_unused_for_a_day_is_deleted(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    kept = folder / "crosswalk" / "panel" / "estimate-cache"
    two_days_ago = time.time() - 2 * 24 * 60 * 60
    os.utime(kept, (two_days_ago, two_days_ago))
    watched = Watched()
    estimate(
        full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", progress=watched.progress
    )
    assert watched.last.cached_steps == 0
    assert len(entries(folder)) == 10


def test_a_run_being_carried_out_is_never_offered_or_resumed_again(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    work = folder / "crosswalk" / "panel"
    with pytest.raises(Stopped):
        run(
            full_plan(), DATASETS, folder, work, NOW, progress=stop_at("Step 2 on cases.csv (Keep)")
        )
    stopped = incomplete_run(work)
    assert stopped == "2026-11-27-140205"
    seen: dict[str, object] = {}

    def meanwhile(snapshot: Snapshot) -> None:
        # Another command looks at the canvas's runs while this one resumes it.
        if snapshot.step.startswith("Step 3") and "offered" not in seen:
            seen["offered"] = incomplete_run(work)
            try:
                run(full_plan(), DATASETS, folder, work, NOW, resume=stopped)
            except PlanError as refused:
                seen["second"] = str(refused)

    run(
        full_plan(),
        DATASETS,
        folder,
        work,
        NOW,
        progress=Progress(on_step=meanwhile),
        resume=stopped,
    )
    assert seen["offered"] is None
    assert "can no longer be resumed" in str(seen["second"])
    # Once the run is done, its folder no longer says it is in use.
    assert sorted(path.name for path in (work / "runs" / stopped).iterdir()) == [
        "firms.csv",
        "log.txt",
        "output.csv",
        "run.json",
        "script.py",
    ]


def test_a_file_saved_while_it_is_read_is_refused_not_cached(tmp_path: Path, monkeypatch) -> None:
    folder = make_folder(tmp_path)
    reading = api_module.read_dataset

    def saved_meanwhile(root: Path, dataset):
        frame = reading(root, dataset)
        if dataset.name == "firms.csv":
            write_csv(folder, "firms.csv", ["gvkey", "name"], [["001004", "Changed"]])
        return frame

    monkeypatch.setattr(api_module, "read_dataset", saved_meanwhile)
    with pytest.raises(PlanError) as refused:
        estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    assert (
        str(refused.value) == "firms.csv changed while it was being read. Save it, then try again."
    )
    monkeypatch.undo()
    watched = Watched()
    estimate(
        full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", progress=watched.progress
    )
    # Only cases.csv was read and kept before; the firms read under its old SHA-256 never was.
    assert watched.last.cached_steps == 1


def test_a_reused_step_reports_what_it_left_out_as_a_fresh_one_does(tmp_path: Path) -> None:
    folder = tmp_path / "notes"
    folder.mkdir()
    write_csv(
        folder,
        "terms.csv",
        ["id", "start", "end"],
        [["a", "2019-01-01", "2020-01-01"], ["b", None, "2020-01-01"], ["c", "x", "2021-01-01"]],
    )
    write_csv(folder, "one.csv", ["id", "x"], [["1", "p"]])
    write_csv(folder, "two.csv", ["id"], [["2"]])
    sets = [dataset("terms"), dataset("one"), dataset("two")]
    notes_plan = plan(
        output("years-file", "years", ["id"]),
        output("both-file", "both", ["both:name:id"]),
        cards=[
            derived(
                "years",
                {
                    "kind": "spread",
                    "from": start("terms"),
                    "start": "start",
                    "end": "end",
                    "pattern": "YYYY-MM-DD",
                    "openEndYear": 2025,
                },
            ),
            derived("both", {"kind": "stack", "from": [start("one"), start("two")]}),
        ],
    )
    work = folder / "crosswalk" / "panel"

    def notes(log: str) -> list[str]:
        lines = log.splitlines()
        return [line for line in lines if "no rows came from" in line or "has no column" in line]

    cold = run(notes_plan, sets, folder, work, NOW, cache=False)
    cold_log = (folder / str(cold["files"][0]["path"])).parent.joinpath("log.txt")
    assert len(notes(cold_log.read_text("utf-8"))) == 2
    estimate(notes_plan, sets, folder, work)
    warm = run(notes_plan, sets, folder, work, NOW + dt.timedelta(seconds=5))
    warm_path = (folder / str(warm["files"][0]["path"])).parent / "log.txt"
    warm_log = warm_path.read_text("utf-8")
    assert "reused from the cache" in warm_log
    assert notes(warm_log) == notes(cold_log.read_text("utf-8"))


def test_a_reused_step_reports_under_the_card_name_it_has_now(tmp_path: Path) -> None:
    folder = tmp_path / "renamed"
    folder.mkdir()
    write_csv(
        folder,
        "terms.csv",
        ["id", "start", "end"],
        [["a", "2019-01-01", "2020-01-01"], ["b", None, "2020-01-01"]],
    )

    def spells(name: str) -> dict[str, Any]:
        origin = {
            "kind": "spread",
            "from": start("terms"),
            "start": "start",
            "end": "end",
            "pattern": "YYYY-MM-DD",
            "openEndYear": 2025,
        }
        return plan(
            output("years-file", "years", ["id"]), cards=[derived("years", origin, name=name)]
        )

    work = folder / "crosswalk" / "panel"
    estimate(spells("Spells"), [dataset("terms")], folder, work)
    done = run(spells("Tenure"), [dataset("terms")], folder, work, NOW)
    log = (folder / str(done["files"][0]["path"])).parent.joinpath("log.txt").read_text("utf-8")
    assert "Making Tenure: reused from the cache." in log
    assert "Tenure: no rows came from 1 rows" in log
    assert "Spells" not in log
