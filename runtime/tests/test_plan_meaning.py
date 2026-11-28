"""Whole plans on small synthetic tables, with outputs worked out by hand from PLAN.md."""

from __future__ import annotations

import pytest

from conftest import (
    carry,
    cleaning,
    column,
    dataset,
    formula,
    frame,
    listed,
    match,
    plan,
    rows_of,
    where,
)
from crosswalk_runtime import PlanError
from crosswalk_runtime.engine import carry_out, prepare
from crosswalk_runtime.plan import load_datasets, load_plan
from crosswalk_runtime.table import RunLog

CASES = (
    ["case_id", "gvkey", "filed", "judge"],
    [
        ["C1", "001004", "2019-03-01", "J1"],
        ["C2", "1004", "2020-07-15", "J2"],
        ["C3", None, "2021-01-02", "J1"],
        ["C4", "2000", "2018-05-05", "J3"],
    ],
)
FIRMS = (
    ["gvkey", "name"],
    [
        ["001004", "Acme"],
        ["002000", "Beta"],
        [None, "Ghost"],
    ],
)


def test_the_output_starts_from_the_main_rows_in_file_order() -> None:
    outcome, _ = carry(
        plan("cases", [column("case", "cases", "case_id"), column("judge", "cases", "judge")]),
        {"cases": CASES},
    )
    assert outcome.frame.columns == ["case", "judge"]
    assert rows_of(outcome) == [("C1", "J1"), ("C2", "J2"), ("C3", "J1"), ("C4", "J3")]


def test_exact_join_compares_text_and_blank_never_agrees() -> None:
    outcome, _ = carry(
        plan(
            "cases",
            [column("case", "cases", "case_id"), column("firm", "firms", "name")],
            matches=[match(1, ("cases", "gvkey"), ("firms", "gvkey"))],
        ),
        {"cases": CASES, "firms": FIRMS},
    )
    # 1004 is not 001004 as text, and the blank gvkey of C3 does not meet Ghost's.
    assert rows_of(outcome) == [("C1", "Acme"), ("C2", None), ("C3", None), ("C4", None)]
    assert outcome.matches == [
        {"matchId": "m1", "nearRows": 4, "matchedRows": 1, "unmatchedRows": 3, "multipleRows": 0}
    ]


def test_normalized_join_pads_both_sides_and_never_shortens() -> None:
    cases = (["case_id", "gvkey"], [["C1", "1004"], ["C2", "20-00"], ["C3", "1234567"]])
    firms = (["gvkey", "name"], [["001004", "Acme"], ["002000", "Beta"], ["234567", "Gamma"]])
    outcome, _ = carry(
        plan(
            "cases",
            [column("case", "cases", "case_id"), column("firm", "firms", "name")],
            matches=[
                match(
                    1,
                    ("cases", "gvkey"),
                    ("firms", "gvkey"),
                    kind="normalized_id",
                    normalize=cleaning(pad=6),
                )
            ],
        ),
        {"cases": cases, "firms": firms},
    )
    # 1234567 is longer than 6, so it stays 1234567 and does not become 234567.
    assert rows_of(outcome) == [("C1", "Acme"), ("C2", "Beta"), ("C3", None)]


def test_a_key_with_nothing_left_after_cleaning_is_blank() -> None:
    cases = (["case_id", "gvkey"], [["C1", "--"]])
    firms = (["gvkey", "name"], [["...", "Dots"], ["000000", "Zeros"]])
    outcome, _ = carry(
        plan(
            "cases",
            [column("case", "cases", "case_id"), column("firm", "firms", "name")],
            matches=[
                match(
                    1,
                    ("cases", "gvkey"),
                    ("firms", "gvkey"),
                    kind="normalized_id",
                    normalize=cleaning(pad=6),
                )
            ],
        ),
        {"cases": cases, "firms": firms},
    )
    assert rows_of(outcome) == [("C1", None)]


CONFIRM_CASES = (["case_id", "key", "firm"], [["C1", "17", "Acme Corp."]])
CONFIRM_FIRMS = (["key", "name"], [["0017", "ACME CORP"], ["17", "Zeta Ltd"]])


def confirm_plan(confirm: bool) -> dict:
    return plan(
        "cases",
        [column("case", "cases", "case_id"), column("firm", "firms", "name")],
        matches=[
            match(
                1,
                ("cases", "key"),
                ("firms", "key"),
                kind="normalized_id",
                normalize=cleaning(pad=4),
                confirm=(("cases", "firm"), ("firms", "name")) if confirm else None,
            )
        ],
    )


def test_confirm_with_rejects_a_partner_that_only_shares_the_key() -> None:
    tables = {"cases": CONFIRM_CASES, "firms": CONFIRM_FIRMS}
    without, _ = carry(confirm_plan(False), tables)
    assert rows_of(without) == [("C1", "ACME CORP"), ("C1", "Zeta Ltd")]
    assert without.matches[0]["multipleRows"] == 1
    confirmed, _ = carry(confirm_plan(True), tables)
    assert rows_of(confirmed) == [("C1", "ACME CORP")]
    assert confirmed.matches[0]["multipleRows"] == 0


def test_blank_confirming_cells_do_not_confirm() -> None:
    cases = (["case_id", "key", "firm"], [["C1", "17", None]])
    firms = (["key", "name"], [["17", None]])
    outcome, _ = carry(confirm_plan(True), {"cases": cases, "firms": firms})
    assert rows_of(outcome) == [("C1", None)]
    assert outcome.matches[0]["matchedRows"] == 0


MANY_CASES = (["case_id", "key"], [["C1", "K-1"], ["C2", "K-77"], ["C3", "K-77"], ["C4", "K-9"]])
MANY_FIRMS = (
    ["key", "name"],
    [["K-77", "Second in file? no, first"], ["K-1", "One"], ["K-77", "Later"]],
)


def many_plan(*, multiple: str, unmatched: str = "keep") -> dict:
    return plan(
        "cases",
        [column("case", "cases", "case_id"), column("firm", "firms", "name")],
        matches=[
            match(1, ("cases", "key"), ("firms", "key"), multiple=multiple, unmatched=unmatched)
        ],
    )


def test_multiple_all_keeps_every_partner_in_the_far_file_order() -> None:
    outcome, _ = carry(many_plan(multiple="all"), {"cases": MANY_CASES, "firms": MANY_FIRMS})
    assert rows_of(outcome) == [
        ("C1", "One"),
        ("C2", "Second in file? no, first"),
        ("C2", "Later"),
        ("C3", "Second in file? no, first"),
        ("C3", "Later"),
        ("C4", None),
    ]
    assert outcome.matches[0] == {
        "matchId": "m1",
        "nearRows": 4,
        "matchedRows": 3,
        "unmatchedRows": 1,
        "multipleRows": 2,
    }


def test_multiple_first_keeps_the_first_partner_in_file_order() -> None:
    outcome, _ = carry(many_plan(multiple="first"), {"cases": MANY_CASES, "firms": MANY_FIRMS})
    assert rows_of(outcome) == [
        ("C1", "One"),
        ("C2", "Second in file? no, first"),
        ("C3", "Second in file? no, first"),
        ("C4", None),
    ]


def test_unmatched_drop_removes_rows_without_a_partner() -> None:
    outcome, _ = carry(
        many_plan(multiple="first", unmatched="drop"), {"cases": MANY_CASES, "firms": MANY_FIRMS}
    )
    assert [row[0] for row in rows_of(outcome)] == ["C1", "C2", "C3"]
    assert outcome.matches[0]["unmatchedRows"] == 1


def test_multiple_refuse_names_the_row_but_only_the_log_holds_the_key() -> None:
    with pytest.raises(PlanError) as refused:
        carry(many_plan(multiple="refuse"), {"cases": MANY_CASES, "firms": MANY_FIRMS})
    message = str(refused.value)
    assert "row 2 of cases.csv" in message
    assert "Match 1" in message
    assert "K-77" not in message


def test_multiple_refuse_writes_the_key_to_the_log() -> None:
    frames = {"cases": frame(*MANY_CASES), "firms": frame(*MANY_FIRMS)}
    log = RunLog()
    prepared = prepare(
        load_plan(many_plan(multiple="refuse")),
        load_datasets([dataset("cases"), dataset("firms")]),
    )
    with pytest.raises(PlanError):
        carry_out(prepared, lambda found: frames[found.id], log)
    assert "K-77" in log.text()
    assert "row 2 of cases.csv" in log.text()


INDUSTRIES = (["sic", "industry"], [["10", "Mining"], ["20", "Food"]])
SIC_FIRMS = (["gvkey", "name", "sic"], [["001004", "Acme", "20"], ["002000", "Beta", "10"]])


def test_matches_apply_by_number_and_follow_a_chain() -> None:
    # Match 1 joins firms to industries, but neither is joined at first, so
    # match 2 joins firms to the main dataset and then match 1 can apply.
    outcome, _ = carry(
        plan(
            "cases",
            [
                column("case", "cases", "case_id"),
                column("firm", "firms", "name"),
                column("industry", "industries", "industry"),
            ],
            matches=[
                match(1, ("industries", "sic"), ("firms", "sic")),
                match(2, ("cases", "gvkey"), ("firms", "gvkey")),
            ],
        ),
        {"cases": CASES, "firms": SIC_FIRMS, "industries": INDUSTRIES},
    )
    assert rows_of(outcome) == [
        ("C1", "Acme", "Food"),
        ("C2", None, None),
        ("C3", None, None),
        ("C4", None, None),
    ]
    assert [report["matchId"] for report in outcome.matches] == ["m2", "m1"]


def test_the_lower_number_joins_and_a_second_match_to_the_same_dataset_checks() -> None:
    cases = (
        ["case_id", "gvkey", "firm"],
        [["C1", "001004", "Acme"], ["C2", "002000", "Acme"], ["C3", "002000", "Beta"]],
    )
    outcome, _ = carry(
        plan(
            "cases",
            [column("case", "cases", "case_id"), column("gvkey", "firms", "gvkey")],
            matches=[
                match(2, ("cases", "gvkey"), ("firms", "gvkey")),
                match(1, ("cases", "firm"), ("firms", "name")),
            ],
        ),
        {"cases": cases, "firms": SIC_FIRMS},
    )
    # Match 1 joins by name. Match 2 then has both sides joined, so it is a
    # check: C2's gvkey disagrees with Acme's, so C2 is dropped.
    assert rows_of(outcome) == [("C1", "001004"), ("C3", "002000")]
    assert outcome.matches[1] == {
        "matchId": "m2",
        "nearRows": 3,
        "matchedRows": 2,
        "unmatchedRows": 1,
        "multipleRows": 0,
    }


def test_a_cycle_of_matches_is_read_as_a_check() -> None:
    cases = (["case_id", "gvkey", "sic"], [["C1", "001004", "20"], ["C2", "002000", "20"]])
    outcome, _ = carry(
        plan(
            "cases",
            [column("case", "cases", "case_id"), column("industry", "industries", "industry")],
            matches=[
                match(1, ("cases", "gvkey"), ("firms", "gvkey")),
                match(2, ("firms", "sic"), ("industries", "sic")),
                match(3, ("cases", "sic"), ("industries", "sic")),
            ],
        ),
        {"cases": cases, "firms": SIC_FIRMS, "industries": INDUSTRIES},
    )
    # C2's firm is in industry 10, but the case says 20: the check drops it.
    assert rows_of(outcome) == [("C1", "Food")]
    assert [report["matchId"] for report in outcome.matches] == ["m1", "m2", "m3"]


def test_a_match_with_neither_side_joined_is_ignored() -> None:
    outcome, _ = carry(
        plan(
            "cases",
            [column("case", "cases", "case_id")],
            matches=[match(1, ("industries", "sic"), ("firms", "sic"))],
        ),
        {"cases": CASES, "firms": SIC_FIRMS, "industries": INDUSTRIES},
    )
    assert outcome.frame.height == 4
    assert outcome.matches == []


EXCLUDED = (["case_id"], [["C2"], [None]])


def test_row_rules_apply_in_order_to_the_rows_the_previous_one_kept() -> None:
    outcome, _ = carry(
        plan(
            "cases",
            [column("case", "cases", "case_id")],
            rows=[
                where('[cases.csv].[judge] <> "J3"'),
                listed(("cases", "case_id"), ("excluded", "case_id"), negate=True),
                where("year([cases.csv].[filed]) >= 2020"),
            ],
        ),
        {"cases": CASES, "excluded": EXCLUDED},
    )
    # J3 drops C4; C2 is excluded; of C1 and C3, only C3 was filed in 2020 or later.
    assert rows_of(outcome) == [("C3",)]
    assert outcome.rows_after_rules == [3, 2, 1]


def test_in_dataset_keeps_listed_rows_and_a_blank_never_appears() -> None:
    cases = (["case_id", "gvkey"], [["C1", "1"], ["C2", None], ["C3", "3"]])
    listing = (["gvkey"], [["1"], [None]])
    tables = {"cases": cases, "listing": listing}
    kept, _ = carry(
        plan(
            "cases",
            [column("case", "cases", "case_id")],
            rows=[listed(("cases", "gvkey"), ("listing", "gvkey"))],
        ),
        tables,
    )
    assert rows_of(kept) == [("C1",)]
    negated, _ = carry(
        plan(
            "cases",
            [column("case", "cases", "case_id")],
            rows=[listed(("cases", "gvkey"), ("listing", "gvkey"), negate=True)],
        ),
        tables,
    )
    assert rows_of(negated) == [("C2",), ("C3",)]


def test_where_drops_false_and_blank() -> None:
    cases = (["case_id", "amount"], [["C1", "5"], ["C2", None], ["C3", "x"], ["C4", "50"]])
    outcome, _ = carry(
        plan(
            "cases", [column("case", "cases", "case_id")], rows=[where("[cases.csv].[amount] > 10")]
        ),
        {"cases": cases},
    )
    assert rows_of(outcome) == [("C4",)]


def test_formulas_use_source_columns_and_earlier_output_columns() -> None:
    outcome, _ = carry(
        plan(
            "cases",
            [
                column("case", "cases", "case_id"),
                formula("year", "year([cases.csv].[filed])"),
                formula("label", '[CASE] & "-" & text([year] + 1)'),
                formula("recent", "[year] >= 2020"),
                formula("filed", 'date([cases.csv].[filed], "YYYY-MM-DD")'),
            ],
        ),
        {"cases": CASES},
    )
    assert rows_of(outcome) == [
        ("C1", "2019", "C1-2020", "false", "2019-03-01"),
        ("C2", "2020", "C2-2021", "true", "2020-07-15"),
        ("C3", "2021", "C3-2022", "true", "2021-01-02"),
        ("C4", "2018", "C4-2019", "false", "2018-05-05"),
    ]


def test_a_formula_cannot_use_a_later_output_column() -> None:
    with pytest.raises(PlanError) as refused:
        carry(
            plan("cases", [formula("first", "[second] + 1"), column("second", "cases", "case_id")]),
            {"cases": CASES},
        )
    assert "[second]" in str(refused.value)


def test_a_formula_column_is_checked_against_the_files() -> None:
    with pytest.raises(PlanError) as refused:
        carry(
            plan("cases", [formula("x", "[cases.csv].[nope]"), column("y", "cases", "missing")]),
            {"cases": CASES},
        )
    assert refused.value.problems == [
        'Output column "x": The formula uses [cases.csv].[nope], but that dataset has no such '
        "column.",
        'Output column "y" uses the column "missing", which cases.csv does not have.',
    ]


def test_remove_duplicates_keeps_the_first_of_rows_equal_in_every_column() -> None:
    outcome, _ = carry(
        plan(
            "cases",
            [column("judge", "cases", "judge"), formula("blank", "blank")],
            remove_duplicates=True,
        ),
        {"cases": CASES},
    )
    assert rows_of(outcome) == [("J1", None), ("J2", None), ("J3", None)]


def test_sort_is_stable_numeric_for_number_text_and_blanks_last() -> None:
    cases = (
        ["case_id", "amount", "group"],
        [
            ["C1", "10", "b"],
            ["C2", "9", "a"],
            ["C3", None, "a"],
            ["C4", "100", "b"],
            ["C5", "009", "b"],
            ["C6", "-1.5", None],
        ],
    )
    columns = [
        column("case", "cases", "case_id"),
        column("amount", "cases", "amount"),
        column("group", "cases", "group"),
    ]
    ascending, _ = carry(plan("cases", columns, order=[("Amount", "asc")]), {"cases": cases})
    # 9 and 009 are the same number, so they keep their file order.
    assert [row[0] for row in rows_of(ascending)] == ["C6", "C2", "C5", "C1", "C4", "C3"]
    descending, _ = carry(plan("cases", columns, order=[("amount", "desc")]), {"cases": cases})
    assert [row[0] for row in rows_of(descending)] == ["C4", "C1", "C2", "C5", "C6", "C3"]
    two_keys, _ = carry(
        plan("cases", columns, order=[("group", "desc"), ("case", "desc")]), {"cases": cases}
    )
    assert [row[0] for row in rows_of(two_keys)] == ["C5", "C4", "C1", "C3", "C2", "C6"]


def test_text_that_is_not_all_numbers_sorts_as_text() -> None:
    cases = (["case_id", "code"], [["C1", "b"], ["C2", "10"], ["C3", "9"], ["C4", "a"]])
    outcome, _ = carry(
        plan(
            "cases",
            [column("case", "cases", "case_id"), column("code", "cases", "code")],
            order=[("code", "asc")],
        ),
        {"cases": cases},
    )
    assert [row[1] for row in rows_of(outcome)] == ["10", "9", "a", "b"]


@pytest.mark.parametrize(
    ("change", "expected"),
    [
        (
            lambda raw: raw["matches"][0].update(status="proposed"),
            "Match 1 is still proposed. Accept or reject it on the canvas before running.",
        ),
        (
            lambda raw: raw["output"]["columns"][0].update(status="proposed"),
            'Output column "case" is still proposed. Accept or reject it on the canvas before '
            "running.",
        ),
        (
            lambda raw: raw["output"]["rows"].append(where("true", status="proposed")),
            "Row rule 1 is still proposed. Accept or reject it on the canvas before running.",
        ),
        (
            lambda raw: raw["output"].update(
                proposedFile={
                    "status": "proposed",
                    "createdBy": "ai",
                    "fileName": "panel",
                    "format": "xlsx",
                }
            ),
            "The new file name and format are still proposed. Accept or reject them on the "
            "canvas before running.",
        ),
        (
            lambda raw: raw["output"].update(
                proposedMainDataset={"status": "proposed", "createdBy": "ai", "datasetId": "firms"}
            ),
            "The main dataset is still proposed. Accept or reject it on the canvas before running.",
        ),
        (
            lambda raw: raw["output"].update(
                proposedRowUnit={"status": "proposed", "createdBy": "ai", "rowUnit": "one firm"}
            ),
            "The words for what one row is are still proposed. Accept or reject them on the "
            "canvas before running.",
        ),
    ],
)
def test_a_proposed_part_is_refused(change, expected: str) -> None:
    raw = plan(
        "cases",
        [column("case", "cases", "case_id")],
        matches=[match(1, ("cases", "gvkey"), ("firms", "gvkey"))],
    )
    change(raw)
    with pytest.raises(PlanError) as refused:
        carry(raw, {"cases": CASES, "firms": FIRMS})
    assert refused.value.problems == [expected]


def test_a_column_from_an_unconnected_dataset_is_refused() -> None:
    with pytest.raises(PlanError) as refused:
        carry(plan("cases", [column("firm", "firms", "name")]), {"cases": CASES, "firms": FIRMS})
    assert refused.value.problems == [
        'Output column "firm" needs a confirmed match that connects its dataset to the main one.'
    ]


def test_a_where_rule_cannot_use_output_columns() -> None:
    with pytest.raises(PlanError) as refused:
        carry(
            plan("cases", [column("case", "cases", "case_id")], rows=[where('[case] = "C1"')]),
            {"cases": CASES},
        )
    assert "[case]" in str(refused.value)


def test_output_columns_are_found_trimmed_and_ignoring_case() -> None:
    outcome, _ = carry(
        plan(
            "cases",
            [column(" Case ", "cases", "case_id"), formula("again", '[case] & "!"')],
            order=[("CASE", "desc")],
        ),
        {"cases": CASES},
    )
    assert outcome.frame.columns == [" Case ", "again"]
    assert rows_of(outcome)[0] == ("C4", "C4!")


def test_a_formula_using_an_unconnected_dataset_is_refused() -> None:
    with pytest.raises(PlanError) as refused:
        carry(
            plan("cases", [formula("firm", "[firms.csv].[name]")]),
            {"cases": CASES, "firms": FIRMS},
        )
    assert refused.value.problems == [
        'Output column "firm" uses firms.csv, which needs a confirmed match that connects it to '
        "the main dataset."
    ]


def test_a_formula_without_columns_gives_a_value_on_every_row() -> None:
    outcome, _ = carry(plan("cases", [formula("one", "1 + 1")]), {"cases": CASES})
    assert rows_of(outcome) == [("2",)] * 4


def test_two_matches_with_one_number_are_refused() -> None:
    with pytest.raises(PlanError) as refused:
        carry(
            plan(
                "cases",
                [column("case", "cases", "case_id")],
                matches=[
                    match(1, ("cases", "gvkey"), ("firms", "gvkey")),
                    {**match(1, ("cases", "judge"), ("firms", "name")), "id": "m1b"},
                ],
            ),
            {"cases": CASES, "firms": FIRMS},
        )
    assert "Two matches have the same number." in refused.value.problems


def test_two_matches_on_the_same_columns_are_refused_in_either_direction() -> None:
    with pytest.raises(PlanError) as refused:
        carry(
            plan(
                "cases",
                [column("case", "cases", "case_id")],
                matches=[
                    match(1, ("cases", "gvkey"), ("firms", "gvkey")),
                    match(2, ("firms", "gvkey"), ("cases", "gvkey")),
                ],
            ),
            {"cases": CASES, "firms": FIRMS},
        )
    assert "Match 1 and match 2 join the same two columns." in refused.value.problems
