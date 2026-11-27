"""The example Plans written by hand in the contract run on made-up data shaped like their cards."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from crosswalk_runtime import synthetic_check

EXAMPLES = Path(__file__).resolve().parents[2] / "packages" / "contract" / "examples"
CASES = sorted(EXAMPLES.glob("*.json"))


def test_there_are_three_examples() -> None:
    assert [path.name for path in CASES] == [
        "adult-sample.json",
        "cases-with-firms.json",
        "payments-by-award.json",
    ]


@pytest.mark.parametrize("path", CASES, ids=lambda path: path.stem)
def test_an_example_runs_on_made_up_rows(path: Path) -> None:
    example = json.loads(path.read_text(encoding="utf-8"))
    assert synthetic_check(example["plan"], example["datasets"]) == []
