"""The cases shared with the TypeScript parser, read from the one file both suites use."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from crosswalk_runtime import PlanError, canonical, check_formula, parse_formula
from crosswalk_runtime.evaluate import compile_formula
from crosswalk_runtime.formula import Col, Src
from crosswalk_runtime.values import Value

# The shared file lives with the contract. It is read in place, never copied,
# so a case added for one parser is a case for both.
REPO = Path(__file__).resolve().parents[2]
SHARED = REPO / "packages" / "contract" / "fixtures" / "formulas.json"
CASES = json.loads(SHARED.read_text(encoding="utf-8"))


def shown(formula: str) -> str:
    """A test id short enough to read, for the long formulas that test nesting."""
    if len(formula) <= 60:
        return formula or "(empty)"
    return f"{formula[:40]}... ({len(formula)} characters)"


def test_the_shared_cases_are_the_contract_file() -> None:
    assert SHARED.relative_to(REPO).as_posix() == "packages/contract/fixtures/formulas.json"
    assert CASES["parse"]
    assert CASES["eval"]


@pytest.mark.parametrize(
    "case",
    [case for case in CASES["parse"] if "canonical" in case],
    ids=lambda case: shown(case["formula"]),
)
def test_parse_gives_the_canonical_form(case: dict) -> None:
    assert canonical(parse_formula(case["formula"])) == case["canonical"]


@pytest.mark.parametrize(
    "case",
    [case for case in CASES["parse"] if case.get("error")],
    ids=lambda case: shown(case["formula"]),
)
def test_parse_refuses(case: dict) -> None:
    with pytest.raises(PlanError) as refused:
        parse_formula(case["formula"])
    message = str(refused.value)
    assert message.endswith(".")
    assert message[0].isupper()


@pytest.mark.parametrize("case", CASES["check"]["cases"], ids=lambda case: case["formula"])
def test_check(case: dict) -> None:
    shared = CASES["check"]
    problems = check_formula(case["formula"], shared["outputColumns"], shared["datasets"])
    assert bool(problems) is case["error"], problems
    assert all(problem.endswith(".") for problem in problems)


def evaluate(text: str, row: dict[str, str | None]) -> Value:
    keys: list[str] = []

    def resolve(ref: Col | Src) -> int:
        assert isinstance(ref, Col)
        keys.append(ref.name)
        return len(keys) - 1

    compiled = compile_formula(parse_formula(text), resolve)
    return compiled([row.get(key) for key in keys])


def same_value(actual: Value, expected: object) -> bool:
    if isinstance(expected, bool) or expected is None:
        return actual is expected
    if isinstance(expected, int | float):
        return isinstance(actual, float) and actual == expected
    return actual == expected


@pytest.mark.parametrize(
    "case",
    CASES["eval"],
    ids=lambda case: f"{case['formula']} {json.dumps(case['row'])}",
)
def test_evaluate(case: dict) -> None:
    actual = evaluate(case["formula"], case["row"])
    assert same_value(actual, case["value"]), actual
