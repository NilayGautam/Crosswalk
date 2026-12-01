"""A name match's decisions: every near row a match or no match, with its source and reason."""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path

import polars as pl
import pytest

from conftest import (
    bring,
    card,
    columns_pairing,
    dataset,
    frame,
    name_match,
    output,
    plan,
    rule,
    write_csv,
)
from crosswalk_runtime import estimate, run
from crosswalk_runtime.cache import Cache
from crosswalk_runtime.engine import carry_out, prepare
from crosswalk_runtime.plan import load_datasets, load_plan
from crosswalk_runtime.table import RunLog, State
from crosswalk_runtime.templates.bring import bring as bring_columns
from crosswalk_runtime.templates.bring import find_decisions
from crosswalk_runtime.templates.match import (
    decisions_frame,
    decisions_from_frame,
    name_decisions,
    partners,
)
from crosswalk_runtime.work import Work

NOW = dt.datetime(2026, 11, 27, 14, 2, 5)

NAMES = {
    "name": ["Acme, Inc.", "Beta Corp", "Gamma", "Acme, Inc.", None],
    "state": ["NY", "CA", None, "TX", "WA"],
    "ticker": ["ACM", None, "GAM", None, "DEL"],
}
FAR = {
    "name": ["ACME", "acme inc", "Beta", "Gamma LLC", "Delta", "Acme, Inc."],
    "state": ["NY", "TX", "ca", "WA", "WA", "NV"],
    "ticker": ["ACM", None, "BET", "GAM", "DEL", "ZZZ"],
}
MODES = ("name_no_conflict", "all_agree", "any_agrees", "identifiers_only")


def state(header: list[str], data: list[list[str | None]]) -> State:
    return State(frame(header, data), {column: column for column in header}, {})


def cells(columns: dict[str, list[str | None]]):
    return lambda column: columns[column]


def decide(mode: str, *, ids: tuple[str, ...] = ("state", "ticker"), exact: bool = False):
    settings = name_match(exact=exact, mode=mode, identifiers=[(item, item) for item in ids])
    return settings, name_decisions(settings, cells(NAMES), cells(FAR), "name", "name", 5)


def sources(mode: str, **options) -> list[tuple[str, str]]:
    return [(item.source, item.reason) for item in decide(mode, **options)[1]]


def test_the_name_must_agree_and_no_identifier_disagree() -> None:
    assert sources("name_no_conflict") == [
        (
            "cleaned",
            "equal after case, punctuation, legal suffixes, and spaces, and the state "
            "and ticker agree",
        ),
        (
            "cleaned",
            "equal after case, punctuation, legal suffixes, and spaces, and the state agrees",
        ),
        (
            "cleaned",
            "equal after case, punctuation, legal suffixes, and spaces, and the ticker agrees",
        ),
        (
            "cleaned",
            "equal after case, punctuation, legal suffixes, and spaces, and the state agrees",
        ),
        ("none", "the name is blank"),
    ]


def test_every_identifier_must_agree_and_says_which_does_not() -> None:
    assert sources("all_agree") == [
        (
            "cleaned",
            "equal after case, punctuation, legal suffixes, and spaces, and the state "
            "and ticker agree",
        ),
        ("none", "the ticker is blank"),
        ("none", "the state is blank"),
        ("none", "the state disagrees"),
        ("none", "the name is blank"),
    ]


def test_an_identifier_alone_may_pair_rows_whose_names_differ() -> None:
    assert sources("any_agrees", ids=("ticker",)) == [
        (
            "cleaned",
            "equal after case, punctuation, legal suffixes, and spaces, and the ticker agrees",
        ),
        ("cleaned", "equal after case, punctuation, legal suffixes, and spaces"),
        (
            "cleaned",
            "equal after case, punctuation, legal suffixes, and spaces, and the ticker agrees",
        ),
        ("cleaned", "equal after case, punctuation, legal suffixes, and spaces"),
        ("identifier", "paired by the ticker alone"),
    ]


def test_identifiers_only_never_compares_the_names() -> None:
    assert sources("identifiers_only", ids=("ticker",)) == [
        ("identifier", "the ticker agrees"),
        ("none", "the ticker is blank"),
        ("identifier", "the ticker agrees"),
        ("none", "the ticker is blank"),
        ("identifier", "the ticker agrees"),
    ]
    _settings, decided = decide("identifiers_only", ids=("ticker",))
    assert [(item.nearKey, item.partnerKey) for item in decided] == [
        ("ACM", "ACM"),
        (None, None),
        ("GAM", "GAM"),
        (None, None),
        ("DEL", "DEL"),
    ]


def test_equal_names_are_exact_and_no_name_says_so() -> None:
    assert sources("name_no_conflict", ids=(), exact=True) == [
        ("exact", "the names are equal"),
        ("none", "no name is equal"),
        ("none", "no name is equal"),
        ("exact", "the names are equal"),
        ("none", "the name is blank"),
    ]
    # Without expecting exact names, a name equal as written is still exact.
    decided = decide("name_no_conflict", ids=())[1]
    near = {**NAMES, "name": ["Delta", "Omega", None, None, None]}
    found = name_decisions(
        name_match(), cells(near), cells(FAR), "name", "name", 5, lambda column: column
    )
    assert [(item.source, item.reason) for item in found[:2]] == [
        ("exact", "the names are equal"),
        ("none", "no name equal after cleaning"),
    ]
    assert decided[0].partnerRows == (0, 1, 5)


def test_a_reason_names_the_identifier_as_the_card_names_it() -> None:
    settings = name_match(mode="all_agree", identifiers=[("state", "state")])
    near = {"name": ["Beta Corp"], "state": ["TX"]}
    found = name_decisions(
        settings, cells(near), cells(FAR), "name", "name", 1, lambda column: "State code"
    )
    assert found[0].reason == "the State code disagrees"


@pytest.mark.parametrize("mode", MODES)
def test_one_decision_per_near_row_agreeing_with_the_partners(mode: str) -> None:
    settings, decided = decide(mode)
    found = partners(
        rule("name_match", names=settings), cells(NAMES), cells(FAR), "name", "name", 5
    )
    assert [item.nearRow for item in decided] == list(range(5))
    assert [list(item.partnerRows) for item in decided] == found
    for item, rows in zip(decided, found, strict=True):
        assert item.partners == len(rows)
        assert item.firstPartnerRow == (rows[0] if rows else None)
        assert item.decision == ("match" if rows else "no_match")
        assert (item.source == "none") == (not rows)
        assert item.confidence is None and item.model is None
        assert item.nearValue == NAMES["name"][item.nearRow]
        assert item.partnerValue == (FAR["name"][rows[0]] if rows else None)


def test_decisions_read_back_from_their_table_as_they_were() -> None:
    _settings, decided = decide("any_agrees")
    table = decisions_frame(decided)
    assert table.height == 5
    assert decisions_from_frame(table) == decided
    assert decisions_from_frame(decisions_frame([])) == []


def test_kept_in_the_output_the_source_and_reason_follow_every_pair_and_count() -> None:
    near = state(["firm"], [["Acme"], ["Beta"], ["Zed"]])
    far = state(["name", "code"], [["ACME", "F1"], ["Beta", "F2"], ["acme", "F3"]])
    match_rule = rule("name_match", names={**name_match(), "keepDecisions": "output"})
    decided = find_decisions(near, far, "firm", "name", match_rule)
    found = [list(item.partnerRows) for item in decided]
    grown = bring_columns(near, far, "far.csv", ["code"], found, "all", "b", (), (decided, 2))
    assert [grown.names[column] for column in grown.ids] == [
        "firm",
        "code",
        "Bring over 2 match source",
        "Bring over 2 match reason",
    ]
    assert grown.values("b:match_source") == ["cleaned", "cleaned", "exact", "none"]
    counted = bring_columns(near, far, "far.csv", [], found, "count", "b", (), (decided, 2))
    assert counted.values("b:count") == ["2", "1", None]
    assert counted.values("b:match_reason") == [
        "equal after case, punctuation, legal suffixes, and spaces",
        "the names are equal",
        "no name equal after cleaning",
    ]


# Carried out on files: the cache, the run's folder, and run.json.

PEOPLE = [["p1", "Acme, Inc."], ["p2", "Beta"], ["p3", "Nobody"]]
FIRMS = [["ACME", "F1"], ["Beta", "F2"]]
DATASETS = [dataset("people"), dataset("firms")]


def folder_of(tmp_path: Path) -> Path:
    folder = tmp_path / "linked"
    folder.mkdir()
    write_csv(folder, "people.csv", ["id", "firm"], PEOPLE)
    write_csv(folder, "firms.csv", ["name", "code"], FIRMS)
    return folder


def matched_plan(keep: str | None = None) -> dict:
    settings = name_match() if keep is None else {**name_match(), "keepDecisions": keep}
    pairing = columns_pairing("firm", "name", rule("name_match", names=settings))
    columns = ["id", "b1:0"] + (["b1:match_source", "b1:match_reason"] if keep == "output" else [])
    return plan(
        output("people-file", "people", columns, file_name="people"),
        cards=[card("people", bring("b1", "firms", ["code"], pairing))],
    )


def test_a_run_writes_each_name_matchs_decisions_and_lists_them(tmp_path: Path) -> None:
    folder = folder_of(tmp_path)
    work = folder / "crosswalk" / "panel"
    done = run(matched_plan(), DATASETS, folder, work, NOW)
    assert done["decisions"] == [
        {
            "stepId": "b1",
            "cardId": "people",
            "bySource": {
                "exact": 1,
                "cleaned": 1,
                "identifier": 0,
                "reviewed": 0,
                "fuzzy": 0,
                "ai": 0,
                "none": 1,
            },
        },
    ]
    out = folder / str(done["folder"])
    record = json.loads((out / "run.json").read_text(encoding="utf-8"))
    assert record["decisions"] == [{"stepId": "b1", "file": "decisions/b1.parquet", "rows": 3}]
    table = pl.read_parquet(out / "decisions" / "b1.parquet")
    assert table.get_column("decision").to_list() == ["match", "match", "no_match"]
    assert table.get_column("source").to_list() == ["cleaned", "exact", "none"]
    assert table.get_column("nearValue").to_list() == ["Acme, Inc.", "Beta", "Nobody"]
    assert table.get_column("partnerValue").to_list() == ["ACME", "Beta", None]
    # Kept in the run's folder only, the output file is as it was before decisions.
    assert (out / "people.csv").read_text(encoding="utf-8") == "id,code\np1,F1\np2,F2\np3,\n"


def test_an_estimate_writes_no_decisions_but_counts_them(tmp_path: Path) -> None:
    folder = folder_of(tmp_path)
    work = folder / "crosswalk" / "panel"
    result = estimate(matched_plan(), DATASETS, folder, work)
    assert result["decisions"][0]["bySource"]["none"] == 1  # type: ignore[index]
    assert not any(path.name == "decisions" for path in folder.rglob("*"))


def test_a_plan_without_the_choice_keeps_the_decisions_in_the_run_folder(tmp_path: Path) -> None:
    folder = folder_of(tmp_path)
    work = folder / "crosswalk" / "panel"
    old = estimate(matched_plan(), DATASETS, folder, work, cache=False)
    kept = estimate(matched_plan("run_folder"), DATASETS, folder, work, cache=False)
    assert old["files"] == kept["files"] and old["decisions"] == kept["decisions"]


def test_kept_in_the_output_the_file_has_the_source_and_reason(tmp_path: Path) -> None:
    folder = folder_of(tmp_path)
    done = run(matched_plan("output"), DATASETS, folder, folder / "crosswalk" / "panel", NOW)
    written = (folder / str(done["folder"]) / "people.csv").read_text(encoding="utf-8")
    assert written.splitlines() == [
        "id,code,Bring over 1 match source,Bring over 1 match reason",
        'p1,F1,cleaned,"equal after case, punctuation, legal suffixes, and spaces"',
        "p2,F2,exact,the names are equal",
        "p3,,none,no name equal after cleaning",
    ]


def test_the_decisions_are_cached_under_their_own_key(tmp_path: Path) -> None:
    folder = folder_of(tmp_path)
    datasets = load_datasets(DATASETS)
    frames = {
        "people": pl.read_csv(folder / "people.csv", infer_schema=False),
        "firms": pl.read_csv(folder / "firms.csv", infer_schema=False),
    }
    cache = Cache(tmp_path / "cache")

    def carried(raw: dict):
        log = RunLog()
        work = Work(cache=cache, fingerprint=lambda dataset: dataset.id)
        prepared = prepare(load_plan(raw, datasets), datasets)
        return carry_out(prepared, lambda dataset: frames[dataset.id], log, work), log

    first, _ = carried(matched_plan())
    second, log = carried(matched_plan())
    assert "its match decisions: reused from the cache" in log.text()
    assert second.decisions[0].frame.equals(first.decisions[0].frame)
    assert second.decisions[0].report == first.decisions[0].report
    # Bringing the decisions on as columns changes the Bring over, not the decisions.
    third, log = carried(matched_plan("output"))
    assert "its match decisions: reused from the cache" in log.text()
    assert third.decisions[0].frame.equals(first.decisions[0].frame)
