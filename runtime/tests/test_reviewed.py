"""Reviewed pairs: a card of names the person already checked, applied before any rule."""

from __future__ import annotations

import datetime as dt
from pathlib import Path
from typing import Any

import pytest

from conftest import (
    bring,
    card,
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
from crosswalk_runtime import PlanError, estimate, measure, run, synthetic_check
from crosswalk_runtime.templates.match import name_decisions, read_verdict

NOW = dt.datetime(2026, 11, 29, 9, 0, 0)

NEAR = {"name": ["Acme, Inc.", "Beta", "Orbital Holdings", "Delta", None]}
FAR = {"name": ["ACME", "Beta", "Orbit Group", "Delta", "Acme, Inc."]}


def cells(columns: dict[str, list[str | None]]):
    return lambda column: columns[column]


def decide(
    reviewed: list[tuple[str | None, str | None, bool]], **options: Any
) -> list[tuple[str, str, str, tuple[int, ...]]]:
    settings = name_match(**options)
    found = name_decisions(settings, cells(NEAR), cells(FAR), "name", "name", 5, reviewed=reviewed)
    return [(item.decision, item.source, item.reason, item.partnerRows) for item in found]


def test_without_reviewed_pairs_the_rules_decide_as_before() -> None:
    assert [source for _, source, _, _ in decide([])] == [
        "cleaned",
        "exact",
        "none",
        "exact",
        "none",
    ]


def test_a_never_pair_overrides_an_exact_and_a_cleaned_match() -> None:
    found = decide([("Beta", "Beta", False), ("Acme, Inc.", "ACME", False)])
    # "ACME" and "Acme, Inc." clean to the same name, so never takes both partners away.
    assert found[0] == ("no_match", "reviewed", "a reviewed pair says these are different", ())
    assert found[1] == ("no_match", "reviewed", "a reviewed pair says these are different", ())
    assert found[3][:2] == ("match", "exact")


def test_a_never_pair_takes_away_only_its_own_partner() -> None:
    settings = name_match(suffixes=False)
    found = name_decisions(
        settings,
        cells({"name": ["Acme Inc", "Acme"]}),
        cells({"name": ["acme inc", "ACME INC", "Acme"]}),
        "name",
        "name",
        2,
        reviewed=[("acme inc", "Acme Inc", False)],
    )
    assert found[0].decision == "no_match" and found[0].source == "reviewed"
    assert found[1].partnerRows == (2,) and found[1].source == "exact"


def test_a_same_pair_matches_names_no_rule_would() -> None:
    found = decide([("Orbital Holdings", "Orbit Group", True)])
    assert found[2] == ("match", "reviewed", "a reviewed pair", (2,))


def test_a_same_pair_takes_every_far_row_with_that_name_and_comes_before_the_rules() -> None:
    found = decide([("Delta", "acme inc", True)])
    # The reviewed pair decides the row, so the rule's own Delta partner is not asked for.
    assert found[3] == ("match", "reviewed", "a reviewed pair", (0, 4))


def test_reviewed_names_are_cleaned_as_the_match_cleans() -> None:
    reviewed = [("ACME INC", "orbit group", True)]
    assert decide(reviewed)[0] == ("match", "reviewed", "a reviewed pair", (2,))
    # Expecting exact names, the reviewed names are only trimmed, so "ACME INC" meets nothing.
    assert decide(reviewed, exact=True)[0][1] == "exact"
    assert decide([("  Acme, Inc. ", "Orbit Group", True)], exact=True)[0][1] == "reviewed"


def test_a_never_pair_wins_over_a_same_pair_for_the_same_names() -> None:
    found = decide([("Beta", "Beta", True), ("beta", "BETA", False)])
    assert found[1][:2] == ("no_match", "reviewed")


def test_reviewed_pairs_apply_when_identifiers_alone_pair() -> None:
    settings = name_match(identifiers=[("ticker", "ticker")], mode="identifiers_only")
    near = {"name": ["Acme", "Beta"], "ticker": ["ACM", "BET"]}
    far = {"name": ["Acme Two", "Zeta"], "ticker": ["ACM", None]}
    found = name_decisions(
        settings,
        cells(near),
        cells(far),
        "name",
        "name",
        2,
        reviewed=[("Acme", "Acme Two", False), ("Beta", "Zeta", True)],
    )
    assert [(item.source, item.partnerRows) for item in found] == [
        ("reviewed", ()),
        ("reviewed", (1,)),
    ]


def test_a_verdict_is_read_ignoring_case_and_a_blank_means_same() -> None:
    for cell in (None, "", "  ", "same", "YES", "True", "1"):
        assert read_verdict(cell) is True
    for cell in ("never", "No", "FALSE", " 0 "):
        assert read_verdict(cell) is False
    for cell in ("maybe", "2", "same?"):
        assert read_verdict(cell) is None


# Carried out on files, as the person runs it.

DATASETS = [dataset("people"), dataset("firms"), dataset("checked")]
PEOPLE = [["p1", "Acme, Inc."], ["p2", "Beta"], ["p3", "Orbital Holdings"]]
FIRMS = [["ACME", "F1"], ["Beta", "F2"], ["Orbit Group", "F3"]]


def folder_of(tmp_path: Path, checked: list[list[str | None]]) -> Path:
    folder = tmp_path / "linked"
    folder.mkdir(exist_ok=True)
    write_csv(folder, "people.csv", ["id", "firm"], PEOPLE)
    write_csv(folder, "firms.csv", ["name", "code"], FIRMS)
    write_csv(folder, "checked.csv", ["ours", "theirs", "verdict"], checked)
    return folder


def reviewed_plan(verdict: str | None = "verdict", *, keep: str = "run_folder") -> dict:
    settings = {
        **name_match(),
        "keepDecisions": keep,
        "reviewed": {
            "cardId": "checked",
            "nearColumn": "ours",
            "farColumn": "theirs",
            "verdictColumn": verdict,
        },
    }
    pairing = columns_pairing("firm", "name", rule("name_match", names=settings))
    return plan(
        output("people-file", "people", ["id", "b1:0"], file_name="people"),
        cards=[card("people", bring("b1", "firms", ["code"], pairing)), card("checked")],
    )


def written(folder: Path, done: dict[str, object]) -> list[str]:
    return (folder / str(done["folder"]) / "people.csv").read_text(encoding="utf-8").splitlines()


def test_a_run_applies_the_reviewed_card_and_counts_its_decisions(tmp_path: Path) -> None:
    checked = [["acme inc", "ACME", "never"], ["Orbital Holdings", "Orbit Group", None]]
    folder = folder_of(tmp_path, checked)
    done = run(reviewed_plan(), DATASETS, folder, folder / "crosswalk" / "panel", NOW)
    assert written(folder, done) == ["id,code", "p1,", "p2,F2", "p3,F3"]
    assert done["decisions"] == [
        {
            "stepId": "b1",
            "cardId": "people",
            "bySource": {
                "exact": 1,
                "cleaned": 0,
                "identifier": 0,
                "reviewed": 2,
                "fuzzy": 0,
                "ai": 0,
                "none": 0,
            },
        }
    ]


def test_without_a_verdict_column_every_pair_is_the_same(tmp_path: Path) -> None:
    folder = folder_of(tmp_path, [["Orbital Holdings", "Orbit Group", "never"]])
    done = run(reviewed_plan(None), DATASETS, folder, folder / "crosswalk" / "panel", NOW)
    assert written(folder, done)[3] == "p3,F3"


def test_an_unknown_verdict_names_its_row_and_column_and_never_its_value(tmp_path: Path) -> None:
    folder = folder_of(tmp_path, [["Beta", "Beta", "same"], ["Acme", "ACME", "Secret-Maybe"]])
    with pytest.raises(PlanError) as refused:
        estimate(reviewed_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    message = str(refused.value)
    assert message == (
        "Step 1 on people.csv (Bring over) reads a verdict in row 2 of verdict on checked.csv "
        'that is neither "same" nor "never"; write same, yes, true, or 1, or never, no, false, '
        "or 0."
    )
    assert "Secret" not in message and "Acme" not in message


def test_a_change_to_the_reviewed_card_is_worked_out_again(tmp_path: Path) -> None:
    folder = folder_of(tmp_path, [["Beta", "Beta", "same"]])
    work = folder / "crosswalk" / "panel"
    before = estimate(reviewed_plan(keep="output"), DATASETS, folder, work)
    assert before["decisions"][0]["bySource"]["reviewed"] == 1  # type: ignore[index]
    # The run takes over the estimate's cache, so a stale entry would show here.
    folder_of(tmp_path, [["Beta", "Beta", "never"]])
    done = run(reviewed_plan(keep="output"), DATASETS, folder, work, NOW)
    assert written(folder, done)[2] == "p2,"
    assert done["decisions"][0]["bySource"]["reviewed"] == 1  # type: ignore[index]
    decided = (folder / str(done["folder"]) / "decisions" / "b1.parquet").exists()
    assert decided


def test_a_link_turned_about_reads_the_reviewed_columns_the_other_way(tmp_path: Path) -> None:
    folder = folder_of(tmp_path, [["Orbit Group", "Orbital Holdings", "yes"]])
    settings = {
        **name_match(),
        "reviewed": {
            "cardId": "checked",
            "nearColumn": "ours",
            "farColumn": "theirs",
            "verdictColumn": "verdict",
        },
    }
    drawn = link(1, ("firms", "name"), ("people", "firm"), rule("name_match", names=settings))
    raw = plan(
        output("people-file", "people", ["id", "b1:0"], file_name="people"),
        cards=[card("people", bring("b1", "firms", ["code"], through("l1"))), card("checked")],
        links=[drawn],
    )
    done = run(raw, DATASETS, folder, folder / "crosswalk" / "panel", NOW)
    assert written(folder, done)[3] == "p3,F3"


def test_a_reviewed_card_that_is_gone_is_a_plain_problem(tmp_path: Path) -> None:
    folder = folder_of(tmp_path, [])
    raw = reviewed_plan()
    raw["cards"][0]["steps"][0]["pairing"]["rule"]["nameMatch"]["reviewed"]["cardId"] = "gone"
    with pytest.raises(PlanError) as refused:
        estimate(raw, DATASETS, folder, folder / "crosswalk" / "panel")
    assert str(refused.value) == (
        "Step 1 on people.csv (Bring over) takes reviewed pairs from a card that is no longer "
        "on the canvas."
    )
    raw = reviewed_plan()
    raw["cards"][0]["steps"][0]["pairing"]["rule"]["nameMatch"]["reviewed"]["farColumn"] = "x"
    with pytest.raises(PlanError) as refused:
        estimate(raw, DATASETS, folder, folder / "crosswalk" / "panel")
    assert str(refused.value) == (
        "Step 1 on people.csv (Bring over) takes reviewed pairs from a column that checked.csv "
        "no longer has."
    )


def test_measuring_a_name_match_applies_its_reviewed_pairs(tmp_path: Path) -> None:
    folder = folder_of(
        tmp_path, [["Beta", "Beta", "never"], ["Orbital Holdings", "Orbit Group", ""]]
    )
    option = reviewed_plan()["cards"][0]["steps"][0]["pairing"]
    request = {"near": "people", "far": "firms", "options": [option]}
    answer = measure(plan(), DATASETS, folder, folder / "crosswalk" / "panel", request)
    assert answer["counts"][0]["matchedRows"] == 2  # type: ignore[index]


def test_the_check_on_made_up_data_takes_a_verdict_column_of_any_text() -> None:
    def profiled(dataset_id: str, columns: list[str]) -> dict[str, Any]:
        return {
            "id": dataset_id,
            "name": f"{dataset_id}.csv",
            "path": f"{dataset_id}.csv",
            "sheet": None,
            "format": "csv",
            "columns": [
                {"name": name, "type": "text", "nullRate": 0, "shape": "text, 4 to 12 characters"}
                for name in columns
            ],
        }

    cards = [
        profiled("people", ["id", "firm"]),
        profiled("firms", ["name", "code"]),
        profiled("checked", ["ours", "theirs", "verdict"]),
    ]
    assert synthetic_check(reviewed_plan(), cards) == []
