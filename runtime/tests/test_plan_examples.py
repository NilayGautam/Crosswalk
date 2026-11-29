"""The example Plans written by hand in the contract compile, and run on data like their cards."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from crosswalk_runtime import compile_plan, synthetic_check

EXAMPLES = Path(__file__).resolve().parents[2] / "packages" / "contract" / "examples"
CASES = sorted(EXAMPLES.glob("*.json"))


def test_there_are_three_examples() -> None:
    assert [path.name for path in CASES] == [
        "cases-with-firms.json",
        "every-tool.json",
        "firm-year-panel.json",
    ]


def run_datasets(example: dict) -> list[dict]:
    """The example's datasets as a run names them."""
    return [{**card, "datasetId": card["id"]} for card in example["datasets"]]


@pytest.mark.parametrize("path", CASES, ids=lambda path: path.stem)
def test_an_example_compiles_the_same_twice_and_runs_on_made_up_rows(path: Path) -> None:
    example = json.loads(path.read_text(encoding="utf-8"))
    datasets = run_datasets(example)
    assert compile_plan(example["plan"], datasets) == compile_plan(
        json.loads(json.dumps(example["plan"])), datasets
    )
    assert synthetic_check(example["plan"], example["datasets"]) == []
