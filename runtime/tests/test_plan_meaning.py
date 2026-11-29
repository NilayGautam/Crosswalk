"""What a Plan means, as PLAN.md defines it, carried out on small made-up tables."""

from __future__ import annotations

import pytest

from conftest import (
    bring,
    card,
    carry,
    clean,
    columns_pairing,
    dedupe,
    derived,
    formula,
    keep_in,
    link,
    output,
    plan,
    rows_of,
    rule,
    sample,
    start,
    table,
    through,
    where,
)
from crosswalk_runtime import PlanError

CASES = (
    ["case_id", "gvkey", "filed"],
    [["C1", "1004", "2019-03-01"], ["C2", " 77", "2020-07-15"], ["C3", None, "2021-01-02"]],
)
FIRMS = (["gvkey", "name"], [["1004", "Acme"], ["77", "Gamma"], ["1004", "Acme two"]])


def test_a_file_has_its_card_rows_in_file_order_and_its_columns_in_order() -> None:
    outcome, _ = carry(plan(output("f", "cases", ["filed", "case_id"])), {"cases": CASES})
    assert table(outcome) == (
        ["filed", "case_id"],
        [("2019-03-01", "C1"), ("2020-07-15", "C2"), ("2021-01-02", "C3")],
    )


def test_only_what_some_file_needs_is_read() -> None:
    outcome, log = carry(plan(output("f", "cases", ["case_id"])), {"cases": CASES, "firms": FIRMS})
    assert "(read: cases)" in log.lines
    assert len(outcome.files) == 1


def test_a_cleaned_column_takes_the_old_ones_place_and_name() -> None:
    raw = plan(
        output("f", "cases", ["case_id", "gvkey"]),
        cards=[card("cases", clean("s1", "gvkey", trim=True, padZerosTo=6))],
    )
    outcome, _ = carry(raw, {"cases": CASES})
    # The file named the old column, so it now names the new one.
    assert table(outcome) == (
        ["case_id", "gvkey"],
        [("C1", "001004"), ("C2", "000077"), ("C3", None)],
    )


def test_a_restored_column_comes_back_and_the_new_one_is_suffixed() -> None:
    raw = plan(
        output("f", "cases", ["gvkey", "s1"]),
        cards=[card("cases", clean("s1", "gvkey", ["gvkey"], trim=True))],
    )
    outcome, _ = carry(raw, {"cases": CASES})
    assert table(outcome) == (
        ["gvkey", "gvkey (cleaned)"],
        [("1004", "1004"), (" 77", "77"), (None, None)],
    )


def test_a_clean_that_only_renames_renames_in_place() -> None:
    raw = plan(
        output("f", "cases", ["filed"]),
        cards=[card("cases", clean("s1", "filed", rename="filed_on"))],
    )
    assert table(carry(raw, {"cases": CASES})[0])[0] == ["filed_on"]


def test_a_formula_names_the_cards_columns_and_a_later_step_its_column() -> None:
    raw = plan(
        output("f", "cases", ["case_id", "f1"]),
        cards=[
            card(
                "cases",
                formula("f1", "year", "year([ FILED ])"),
                where("k1", '[year] >= 2020 and [cases.csv].[case_id] <> "C3"'),
            )
        ],
    )
    assert table(carry(raw, {"cases": CASES})[0]) == (["case_id", "year"], [("C2", "2020")])


def test_a_formula_naming_another_card_is_refused() -> None:
    raw = plan(
        output("f", "cases", ["f1"]),
        cards=[card("cases", formula("f1", "x", "[firms.csv].[name]"))],
    )
    with pytest.raises(PlanError) as refused:
        carry(raw, {"cases": CASES, "firms": FIRMS})
    assert str(refused.value) == (
        "Step 1 on cases.csv (Formula): [firms.csv].[name] names another card. Bring its column "
        "over onto this card first, then write [name]."
    )


def test_a_formula_cannot_name_a_column_going_away() -> None:
    raw = plan(
        output("f", "cases", ["f1"]),
        cards=[
            card(
                "cases",
                clean("s1", "gvkey", trim=True, rename="key"),
                formula("f1", "x", "[gvkey]"),
            )
        ],
    )
    with pytest.raises(PlanError, match=r"There is no column called \[gvkey\] on this card"):
        carry(raw, {"cases": CASES})


def test_a_bring_over_through_a_link_drawn_the_other_way() -> None:
    raw = plan(
        output("f", "cases", ["case_id", "b1:0"]),
        cards=[card("cases", bring("b1", "firms", ["name"], through("l1")))],
        links=[
            link(
                1,
                ("firms", "gvkey"),
                ("cases", "gvkey"),
                rule(
                    "normalized_id",
                    normalize={
                        "trim": True,
                        "stripPunctuation": True,
                        "case": "upper",
                        "padZerosTo": None,
                    },
                ),
            )
        ],
    )
    outcome, _ = carry(raw, {"cases": CASES, "firms": FIRMS})
    assert rows_of(outcome) == [("C1", "Acme"), ("C2", "Gamma"), ("C3", None)]
    assert outcome.bring_overs == [
        {
            "stepId": "b1",
            "cardId": "cases",
            "nearRows": 3,
            "matchedRows": 2,
            "unmatchedRows": 1,
            "multipleRows": 1,
        }
    ]


def test_a_brought_column_with_a_cards_name_replaces_it_unless_restored() -> None:
    replaced = plan(
        output("f", "cases", ["case_id", "gvkey"]),
        cards=[card("cases", bring("b1", "firms", ["gvkey"], columns_pairing("case_id", "name")))],
    )
    named = {"cases": (["case_id", "gvkey"], [["Acme", "x"]]), "firms": FIRMS}
    assert table(carry(replaced, named)[0]) == (["case_id", "gvkey"], [("Acme", "1004")])
    kept = plan(
        output("f", "cases", ["gvkey", "b1:0"]),
        cards=[
            card(
                "cases",
                bring(
                    "b1", "firms", ["gvkey"], columns_pairing("case_id", "name"), restored=["gvkey"]
                ),
            )
        ],
    )
    assert table(carry(kept, named)[0]) == (["gvkey", "gvkey (brought over)"], [("x", "1004")])


def test_keeping_every_partner_in_place_grows_the_card() -> None:
    raw = plan(
        output("f", "cases", ["case_id", "b1:0"]),
        cards=[card("cases", bring("b1", "firms", ["name"], multiple="all"))],
    )
    outcome, _ = carry(raw, {"cases": CASES, "firms": FIRMS})
    assert rows_of(outcome) == [("C1", "Acme"), ("C1", "Acme two"), ("C2", None), ("C3", None)]


def test_keeping_every_partner_on_a_new_card_leaves_the_near_card_alone() -> None:
    from conftest import bring_settings

    raw = plan(
        output("pairs", "pairs", ["case_id", "pairs:0"]),
        output("cases", "cases", ["case_id"]),
        cards=[
            derived(
                "pairs",
                {
                    "kind": "bring_over",
                    "from": start("cases"),
                    **bring_settings(
                        "firms", ["name"], columns_pairing("gvkey", "gvkey"), multiple="all"
                    ),
                    "restored": [],
                },
            )
        ],
    )
    outcome, _ = carry(raw, {"cases": CASES, "firms": FIRMS})
    assert rows_of(outcome, 0) == [("C1", "Acme"), ("C1", "Acme two"), ("C2", None), ("C3", None)]
    assert rows_of(outcome, 1) == [("C1",), ("C2",), ("C3",)]


def test_a_derived_card_starts_after_its_step_so_a_later_step_does_not_reach_it() -> None:
    raw = plan(
        output("count", "count", ["gvkey", "n"]),
        cards=[
            card("cases", where("k1", '[case_id] <> "C2"'), where("k2", '[case_id] = "C1"')),
            derived(
                "count",
                {
                    "kind": "count",
                    "from": start("cases", "k1"),
                    "groupBy": ["gvkey"],
                    "summaries": [{"id": "n", "kind": "rows", "column": None, "name": "cases"}],
                },
            ),
        ],
    )
    assert rows_of(carry(raw, {"cases": CASES})[0]) == [("1004", "1"), (None, "1")]


def test_a_derived_card_follows_a_column_its_source_changed_before_it() -> None:
    cases = (["case_id", "gvkey"], [["C1", "1004"], ["C2", " 77"], ["C3", "77"]])
    raw = plan(
        output("count", "count", ["n"]),
        cards=[
            card("cases", clean("s1", "gvkey", trim=True, padZerosTo=6)),
            derived(
                "count",
                {
                    "kind": "count",
                    "from": start("cases", "s1"),
                    "groupBy": ["gvkey"],
                    "summaries": [{"id": "n", "kind": "rows", "column": None, "name": "cases"}],
                },
            ),
        ],
    )
    # Grouped by the cleaned gvkey, " 77" and "77" are one firm.
    assert rows_of(carry(raw, {"cases": cases})[0]) == [("1",), ("2",)]


def test_a_count_can_be_brought_back_onto_the_card_it_counts() -> None:
    raw = plan(
        output("f", "cases", ["case_id", "b1:0"]),
        cards=[
            card(
                "cases",
                formula("f1", "one", "1"),
                bring("b1", "count", ["n"], columns_pairing("gvkey", "gvkey")),
            ),
            derived(
                "count",
                {
                    "kind": "count",
                    "from": start("cases", "f1"),
                    "groupBy": ["gvkey"],
                    "summaries": [{"id": "n", "kind": "rows", "column": None, "name": "cases"}],
                },
            ),
        ],
    )
    assert rows_of(carry(raw, {"cases": CASES})[0]) == [("C1", "1"), ("C2", "1"), ("C3", None)]


def test_a_card_that_would_depend_on_itself_is_refused_before_reading() -> None:
    raw = plan(
        output("f", "cases", ["case_id"]),
        cards=[
            card("cases", bring("b1", "count", ["n"])),
            derived(
                "count",
                {
                    "kind": "count",
                    "from": start("cases", "b1"),
                    "groupBy": ["gvkey"],
                    "summaries": [{"id": "n", "kind": "rows", "column": None, "name": "cases"}],
                },
            ),
        ],
    )
    with pytest.raises(PlanError) as refused:
        carry(raw, {"cases": CASES})
    assert "cases.csv would depend on itself, so it cannot be worked out." in refused.value.problems


def test_a_step_whose_column_an_earlier_step_removed_is_named() -> None:
    raw = plan(
        output("f", "cases", ["case_id"]),
        cards=[card("cases", clean("s1", "b9:0", case="upper"))],
    )
    with pytest.raises(PlanError) as refused:
        carry(raw, {"cases": CASES})
    assert str(refused.value) == (
        "Step 1 on cases.csv (Clean) uses a column that an earlier step removed, or that the "
        "card no longer has."
    )


def test_rows_removed_are_reported_for_each_step() -> None:
    raw = plan(
        output("f", "cases", ["case_id"]),
        cards=[
            card(
                "cases",
                keep_in("k1", "gvkey", ("firms", "gvkey")),
                dedupe("d1", "gvkey"),
                sample("s1", rows=5, seed=3),
            )
        ],
    )
    outcome, _ = carry(raw, {"cases": CASES, "firms": FIRMS})
    assert outcome.rows_after == [
        {"stepId": "k1", "cardId": "cases", "rows": 1},
        {"stepId": "d1", "cardId": "cases", "rows": 1},
        {"stepId": "s1", "cardId": "cases", "rows": 1},
    ]


def test_several_files_are_made_from_their_own_cards_with_their_names_and_order() -> None:
    raw = plan(
        output("a", "cases", [("case_id", "Case")], order=[("case_id", "desc")]),
        output("b", "firms", ["name", "gvkey"], order=[("gvkey", "asc"), ("name", "desc")]),
    )
    outcome, _ = carry(raw, {"cases": CASES, "firms": FIRMS})
    assert table(outcome, 0) == (["Case"], [("C3",), ("C2",), ("C1",)])
    assert table(outcome, 1) == (
        ["name", "gvkey"],
        [("Gamma", "77"), ("Acme two", "1004"), ("Acme", "1004")],
    )


@pytest.mark.parametrize(
    ("change", "expected"),
    [
        (
            lambda raw: raw["outputs"][0].update(status="proposed"),
            "The file f is still proposed. Accept or reject it on the canvas before running.",
        ),
        (
            lambda raw: raw["outputs"][0].update(
                proposedFile={
                    "status": "proposed",
                    "createdBy": "ai",
                    "fileName": "x",
                    "format": "csv",
                }
            ),
            "The new name and format of f are still proposed. Accept or reject them on the "
            "canvas before running.",
        ),
        (
            lambda raw: raw["cards"].append(
                card(
                    "cases",
                    {
                        "id": "c1",
                        "status": "confirmed",
                        "createdBy": "user",
                        "tool": "classify",
                        "name": "kind",
                        "categories": ["a"],
                        "columns": ["case_id"],
                    },
                )
            ),
            "Classify comes with AI steps in v3, so this plan cannot run yet.",
        ),
        (
            lambda raw: raw["outputs"].clear(),
            "Make an output file: nothing would be written.",
        ),
        (
            lambda raw: raw["outputs"][0].update(cardId="gone"),
            "The file f is made from a card that is no longer on the canvas.",
        ),
        (
            lambda raw: raw["outputs"].append(output("F", "cases", ["case_id"])),
            "Two files are called F.",
        ),
    ],
)
def test_a_plan_that_cannot_run_is_refused_before_reading(change, expected: str) -> None:
    raw = plan(output("f", "cases", ["case_id"]))
    change(raw)
    with pytest.raises(PlanError) as refused:
        carry(raw, {"cases": CASES})
    assert expected in refused.value.problems


def test_two_columns_of_a_file_with_one_name_are_refused() -> None:
    raw = plan(output("f", "cases", ["case_id", ("gvkey", " CASE_ID")]))
    with pytest.raises(PlanError, match='Two columns of f are called " CASE_ID"'):
        carry(raw, {"cases": CASES})


def test_two_links_with_one_number_or_one_pair_of_columns_are_refused() -> None:
    raw = plan(
        output("f", "cases", ["case_id"]),
        links=[
            link(1, ("cases", "gvkey"), ("firms", "gvkey")),
            {**link(1, ("firms", "gvkey"), ("cases", "gvkey")), "id": "l2"},
        ],
    )
    with pytest.raises(PlanError) as refused:
        carry(raw, {"cases": CASES, "firms": FIRMS})
    assert refused.value.problems == [
        "Two links have the same number.",
        "Link 1 and link 1 join the same two columns.",
    ]


def test_an_empty_text_formula_value_is_a_blank_for_every_later_step() -> None:
    data = (["a"], [["x"], [None], ["b"]])
    made = formula("f1", "key", 'if([a]="x", [a], "")')
    kept, _ = carry(
        plan(output("o", "c", ["f1"]), cards=[card("c", made, where("k1", "isblank([key])"))]),
        {"c": data},
    )
    assert rows_of(kept) == [(None,), (None,)]
    deduped, _ = carry(
        plan(output("o", "c", ["a", "f1"]), cards=[card("c", made, dedupe("d1", "f1"))]),
        {"c": data},
    )
    assert rows_of(deduped) == [("x", "x"), (None, None)]
    ordered, _ = carry(
        plan(output("o", "c", ["a", "f1"], order=[("f1", "asc")]), cards=[card("c", made)]),
        {"c": data},
    )
    assert rows_of(ordered) == [("x", "x"), (None, None), ("b", None)]


def test_a_card_with_more_steps_than_python_can_nest_is_carried_out() -> None:
    steps = [sample(f"s{index}", rows=3, seed=index) for index in range(1500)]
    outcome, _ = carry(
        plan(output("o", "c", ["a"]), cards=[card("c", *steps)]),
        {"c": (["a"], [[str(number)] for number in range(5)])},
    )
    assert len(rows_of(outcome)) == 3


def test_a_long_chain_of_derived_cards_is_carried_out() -> None:
    cards = [card("c")]
    for index in range(1, 1200):
        cards.append(
            derived(
                f"d{index}",
                {
                    "kind": "split",
                    "from": start(cards[-1]["id"]),
                    "column": "a",
                    "alongWith": [],
                    "separator": ";",
                },
            )
        )
    outcome, _ = carry(
        plan(output("o", "d1199", ["a"]), cards=cards),
        {"c": (["a"], [["1;2"], ["3"]])},
    )
    assert rows_of(outcome) == [("1",), ("2",), ("3",)]
