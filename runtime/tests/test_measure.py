"""Measuring how two cards' rows pair, for the Bring over dialog and the name match settings."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from conftest import (
    bring,
    card,
    clean,
    columns_pairing,
    dataset,
    link,
    name_match,
    output,
    plan,
    rule,
    through,
    write_csv,
)
from crosswalk_runtime import PlanError, measure

DATASETS = [dataset("cases"), dataset("firms")]


def folder_with_files(root: Path) -> Path:
    write_csv(
        root,
        "cases.csv",
        ["case_id", "gvkey", "firm", "state"],
        [
            ["C1", "1004", "Acme, Inc.", "NY"],
            ["C2", "77", "Gamma", "CA"],
            ["C3", None, "Nobody", "TX"],
            ["C4", "1004", "acme inc", "TX"],
        ],
    )
    write_csv(
        root,
        "firms.csv",
        ["gvkey", "name", "state"],
        [["1004", "ACME", "NY"], ["1004", "Acme", "TX"], ["000077", "Gamma", "CA"]],
    )
    return root


def counted(**values: object) -> dict[str, object]:
    return {"error": None, **values}


def test_each_option_is_counted_on_the_real_files_with_counts_only(tmp_path: Path) -> None:
    root = folder_with_files(tmp_path)
    names = name_match(identifiers=[("state", "state")])
    request = {
        "near": "cases",
        "far": "firms",
        "options": [
            columns_pairing("gvkey", "gvkey"),
            columns_pairing(
                "gvkey",
                "gvkey",
                rule(
                    "normalized_id",
                    normalize={
                        "trim": True,
                        "stripPunctuation": True,
                        "case": "upper",
                        "padZerosTo": 6,
                    },
                ),
            ),
            columns_pairing("firm", "name", rule("name_match", names=names)),
            columns_pairing(
                "firm", "name", rule("name_match", names={**names, "identifierMode": "any_agrees"})
            ),
        ],
    }
    answer = measure(plan(), DATASETS, root, root / "crosswalk" / "panel", request)
    assert answer == {
        "counts": [
            counted(
                nearRows=4,
                farRows=3,
                pairs=4,
                matchedRows=2,
                multipleRows=2,
                unmatchedRows=2,
                rowsWithAll=6,
            ),
            counted(
                nearRows=4,
                farRows=3,
                pairs=5,
                matchedRows=3,
                multipleRows=2,
                unmatchedRows=1,
                rowsWithAll=6,
            ),
            counted(
                nearRows=4,
                farRows=3,
                pairs=3,
                matchedRows=3,
                multipleRows=0,
                unmatchedRows=1,
                rowsWithAll=4,
            ),
            counted(
                nearRows=4,
                farRows=3,
                pairs=6,
                matchedRows=4,
                multipleRows=2,
                unmatchedRows=0,
                rowsWithAll=6,
            ),
        ]
    }
    text = json.dumps(answer)
    for cell in ("Acme", "1004", "Gamma", "C1"):
        assert cell not in text
    # Measuring reuses and fills the estimates' cache, and writes nothing else.
    assert [path.name for path in (root / "crosswalk" / "panel").iterdir()] == ["estimate-cache"]


def test_the_cards_are_measured_as_they_stand_after_their_steps_proposed_ones_too(
    tmp_path: Path,
) -> None:
    root = folder_with_files(tmp_path)
    raw = plan(
        cards=[card("cases", {**clean("s1", "gvkey", padZerosTo=6), "status": "proposed"})],
        links=[link(1, ("firms", "gvkey"), ("cases", "gvkey"))],
    )
    request = {"near": "cases", "far": "firms", "options": [through("l1")]}
    answer = measure(raw, DATASETS, root, root / "crosswalk" / "panel", request)
    assert answer["counts"][0]["matchedRows"] == 1


def test_an_option_that_cannot_be_measured_says_why_and_the_rest_are_counted(
    tmp_path: Path,
) -> None:
    root = folder_with_files(tmp_path)
    request = {
        "near": "cases",
        "far": "firms",
        "options": [
            columns_pairing("ghost", "gvkey"),
            through("gone"),
            columns_pairing("gvkey", "gvkey"),
        ],
    }
    counts = measure(plan(), DATASETS, root, root / "crosswalk" / "panel", request)["counts"]
    assert counts[0]["error"] == (
        "This option pairs rows by a key column that is no longer on its card."
    )
    assert counts[1]["error"] == (
        "This option pairs rows through a link that no longer joins cases.csv and firms.csv."
    )
    assert (counts[0]["pairs"], counts[0]["unmatchedRows"]) == (0, 4)
    assert counts[2]["error"] is None


def test_files_are_measured_from_their_chosen_header_rows(tmp_path: Path) -> None:
    # The cases file has a title row above its names, and the firms file has no names at all.
    (tmp_path / "cases.csv").write_text(
        "Cases kept by hand\ncase_id,gvkey\nC1,1004\nC2,77\nC3,\n", encoding="utf-8"
    )
    (tmp_path / "firms.csv").write_text("1004,ACME\n000077,Gamma\n", encoding="utf-8")
    datasets = [
        dataset("cases", header={"row": 2}),
        dataset("firms", header={"none": True}),
    ]
    request = {
        "near": "cases",
        "far": "firms",
        "options": [
            columns_pairing("gvkey", "column_1"),
            columns_pairing(
                "gvkey",
                "column_1",
                rule(
                    "normalized_id",
                    normalize={
                        "trim": True,
                        "stripPunctuation": False,
                        "case": None,
                        "padZerosTo": 6,
                    },
                ),
            ),
        ],
    }
    counts = measure(plan(), datasets, tmp_path, tmp_path / "crosswalk" / "panel", request)
    # The title row is neither a case nor a name, and the firms' first row is a firm.
    assert [(count["nearRows"], count["farRows"]) for count in counts["counts"]] == [(3, 2)] * 2
    assert [count["matchedRows"] for count in counts["counts"]] == [1, 2]


def test_a_card_that_is_gone_stops_the_measure(tmp_path: Path) -> None:
    root = folder_with_files(tmp_path)
    with pytest.raises(PlanError, match="no longer on the canvas"):
        measure(
            plan(),
            DATASETS,
            root,
            root / "crosswalk" / "panel",
            {"near": "cases", "far": "gone", "options": [columns_pairing("a", "b")]},
        )


def test_a_measure_of_a_card_with_a_bring_over_works_it_out_first(tmp_path: Path) -> None:
    root = folder_with_files(tmp_path)
    raw = plan(
        output("f", "cases", ["case_id"]),
        cards=[card("cases", bring("b1", "firms", ["state"], multiple="all"))],
    )
    request = {"near": "cases", "far": "firms", "options": [columns_pairing("case_id", "name")]}
    counts = measure(raw, DATASETS, root, root / "crosswalk" / "panel", request)["counts"]
    # One row per pair: C1 and C4 each found two firms, C2 none by exact text, C3 none.
    assert counts[0]["nearRows"] == 6
