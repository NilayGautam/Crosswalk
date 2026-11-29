"""Formula evaluation and checking beyond the shared cases, each expectation from PLAN.md."""

from __future__ import annotations

import datetime as dt

import pytest

from conftest import card, carry, formula, output, plan, rows_of, where
from crosswalk_runtime import check_formula, parse_formula
from crosswalk_runtime.evaluate import evaluate_rows
from crosswalk_runtime.formula import Col, Src
from crosswalk_runtime.values import Value, number_text


def value(text: str, **row: str | None) -> Value:
    def column(ref: Col | Src) -> list[Value]:
        assert isinstance(ref, Col)
        return [row[ref.name]]

    return evaluate_rows(parse_formula(text), column, 1)[0]


@pytest.mark.parametrize(
    ("number", "text"),
    [
        (0.0, "0"),
        (-0.0, "0"),
        (3.0, "3"),
        (-2.5, "-2.5"),
        (0.1 + 0.2, "0.30000000000000004"),
        (1e21, "1e+21"),
        (123456789012345680000.0, "123456789012345680000"),
        (0.000001, "0.000001"),
        (0.0000001, "1e-7"),
        (1.5e-10, "1.5e-10"),
    ],
)
def test_numbers_are_written_like_javascript(number: float, text: str) -> None:
    assert number_text(number) == text


@pytest.mark.parametrize(
    ("formula", "row", "expected"),
    [
        # Text reads as a number only in plain decimal form.
        ("[a] + 1", {"a": "+2"}, 3.0),
        ("[a] + 1", {"a": "1e3"}, None),
        ("[a] + 1", {"a": "1,000"}, None),
        ("[a] = [b]", {"a": "1e3", "b": "1000"}, False),
        ("[a] = [b]", {"a": "abc", "b": "abc"}, True),
        # Blank in a comparison gives blank.
        ("[a] = [b]", {"a": None, "b": None}, None),
        ("[a] <> 1", {"a": "1"}, False),
        ("[a] < [b]", {"a": "x", "b": "1"}, None),
        ("-[a]", {"a": "x"}, None),
        ("not [a]", {"a": None}, None),
        ("not ([a] = 1)", {"a": "2"}, True),
        # Logic on a value that is not true or false counts as blank.
        ('"yes" and true', {}, None),
        ('"yes" or false', {}, None),
        ("blank or false", {}, None),
        ("false or false", {}, False),
        ("true and true", {}, True),
        # & treats blank as empty text and writes numbers like text().
        ("[a] & [a]", {"a": None}, ""),
        ('1.50 & "/" & 2', {}, "1.5/2"),
        ("true & 1", {}, "true1"),
        ("6 / 4", {}, 1.5),
        ("10 - 4 - 3", {}, 3.0),
    ],
)
def test_operators(formula: str, row: dict, expected: Value) -> None:
    actual = value(formula, **row)
    assert actual == expected and type(actual) is type(expected)


@pytest.mark.parametrize(
    ("formula", "row", "expected"),
    [
        ('if(blank, "y", "n")', {}, "n"),
        ('if("true", "y", "n")', {}, "n"),
        ("isblank([a])", {"a": None}, True),
        ("isblank([a])", {"a": "x"}, False),
        ("coalesce([a], [b])", {"a": None, "b": "2"}, "2"),
        ("upper([a])", {"a": None}, None),
        ('lower("ABC")', {}, "abc"),
        ('trim("  a b  ")', {}, "a b"),
        ('len("abc")', {}, 3.0),
        ('left("abcdef", 2)', {}, "ab"),
        ('left("abc", 9)', {}, "abc"),
        ('left("abc", -1)', {}, None),
        ('right("abcdef", 2)', {}, "ef"),
        ('right("abc", 0)', {}, ""),
        ('right("abc", 2.9)', {}, "bc"),
        ('mid("abcdef", 5, 10)', {}, "ef"),
        ('mid("abcdef", 0, 1)', {}, None),
        ('contains("abc", "")', {}, True),
        ('startswith("Acme", "ac")', {}, False),
        ('endswith("Acme", "me")', {}, True),
        ('replace("a-b-c", "-", "")', {}, "abc"),
        ('replace("abc", "", "x")', {}, "abc"),
        ('padleft("7", 3, "0")', {}, "007"),
        ('padleft("7", 4, "ab")', {}, "aba7"),
        ('padleft("7", 4, "")', {}, "7"),
        ('number("007")', {}, 7.0),
        ('number("seven")', {}, None),
        ("text(2.0)", {}, "2"),
        ("text(1 / 4)", {}, "0.25"),
        ("text(blank)", {}, None),
        ("round(2.5, 0)", {}, 3.0),
        ("round(-2.5, 0)", {}, -3.0),
        ("round(2.675, 2)", {}, 2.68),
        ("round(1234, -2)", {}, 1200.0),
        ("abs(-3)", {}, 3.0),
        ('min("x", 3, blank, 2)', {}, 2.0),
        ("max(blank, blank)", {}, None),
        ('month(date("31.12.1999", "DD.MM.YYYY"))', {}, 12.0),
        ('day(date("1999-2-3", "YYYY-MM-DD"))', {}, 3.0),
        ('date("2019-02-29", "YYYY-MM-DD")', {}, None),
        ('date("2019-03-01", "yyyy-mm-dd")', {}, None),
        ('date("20190301", "YYYYMMDD")', {}, dt.date(2019, 3, 1)),
        ('year("2019/03/01")', {}, None),
        ('date("2020-01-02", "YYYY-MM-DD") < date("2020-01-03", "YYYY-MM-DD")', {}, True),
        ('date("2020-01-02", "YYYY-MM-DD") = "2020-01-02"', {}, True),
        ('text(date("1/2/2020", "MM/DD/YYYY"))', {}, "2020-01-02"),
    ],
)
def test_functions(formula: str, row: dict, expected: Value) -> None:
    actual = value(formula, **row)
    assert actual == expected and type(actual) is type(expected)


CARD = {"name": "cases.csv", "columns": ["case", "gvkey", "twin", " TWIN"]}


def test_check_formula_accepts_the_cards_columns_trimmed_and_ignoring_case() -> None:
    assert check_formula("[ CASE ] & [cases.csv].[Gvkey]", CARD) == []


@pytest.mark.parametrize(
    ("formula", "problem"),
    [
        ("[later]", "There is no column called [later] on this card."),
        ("[cases.csv].[nope]", "There is no column called [nope] on this card."),
        (
            "[firms.csv].[a]",
            "[firms.csv].[a] names another card. Bring its column over onto this card first, "
            "then write [a].",
        ),
        (
            "[twin]",
            "Two columns of this card are called [twin], so it could mean either. Rename one of "
            "them first.",
        ),
        ("launch(1)", "There is no function called launch."),
        ("left(1)", "The function left takes 2 arguments, but the formula gives it 1."),
        ("min(1)", "The function min takes at least 2 arguments, but the formula gives it 1."),
        (
            'date([case], "YYYY-MM")',
            'The date pattern "YYYY-MM" must use YYYY, MM, and DD once each, with only '
            "separators between them.",
        ),
    ],
)
def test_check_formula_names_the_problem(formula: str, problem: str) -> None:
    assert check_formula(formula, CARD) == [problem]


def test_check_formula_reports_each_problem_once() -> None:
    assert check_formula("[x] + [x] + [y]", CARD) == [
        "There is no column called [x] on this card.",
        "There is no column called [y] on this card.",
    ]


def test_names_with_brackets_round_trip_in_messages() -> None:
    assert check_formula("[a]]b]", CARD) == ["There is no column called [a]]b] on this card."]


def test_a_flat_sum_of_2000_columns_runs_end_to_end() -> None:
    header = [f"q{number}" for number in range(1, 2001)]
    total = " + ".join(f"[cases.csv].[{name}]" for name in header)
    raw = plan(
        output("f", "cases", ["q1", "f1"]),
        cards=[
            card(
                "cases",
                where("k1", " and ".join(f"[{name}] >= 0" for name in header[:400])),
                formula("f1", "total", total),
            )
        ],
    )
    outcome, _log = carry(raw, {"cases": (header, [["1"] * 2000, ["2"] * 2000, ["-1"] * 2000])})
    assert rows_of(outcome) == [("1", "2000"), ("2", "4000")]
