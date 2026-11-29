"""Examples of a name match: drawn seeded from a run's decisions, never changing an output."""

from __future__ import annotations

import csv
import datetime as dt
import hashlib
import json
from pathlib import Path

import pytest

from conftest import (
    bring,
    card,
    columns_pairing,
    dataset,
    name_match,
    output,
    plan,
    rule,
    write_csv,
)
from crosswalk_runtime import PlanError, draw_examples, run
from crosswalk_runtime.examples import shares

NOW = dt.datetime(2026, 11, 27, 14, 2, 5)
LATER = dt.datetime(2026, 11, 29, 9, 30, 0)

# Twelve made-up people, of which the firms pair eight: the odd ones out are named Nobody.
PEOPLE = [
    [f"p{number}", f"Firm {number}" if number % 3 else f"Nobody {number}"]
    for number in range(1, 13)
]
FIRMS = [[f"FIRM {number}", f"F{number}"] for number in range(1, 13) if number % 3]
DATASETS = [dataset("people"), dataset("firms")]


def matched_plan() -> dict:
    pairing = columns_pairing("firm", "name", rule("name_match", names=name_match()))
    return plan(
        output("people-file", "people", ["id", "b1:0"], file_name="people"),
        cards=[card("people", bring("b1", "firms", ["code"], pairing, number=2))],
    )


def ran(tmp_path: Path) -> tuple[Path, str]:
    """A run of the plan on the made-up files: the canvas's folder and the run's folder name."""
    folder = tmp_path / "linked"
    folder.mkdir()
    write_csv(folder, "people.csv", ["id", "firm"], PEOPLE)
    write_csv(folder, "firms.csv", ["name", "code"], FIRMS)
    work = folder / "crosswalk" / "panel"
    done = run(matched_plan(), DATASETS, folder, work, NOW)
    return work, Path(str(done["folder"])).name


def rows(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8-sig", newline="") as handle:
        return list(csv.DictReader(handle))


def hashes(folder: Path) -> dict[str, str]:
    return {
        path.relative_to(folder).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(folder.rglob("*"))
        if path.is_file()
    }


def test_the_same_seed_gives_the_same_file(tmp_path: Path) -> None:
    work, name = ran(tmp_path)
    first = draw_examples(work, name, "b1", "both", 6, 41, LATER)
    second = draw_examples(work, name, "b1", "both", 6, 41, LATER)
    assert first.path.name == "b1-both-41.csv"
    assert second.path.name == "b1-both-41-2.csv"
    assert first.path.read_bytes() == second.path.read_bytes()
    other = draw_examples(work, name, "b1", "both", 6, 42, LATER)
    assert other.path.read_bytes() != first.path.read_bytes()


def test_the_file_is_read_as_the_decisions_say(tmp_path: Path) -> None:
    work, name = ran(tmp_path)
    drawn = draw_examples(work, name, "b1", "match", 2, 7, LATER)
    assert drawn.label == "Bring over 2"
    assert drawn.path == work / "runs" / name / "examples" / "b1-match-7.csv"
    found = rows(drawn.path)
    assert list(found[0]) == [
        "Decision",
        "Source",
        "Reason",
        "Score",
        "Near name",
        "Near key",
        "Partner name",
        "Partner key",
        "Partners",
        "Row on the card",
        "Closest names",
        "AI answer",
        "Confidence",
        "Model",
        "Audit verdict",
        "Audit reason",
    ]
    for row in found:
        number = int(row["Row on the card"])
        assert row["Decision"] == "match"
        assert row["Source"] == "cleaned"
        assert row["Reason"] != ""
        assert row["Near name"] == f"Firm {number}"
        assert row["Partner name"] == f"FIRM {number}"
        assert row["Near key"] == row["Partner key"] != ""
        assert row["Partners"] == "1"
        assert row["Score"] == row["Closest names"] == ""
    assert [int(row["Row on the card"]) for row in found] == sorted(
        int(row["Row on the card"]) for row in found
    )


def test_both_splits_the_count_between_the_kinds(tmp_path: Path) -> None:
    work, name = ran(tmp_path)
    drawn = draw_examples(work, name, "b1", "both", 5, 3, LATER)
    assert (drawn.matches, drawn.no_matches) == (3, 2)
    decisions = [row["Decision"] for row in rows(drawn.path)]
    assert decisions == ["match"] * 3 + ["no match"] * 2


def test_a_kind_with_too_few_rows_leaves_the_rest_to_the_other() -> None:
    assert shares("both", 20, 30, 4) == (16, 4)
    assert shares("both", 20, 30, 40) == (10, 10)
    assert shares("both", 5, 30, 40) == (3, 2)
    assert shares("both", 20, 3, 40) == (3, 17)
    assert shares("both", 20, 3, 4) == (3, 4)
    assert shares("both", 1, 0, 5) == (0, 1)
    assert shares("match", 20, 8, 4) == (8, 0)
    assert shares("no_match", 2, 8, 4) == (0, 2)


def test_a_count_larger_than_the_rows_takes_them_all(tmp_path: Path) -> None:
    work, name = ran(tmp_path)
    drawn = draw_examples(work, name, "b1", "no_match", 500, 1, LATER)
    assert drawn.no_matches == 4
    assert [row["Row on the card"] for row in rows(drawn.path)] == ["3", "6", "9", "12"]
    every = draw_examples(work, name, "b1", "both", 500, 1, LATER)
    assert (every.matches, every.no_matches) == (8, 4)


def test_drawing_examples_never_changes_an_output(tmp_path: Path) -> None:
    work, name = ran(tmp_path)
    folder = work / "runs" / name
    before = hashes(folder)
    draw_examples(work, name, "b1", "both", 20, 9, LATER)
    after = hashes(folder)
    changed = {path for path in before if before[path] != after.get(path)}
    assert changed == {"run.json"}
    assert {path for path in after if path not in before} == {"examples/b1-both-9.csv"}


def test_each_draw_is_added_to_the_run_record(tmp_path: Path) -> None:
    work, name = ran(tmp_path)
    record_path = work / "runs" / name / "run.json"
    before = json.loads(record_path.read_text(encoding="utf-8"))
    draw_examples(work, name, "b1", "match", 2, 5, LATER)
    draw_examples(work, name, "b1", "both", 30, 6, LATER)
    record = json.loads(record_path.read_text(encoding="utf-8"))
    assert record["examples"] == [
        {
            "stepId": "b1",
            "kind": "match",
            "count": 2,
            "seed": 5,
            "file": "examples/b1-match-5.csv",
            "createdAt": LATER.isoformat(),
        },
        {
            "stepId": "b1",
            "kind": "both",
            "count": 12,
            "seed": 6,
            "file": "examples/b1-both-6.csv",
            "createdAt": LATER.isoformat(),
        },
    ]
    assert {key: value for key, value in record.items() if key != "examples"} == before


def test_a_run_whose_decisions_are_gone_has_no_examples(tmp_path: Path) -> None:
    work, name = ran(tmp_path)
    (work / "runs" / name / "decisions" / "b1.parquet").unlink()
    with pytest.raises(PlanError, match="no longer in its folder"):
        draw_examples(work, name, "b1", "both", 20, 1, LATER)
    assert not (work / "runs" / name / "examples").exists()


@pytest.mark.parametrize(
    ("run_folder", "step_id", "kind", "count", "problem"),
    [
        ("2026-01-01-000000", "b1", "both", 20, "no longer in the canvas's runs folder"),
        ("../elsewhere", "b1", "both", 20, "not the name of a run's folder"),
        (None, "b9", "both", 20, "kept no decisions for that name match"),
        (None, "b1", "all", 20, "matches, rows with no match, both, or audited rows"),
        (None, "b1", "both", 0, "between 1 and 500"),
        (None, "b1", "both", 501, "between 1 and 500"),
    ],
)
def test_what_cannot_be_drawn_is_said_plainly(
    tmp_path: Path, run_folder: str | None, step_id: str, kind: str, count: int, problem: str
) -> None:
    work, name = ran(tmp_path)
    with pytest.raises(PlanError, match=problem) as raised:
        draw_examples(work, run_folder or name, step_id, kind, count, 1, LATER)
    # The sentence goes to the server, so it quotes no cell.
    assert "Firm" not in str(raised.value) and "Nobody" not in str(raised.value)


def test_a_kind_with_no_rows_at_all_says_so(tmp_path: Path) -> None:
    folder = tmp_path / "linked"
    folder.mkdir()
    write_csv(folder, "people.csv", ["id", "firm"], [["p1", "Nobody"]])
    write_csv(folder, "firms.csv", ["name", "code"], FIRMS)
    work = folder / "crosswalk" / "panel"
    done = run(matched_plan(), DATASETS, folder, work, NOW)
    name = Path(str(done["folder"])).name
    with pytest.raises(PlanError, match="Bring over 2 matched no rows"):
        draw_examples(work, name, "b1", "match", 20, 1, LATER)
    assert draw_examples(work, name, "b1", "both", 20, 1, LATER).no_matches == 1
