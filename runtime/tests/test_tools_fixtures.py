"""The cases for every tool shared with the contract, read from the one file both suites use."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from conftest import frame
from crosswalk_runtime import PlanError
from crosswalk_runtime.engine import carry_out, prepare
from crosswalk_runtime.plan import load_datasets, load_plan
from crosswalk_runtime.table import RunLog

REPO = Path(__file__).resolve().parents[2]
SHARED = REPO / "packages" / "contract" / "fixtures" / "tools.json"
CASES = json.loads(SHARED.read_text(encoding="utf-8"))["cases"]


def test_every_tool_but_classify_has_at_least_two_cases() -> None:
    used: dict[str, int] = {}
    for case in CASES:
        tools = {f"step:{step['tool']}" for card in case["plan"]["cards"] for step in card["steps"]}
        tools |= {f"card:{card['origin']['kind']}" for card in case["plan"]["cards"]}
        tools |= {"sort"} if any(file["order"] for file in case["plan"]["outputs"]) else set()
        for tool in tools:
            used[tool] = used.get(tool, 0) + 1
    for tool in (
        "step:clean",
        "step:formula",
        "step:bring_over",
        "step:keep",
        "step:dedupe",
        "step:sample",
        "card:split",
        "card:count",
        "card:spread",
        "card:stack",
        "sort",
    ):
        assert used.get(tool, 0) >= 2, tool
    assert "step:classify" not in used


def carry(case: dict):
    datasets = load_datasets(
        [
            {
                "datasetId": item["id"],
                "name": item["name"],
                "path": item["name"],
                "sheet": None,
                "format": "csv",
            }
            for item in case["datasets"]
        ]
    )
    frames = {item["id"]: frame(item["columns"], item["rows"]) for item in case["datasets"]}
    prepared = prepare(load_plan(case["plan"], datasets), datasets)
    return carry_out(prepared, lambda dataset: frames[dataset.id], RunLog())


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
def test_a_shared_case(case: dict) -> None:
    if "error" in case:
        with pytest.raises(PlanError) as refused:
            carry(case)
        assert case["error"] in str(refused.value)
        return
    outcome = carry(case)
    made = [
        {
            "fileName": file["fileName"],
            "columns": list(table.columns),
            "rows": [list(row) for row in table.rows()],
        }
        for file, table in outcome.files
    ]
    assert made == case["outputs"]
