"""Sample pairs: seeded pairs a link or Bring over makes, drawn before any run for the person."""

from __future__ import annotations

from pathlib import Path

import pytest

from conftest import bring, card, columns_pairing, dataset, link, plan, through, where, write_csv
from crosswalk_runtime import PlanError, sample_pairs
from crosswalk_runtime.examples import read_sheet

DATASETS = [dataset("cases"), dataset("firms")]


def firm_files(root: Path) -> Path:
    """Cases that name their firm by firm_id, and firms whose legacy_id points at another firm."""
    write_csv(
        root,
        "cases.csv",
        ["case_id", "firm_id", "filed"],
        [
            ["C-1", "F-1", "2020-03-02"],
            ["C-2", "F-2", "2021-05-10"],
            ["C-3", "F-3", "2020-11-23"],
            ["C-4", "F-4", "2019-07-01"],
            ["C-5", "F-1", "2020-01-15"],
        ],
    )
    write_csv(
        root,
        "firms.csv",
        ["firm_id", "legacy_id", "firm_name"],
        [
            ["F-1", "F-2", "North"],
            ["F-2", "F-1", "South"],
            ["F-3", "F-4", "East"],
            ["F-4", "F-3", "West"],
        ],
    )
    return root


def work_of(root: Path) -> Path:
    return root / "crosswalk" / "panel"


def test_a_link_to_the_legacy_id_shows_each_case_beside_the_firm_it_would_get(
    tmp_path: Path,
) -> None:
    # The approved plan's done-when: case C-1 beside South, where its firm is North.
    root = firm_files(tmp_path)
    raw = plan(links=[link(1, ("cases", "firm_id"), ("firms", "legacy_id"), status="proposed")])
    request = {"near": "cases", "far": "firms", "pairing": through("l1"), "count": 20}
    drawn = sample_pairs(raw, DATASETS, root, work_of(root), request, 7)
    assert (drawn.pairs, drawn.total, drawn.seed) == (5, 5, 7)
    assert drawn.label == "cases.csv and firms.csv"
    assert drawn.path == work_of(root).resolve() / "sample-pairs" / "cases-firms-7.csv"
    rows = read_sheet(drawn.path)
    assert list(rows[0]) == [
        "Pair",
        "Row in cases.csv",
        "Row in firms.csv",
        "Partners",
        "cases.csv: case_id",
        "cases.csv: firm_id",
        "cases.csv: filed",
        "firms.csv: firm_id",
        "firms.csv: legacy_id",
        "firms.csv: firm_name",
    ]
    by_case = {row["cases.csv: case_id"]: row["firms.csv: firm_name"] for row in rows}
    assert by_case == {"C-1": "South", "C-2": "North", "C-3": "West", "C-4": "East", "C-5": "South"}
    first = rows[0]
    assert (first["Pair"], first["Row in cases.csv"], first["Row in firms.csv"]) == ("1", "1", "2")
    assert first["Partners"] == "1"
    # Drawing pairs writes the file and the estimates' cache, nothing else.
    assert sorted(path.name for path in work_of(root).iterdir()) == [
        "estimate-cache",
        "sample-pairs",
    ]


def test_the_same_seed_draws_the_same_pairs_in_the_cards_order(tmp_path: Path) -> None:
    root = firm_files(tmp_path)
    request = {
        "near": "cases",
        "far": "firms",
        "pairing": columns_pairing("firm_id", "firm_id"),
        "count": 3,
    }

    def cases_drawn(seed: int) -> list[str]:
        drawn = sample_pairs(plan(), DATASETS, root, work_of(root), request, seed)
        assert (drawn.pairs, drawn.total) == (3, 5)
        return [row["cases.csv: case_id"] for row in read_sheet(drawn.path)]

    # Of the five pairs, seed 11 draws the 2nd, 4th and 5th, and seed 12 the 3rd, 4th
    # and 5th, as Python's random.sample picks 3 of 5 with each seed.
    assert cases_drawn(11) == ["C-2", "C-4", "C-5"]
    assert cases_drawn(11) == ["C-2", "C-4", "C-5"]
    assert cases_drawn(12) == ["C-3", "C-4", "C-5"]
    # A second draw with the same seed is written beside the first, not over it.
    assert sorted(path.name for path in (work_of(root) / "sample-pairs").iterdir()) == [
        "cases-firms-11-2.csv",
        "cases-firms-11.csv",
        "cases-firms-12.csv",
    ]


def test_a_bring_over_step_is_paired_on_its_card_as_it_stood_just_before_it(
    tmp_path: Path,
) -> None:
    root = firm_files(tmp_path)
    raw = plan(
        cards=[
            card(
                "cases",
                where("k1", '[case_id] <> "C-1"'),
                bring("b1", "firms", ["firm_name"], columns_pairing("firm_id", "firm_id")),
                where("k2", '[case_id] <> "C-2"'),
            )
        ]
    )
    request = {
        "near": "cases",
        "far": "firms",
        "pairing": columns_pairing("firm_id", "firm_id"),
        "afterStep": "k1",
        "count": 20,
    }
    drawn = sample_pairs(raw, DATASETS, root, work_of(root), request, 1)
    # C-1 went before the Bring over, and C-2 only after it.
    assert [row["cases.csv: case_id"] for row in read_sheet(drawn.path)] == [
        "C-2",
        "C-3",
        "C-4",
        "C-5",
    ]
    gone = {**request, "afterStep": "no-such-step"}
    with pytest.raises(PlanError, match=r"^That step is no longer on cases\.csv\.$"):
        sample_pairs(raw, DATASETS, root, work_of(root), gone, 1)


def test_a_pairing_with_no_pairs_says_so_and_writes_no_file(tmp_path: Path) -> None:
    root = firm_files(tmp_path)
    request = {
        "near": "cases",
        "far": "firms",
        "pairing": columns_pairing("case_id", "firm_id"),
        "count": 20,
    }
    with pytest.raises(PlanError) as raised:
        sample_pairs(plan(), DATASETS, root, work_of(root), request, 1)
    assert str(raised.value) == (
        "No row of cases.csv pairs with a row of firms.csv this way, so there are no pairs to see."
    )
    assert not (work_of(root) / "sample-pairs").exists()


def test_a_later_step_that_cannot_be_worked_out_does_not_stop_pairs_made_before_it(
    tmp_path: Path,
) -> None:
    # Review of the approved plan's sample pairs: a card a Bring over made from cases.csv
    # before its first step pairs on that point alone, whatever comes after it.
    root = firm_files(tmp_path)
    raw = plan(cards=[card("cases", where("k1", "[no_such_column] = 1"))])
    request = {
        "near": "cases",
        "far": "firms",
        "pairing": columns_pairing("firm_id", "firm_id"),
        "afterStep": None,
        "count": 20,
    }
    drawn = sample_pairs(raw, DATASETS, root, work_of(root), request, 1)
    assert (drawn.pairs, drawn.total) == (5, 5)


def test_a_formula_that_does_not_parse_stops_only_pairs_drawn_after_its_step(
    tmp_path: Path,
) -> None:
    # Review of the approved plan's sample pairs: a Bring over step pairs on what comes before it.
    root = firm_files(tmp_path)
    raw = plan(
        cards=[
            card(
                "cases",
                bring("b1", "firms", ["firm_name"], columns_pairing("firm_id", "firm_id")),
                where("k1", '[case_id] <> "C-1" and'),
            )
        ]
    )
    request = {
        "near": "cases",
        "far": "firms",
        "pairing": columns_pairing("firm_id", "firm_id"),
        "afterStep": None,
        "count": 20,
    }
    drawn = sample_pairs(raw, DATASETS, root, work_of(root), request, 1)
    assert (drawn.pairs, drawn.total) == (5, 5)
    with pytest.raises(PlanError, match=r"^Step 2 on cases\.csv"):
        sample_pairs(raw, DATASETS, root, work_of(root), {**request, "afterStep": "k1"}, 1)


def test_a_formula_that_does_not_parse_names_the_step_the_draw_reaches(tmp_path: Path) -> None:
    # Review of sample pairs: the same broken text on two steps names the one the draw needs.
    root = firm_files(tmp_path)
    broken = '[case_id] <> "C-1" and'
    raw = plan(
        cards=[
            card("firms", where("f1", broken)),
            card(
                "cases",
                where("k1", '[case_id] <> "C-5"'),
                where("k2", broken),
                bring("b1", "firms", ["firm_name"], columns_pairing("firm_id", "firm_id")),
            ),
        ]
    )
    request = {
        "near": "cases",
        "far": "firms",
        "pairing": columns_pairing("firm_id", "firm_id"),
        "afterStep": "k2",
        "count": 20,
    }
    with pytest.raises(PlanError, match=r"^Step 2 on cases\.csv"):
        sample_pairs(raw, DATASETS, root, work_of(root), request, 1)


def test_twenty_pairs_are_drawn_when_there_are_more(tmp_path: Path) -> None:
    # The approved plan's default is 20 pairs, even when the pairing makes more.
    write_csv(tmp_path, "cases.csv", ["case_id", "region"], [[f"C-{n}", "R"] for n in range(30)])
    write_csv(tmp_path, "firms.csv", ["firm_id", "region"], [["F-1", "R"], ["F-2", "R"]])
    request = {
        "near": "cases",
        "far": "firms",
        "pairing": columns_pairing("region", "region"),
        "count": 20,
    }
    drawn = sample_pairs(plan(), DATASETS, tmp_path, work_of(tmp_path), request, 3)
    assert (drawn.pairs, drawn.total) == (20, 60)
    rows = read_sheet(drawn.path)
    assert len(rows) == 20
    places = [(int(row["Row in cases.csv"]), int(row["Row in firms.csv"])) for row in rows]
    assert places == sorted(places)
    assert len(set(places)) == 20
    assert {row["Partners"] for row in rows} == {"2"}


def test_a_sample_pairs_folder_that_leads_out_of_the_canvas_is_not_written_through(
    tmp_path: Path,
) -> None:
    root = firm_files(tmp_path)
    outside = tmp_path / "elsewhere"
    outside.mkdir()
    work_of(root).mkdir(parents=True)
    (work_of(root) / "sample-pairs").symlink_to(outside, target_is_directory=True)
    request = {"near": "cases", "far": "firms", "pairing": through("l1"), "count": 20}
    raw = plan(links=[link(1, ("cases", "firm_id"), ("firms", "legacy_id"))])
    with pytest.raises(PlanError, match="leads out of the canvas"):
        sample_pairs(raw, DATASETS, root, work_of(root), request, 7)
    assert list(outside.iterdir()) == []


def test_a_sample_with_a_formula_like_cell_keeps_it_as_written_in_a_text_file(
    tmp_path: Path,
) -> None:
    # The captain's choice: keep exact values, and open a sample that holds a cell a
    # spreadsheet could run as a formula as text.
    write_csv(
        tmp_path,
        "cases.csv",
        ["case_id", "firm_id", "amount"],
        [["C-1", "F-1", "-12.5"], ["C-2", "F-2", "3"]],
    )
    write_csv(
        tmp_path,
        "firms.csv",
        ["firm_id", "firm_name"],
        [["F-1", "North"], ["F-2", '=HYPERLINK("http://example.com","South")']],
    )
    request = {
        "near": "cases",
        "far": "firms",
        "pairing": columns_pairing("firm_id", "firm_id"),
        "count": 20,
    }
    drawn = sample_pairs(plan(), DATASETS, tmp_path, work_of(tmp_path), request, 5)
    assert drawn.as_text
    assert drawn.path.name == "cases-firms-5.txt"
    rows = read_sheet(drawn.path)
    assert [row["firms.csv: firm_name"] for row in rows] == [
        "North",
        '=HYPERLINK("http://example.com","South")',
    ]


def test_a_sample_whose_cells_only_begin_with_a_minus_sign_as_numbers_stays_a_csv(
    tmp_path: Path,
) -> None:
    write_csv(tmp_path, "cases.csv", ["case_id", "amount"], [["C-1", "-12.5"], ["C-2", "+3"]])
    write_csv(tmp_path, "firms.csv", ["case_id", "firm_name"], [["C-1", "North"], ["C-2", "South"]])
    request = {
        "near": "cases",
        "far": "firms",
        "pairing": columns_pairing("case_id", "case_id"),
        "count": 20,
    }
    drawn = sample_pairs(plan(), DATASETS, tmp_path, work_of(tmp_path), request, 5)
    assert not drawn.as_text
    assert drawn.path.name == "cases-firms-5.csv"
