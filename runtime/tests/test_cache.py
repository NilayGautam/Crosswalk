"""Every step is cached by inputs, plan part, and runtime version, and never changes a result."""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path

import pytest

from conftest import column, formula, write_csv
from crosswalk_runtime import Progress, Snapshot, Stopped, estimate, run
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
    return sorted((folder / "crosswalk_out" / ".cache").iterdir())


def counts(result: dict) -> dict:
    return {key: value for key, value in result.items() if key not in ("seconds", "outputPath")}


def test_a_second_estimate_reuses_every_step(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    first, second = Watched(), Watched()
    assert counts(estimate(full_plan(), DATASETS, folder, progress=first.progress)) == (
        EXPECTED_RESULT
    )
    assert first.steps == STEPS
    assert (first.last.steps_done, first.last.steps_total, first.last.cached_steps) == (7, 7, 0)
    assert len(entries(folder)) == 7

    assert counts(estimate(full_plan(), DATASETS, folder, progress=second.progress)) == (
        EXPECTED_RESULT
    )
    assert (second.last.steps_done, second.last.cached_steps) == (7, 7)


def test_changing_one_output_column_redoes_only_the_columns(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder)
    changed = full_plan()
    changed["output"]["columns"][3] = formula("label", '[firm] & "/" & text([year])')
    watched = Watched()
    run(changed, DATASETS, folder, folder / "crosswalk_out", NOW, progress=watched.progress)
    # Writing is never cached, so the columns and writing are the only steps worked out.
    assert (watched.last.steps_total, watched.last.cached_steps) == (8, 6)
    written = (folder / "crosswalk_out" / "2026-11-27-140205" / "output.csv").read_text("utf-8")
    assert written.splitlines()[1] == "C5,Gamma,2022,Gamma/2022"


def test_a_changed_input_file_redoes_what_reads_it(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder)
    write_csv(folder, "firms.csv", ["gvkey", "name"], [["001004", "Acme"], ["000077", "Gamma"]])
    watched = Watched()
    cached = estimate(full_plan(), DATASETS, folder, progress=watched.progress)
    # cases.csv and excluded.csv are read from the cache; firms.csv and all after it are not.
    assert watched.last.cached_steps == 2
    assert counts(cached) == counts(estimate(full_plan(), DATASETS, folder, cache=False))
    assert cached["matches"][0]["matchedRows"] == 3


def test_a_changed_plan_part_redoes_it_and_what_follows(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder)
    changed = full_plan()
    changed["matches"][0]["normalize"]["padZerosTo"] = None
    watched = Watched()
    cached = estimate(changed, DATASETS, folder, progress=watched.progress)
    # The three reads are reused; the join, both rules, and the columns are not.
    assert watched.last.cached_steps == 3
    assert counts(cached) == counts(estimate(changed, DATASETS, folder, cache=False))
    assert cached["matches"][0]["matchedRows"] == 0


def test_another_runtime_version_reuses_nothing(tmp_path: Path, monkeypatch) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder)
    monkeypatch.setattr(cache_module, "VERSION", "99.0.0")
    watched = Watched()
    assert counts(estimate(full_plan(), DATASETS, folder, progress=watched.progress)) == (
        EXPECTED_RESULT
    )
    assert watched.last.cached_steps == 0
    assert len(entries(folder)) == 14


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
    estimate(full_plan(), DATASETS, folder)
    for entry in entries(folder):
        damage(entry)
    watched = Watched()
    assert counts(estimate(full_plan(), DATASETS, folder, progress=watched.progress)) == (
        EXPECTED_RESULT
    )
    assert watched.last.cached_steps == 0
    again = Watched()
    estimate(full_plan(), DATASETS, folder, progress=again.progress)
    assert again.last.cached_steps == 7


def test_an_entry_that_no_longer_matches_its_saved_table_is_rebuilt(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder)
    first, second = entries(folder)[:2]
    # Each table is whole and readable, but no longer the one its details were saved with.
    (first / "table.parquet").write_bytes((second / "table.parquet").read_bytes())
    watched = Watched()
    assert counts(estimate(full_plan(), DATASETS, folder, progress=watched.progress)) == (
        EXPECTED_RESULT
    )
    assert watched.last.cached_steps < 7


def test_the_cache_holds_only_finished_entries(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder)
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
    out = folder / "crosswalk_out"
    without = run(raw, DATASETS, folder, out, NOW, cache=False)
    filling = run(raw, DATASETS, folder, out, NOW)
    watched = Watched()
    cached = run(raw, DATASETS, folder, out, NOW, progress=watched.progress)
    assert watched.last.cached_steps == 7
    outputs = [(folder / done["outputPath"]).read_bytes() for done in (without, filling, cached)]
    assert outputs[0] == outputs[1] == outputs[2]
    assert counts(without) == counts(filling) == counts(cached) == EXPECTED_RESULT
    if format == "csv":
        assert outputs[0].decode("utf-8") == EXPECTED_CSV


def test_a_cached_join_brings_the_same_columns_across(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    estimate(full_plan(), DATASETS, folder)
    # A plan that only changes its columns starts from the cached join and its column names.
    changed = full_plan()
    changed["output"]["columns"] = [column("name", "firms", "name"), column("id", "cases", "gvkey")]
    changed["output"]["order"] = []
    cached = run(changed, DATASETS, folder, folder / "crosswalk_out", NOW)
    fresh = run(changed, DATASETS, folder, folder / "crosswalk_out", NOW, cache=False)
    assert (folder / cached["outputPath"]).read_bytes() == (
        folder / fresh["outputPath"]
    ).read_bytes()


def test_progress_names_each_step_and_measures_the_output(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    snapshots: list[Snapshot] = []
    progress = Progress(on_step=snapshots.append)
    done = run(full_plan(), DATASETS, folder, folder / "crosswalk_out", NOW, progress=progress)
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


def test_an_estimate_measures_no_output(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    progress = Progress()
    estimate(full_plan(), DATASETS, folder, progress=progress)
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


def test_a_stopped_run_leaves_its_folder_and_resumes_from_the_cache(tmp_path: Path) -> None:
    folder = make_folder(tmp_path)
    out = folder / "crosswalk_out"

    def stop_at_the_join(snapshot: Snapshot) -> None:
        if snapshot.step == "Match 1: joining firms.csv":
            progress.stop("Stopped in the terminal.")

    progress = Progress(on_step=stop_at_the_join)
    with pytest.raises(Stopped) as stopped:
        run(full_plan(), DATASETS, folder, out, NOW, progress=progress)
    assert stopped.value.reason == "Stopped in the terminal."
    # The join began and finished; the step after it did not begin.
    assert progress.snapshot().steps_done == 4
    left = out / "2026-11-27-140205"
    assert sorted(path.name for path in left.iterdir()) == ["log.txt", "run.json", "script.py"]
    record = json.loads((left / "run.json").read_text(encoding="utf-8"))
    assert record["error"] == "Stopped in the terminal."
    assert (left / "log.txt").read_text(encoding="utf-8").endswith("Stopped in the terminal.\n")

    again = Watched()
    done = run(full_plan(), DATASETS, folder, out, NOW, progress=again.progress)
    assert again.last.cached_steps == 4
    assert (folder / str(done["outputPath"])).read_text(encoding="utf-8") == EXPECTED_CSV
