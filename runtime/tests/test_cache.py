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

import pytest

from conftest import column, formula, write_csv
from crosswalk_runtime import PlanError, Progress, Snapshot, Stopped, estimate, incomplete_run, run
from crosswalk_runtime import cache as cache_module
from test_run import DATASETS, EXPECTED_CSV, EXPECTED_RESULT, full_plan, make_folder

NOW = dt.datetime(2026, 11, 27, 14, 2, 5)
# The steps of full_plan, in order: three reads, one join, two row rules, and the columns.
STEPS = [
    "Reading cases.csv",
    "Reading firms.csv",
    "Reading excluded.csv",
    "Match 1: joining firms.csv",
    "Row rule 1",
    "Row rule 2",
    "Making the output columns",
]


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
    return {key: value for key, value in result.items() if key not in ("seconds", "outputPath")}


def test_a_second_estimate_reuses_every_step(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    first, second = Watched(), Watched()
    assert counts(
        estimate(
            full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", progress=first.progress
        )
    ) == (EXPECTED_RESULT)
    assert first.steps == STEPS
    assert (first.last.steps_done, first.last.steps_total, first.last.cached_steps) == (7, 7, 0)
    assert len(entries(folder)) == 7

    assert counts(
        estimate(
            full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", progress=second.progress
        )
    ) == (EXPECTED_RESULT)
    assert (second.last.steps_done, second.last.cached_steps) == (7, 7)


def test_changing_one_output_column_redoes_only_the_columns(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    changed = full_plan()
    changed["output"]["columns"][3] = formula("label", '[firm] & "/" & text([year])')
    watched = Watched()
    run(changed, DATASETS, folder, folder / "crosswalk" / "panel", NOW, progress=watched.progress)
    # Writing is never cached, so the columns and writing are the only steps worked out.
    assert (watched.last.steps_total, watched.last.cached_steps) == (8, 6)
    run_folder = folder / "crosswalk" / "panel" / "runs" / "2026-11-27-140205"
    written = (run_folder / "output.csv").read_text("utf-8")
    assert written.splitlines()[1] == "C5,Gamma,2022,Gamma/2022"
    # The run took the estimates' cache over and deleted it once the file was written.
    assert sorted(path.name for path in (folder / "crosswalk" / "panel").iterdir()) == ["runs"]
    assert sorted(path.name for path in run_folder.iterdir()) == [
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
    assert cached["matches"][0]["matchedRows"] == 3


def test_a_changed_plan_part_redoes_it_and_what_follows(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    changed = full_plan()
    changed["matches"][0]["normalize"]["padZerosTo"] = None
    watched = Watched()
    cached = estimate(
        changed, DATASETS, folder, folder / "crosswalk" / "panel", progress=watched.progress
    )
    # The three reads are reused; the join, both rules, and the columns are not.
    assert watched.last.cached_steps == 3
    assert counts(cached) == counts(
        estimate(changed, DATASETS, folder, folder / "crosswalk" / "panel", cache=False)
    )
    assert cached["matches"][0]["matchedRows"] == 0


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
    assert len(entries(folder)) == 14


@pytest.mark.parametrize(
    "change",
    [
        lambda monkeypatch: monkeypatch.setattr(cache_module, "VERSION", "99.0.0"),
        lambda monkeypatch: monkeypatch.setattr(
            cache_module,
            "version",
            lambda name: "0.0.1" if name == "polars" else importlib.metadata.version(name),
        ),
    ],
    ids=["the runtime's version", "a reader library's version"],
)
def test_the_fingerprint_changes_with_the_runtime_and_its_readers(monkeypatch, change) -> None:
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
    assert again.last.cached_steps == 7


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
    assert watched.last.cached_steps < 7


def test_the_cache_holds_only_finished_entries(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    for entry in entries(folder):
        assert sorted(path.name for path in entry.iterdir()) == ["entry.json", "table.parquet"]
        saved = json.loads((entry / "entry.json").read_text(encoding="utf-8"))
        assert saved["key"] == entry.name


@pytest.mark.parametrize("format", ["csv", "dta"])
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
    assert watched.last.cached_steps == 7
    # That run deleted its cache, so the next one works every step out again.
    again = Watched()
    filling = run(raw, DATASETS, folder, out, NOW, progress=again.progress)
    assert again.last.cached_steps == 0
    outputs = [(folder / done["outputPath"]).read_bytes() for done in (without, filling, cached)]
    assert outputs[0] == outputs[1] == outputs[2]
    assert counts(without) == counts(filling) == counts(cached) == EXPECTED_RESULT
    if format == "csv":
        assert outputs[0].decode("utf-8") == EXPECTED_CSV


def test_a_cached_join_brings_the_same_columns_across(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    # A plan that only changes its columns starts from the cached join and its column names.
    changed = full_plan()
    changed["output"]["columns"] = [column("name", "firms", "name"), column("id", "cases", "gvkey")]
    changed["output"]["order"] = []
    cached = run(changed, DATASETS, folder, folder / "crosswalk" / "panel", NOW)
    fresh = run(changed, DATASETS, folder, folder / "crosswalk" / "panel", NOW, cache=False)
    assert (folder / cached["outputPath"]).read_bytes() == (
        folder / fresh["outputPath"]
    ).read_bytes()


def test_progress_names_each_step_and_measures_the_output(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    snapshots: list[Snapshot] = []
    progress = Progress(on_step=snapshots.append)
    done = run(
        full_plan(), DATASETS, folder, folder / "crosswalk" / "panel", NOW, progress=progress
    )
    assert [snapshot.step for snapshot in snapshots] == [*STEPS, "Writing output.csv"]
    assert [snapshot.steps_done for snapshot in snapshots] == list(range(8))
    assert {snapshot.steps_total for snapshot in snapshots} == {8}
    assert snapshots[4].rows == 5
    final = progress.snapshot()
    assert (final.steps_done, final.rows) == (8, 3)
    assert final.seconds_left == 0
    written = folder / str(done["outputPath"])
    run_folder = written.parent
    assert final.output_bytes == sum(path.stat().st_size for path in run_folder.iterdir())
    assert final.to_json()["stepsDone"] == 8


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
    run_folder = (folder / str(done["outputPath"])).parent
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


def test_a_stopped_run_keeps_its_cache_and_resumes_from_it(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    out = folder / "crosswalk" / "panel"
    assert incomplete_run(folder / "crosswalk" / "panel") is None
    progress = stop_at("Match 1: joining firms.csv")
    with pytest.raises(Stopped) as stopped:
        run(full_plan(), DATASETS, folder, out, NOW, progress=progress)
    assert stopped.value.reason == "Stopped in the terminal."
    # The join began and finished; the step after it did not begin.
    assert progress.snapshot().steps_done == 4
    left = out / "runs" / "2026-11-27-140205"
    assert sorted(path.name for path in left.iterdir()) == [
        "cache",
        "log.txt",
        "run.json",
        "script.py",
    ]
    assert len(list((left / "cache").iterdir())) == 4
    record = json.loads((left / "run.json").read_text(encoding="utf-8"))
    assert (record["state"], record["error"]) == ("stopped", "Stopped in the terminal.")
    assert (left / "log.txt").read_text(encoding="utf-8").endswith("Stopped in the terminal.\n")
    assert incomplete_run(folder / "crosswalk" / "panel") == left.name

    again = Watched()
    later = NOW + dt.timedelta(minutes=5)
    done = run(full_plan(), DATASETS, folder, out, later, progress=again.progress, resume=left.name)
    assert again.last.cached_steps == 4
    assert done["outputPath"] == "crosswalk/panel/runs/2026-11-27-140205/output.csv"
    assert (folder / str(done["outputPath"])).read_text(encoding="utf-8") == EXPECTED_CSV
    # The resumed run finished in the same folder, which no longer holds a cache.
    assert sorted(path.name for path in (out / "runs").iterdir()) == [left.name]
    assert sorted(path.name for path in left.iterdir()) == [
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
    progress = stop_at("Writing output.csv")
    with pytest.raises(Stopped):
        run(full_plan(), DATASETS, folder, out, NOW, progress=progress)
    left = out / "runs" / "2026-11-27-140205"
    record = json.loads((left / "run.json").read_text(encoding="utf-8"))
    assert (record["state"], record["error"]) == ("stopped", "Stopped in the terminal.")
    assert "result" not in record
    assert "Wrote output.csv" not in (left / "log.txt").read_text(encoding="utf-8")
    assert incomplete_run(folder / "crosswalk" / "panel") == left.name

    # Resuming writes the file again in place of the one the stopped run left.
    again = Watched()
    done = run(full_plan(), DATASETS, folder, out, NOW, progress=again.progress, resume=left.name)
    assert again.last.cached_steps == 7
    assert (folder / str(done["outputPath"])).read_text(encoding="utf-8") == EXPECTED_CSV


def test_a_stop_during_the_last_step_of_an_estimate_still_stops_it(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    with pytest.raises(Stopped):
        estimate(
            full_plan(),
            DATASETS,
            folder,
            folder / "crosswalk" / "panel",
            progress=stop_at("Making the output columns"),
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
        run(full_plan(), DATASETS, folder, out, NOW, progress=stop_at("Row rule 1"))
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
    assert watched.last.cached_steps == 7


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
    assert len(entries(folder)) == 7


def test_a_run_being_carried_out_is_never_offered_or_resumed_again(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    work = folder / "crosswalk" / "panel"
    with pytest.raises(Stopped):
        run(full_plan(), DATASETS, folder, work, NOW, progress=stop_at("Row rule 1"))
    stopped = incomplete_run(work)
    assert stopped == "2026-11-27-140205"
    seen: dict[str, object] = {}

    def meanwhile(snapshot: Snapshot) -> None:
        # Another command looks at the canvas's runs while this one resumes it.
        if snapshot.step.startswith("Match 1") and "offered" not in seen:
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
        "log.txt",
        "output.csv",
        "run.json",
        "script.py",
    ]
