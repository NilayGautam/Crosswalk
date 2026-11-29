"""`crosswalk audit`: scoring a verdict sheet filled in by hand, from the data folder.

The run is carried out by the runtime on made-up files, with a fuzzy name
match and no AI, so nothing is asked of any provider.
"""

from __future__ import annotations

import csv
import datetime as dt
import json
from pathlib import Path

import pytest
from crosswalk_runtime import run
from typer.testing import CliRunner

from crosswalk_cli import app as cli

PEOPLE = (
    "id,firm\np1,Orbital Holdings\np2,Initech Systemz\np3,Globex Corporatio\np4,Nothing Alike\n"
)
FIRMS = "name,code\nORBITAL HOLDINGS,F1\nINITECH SYSTEMS,F2\nGLOBEX CORPORATION,F3\n"


def _plan() -> dict:
    name_match = {
        "expectExact": False,
        "clean": {"case": True, "punctuation": True, "legalSuffixes": True, "spaces": True},
        "identifiers": [],
        "identifierMode": "name_no_conflict",
        "keepDecisions": "run_folder",
        "reviewed": None,
        # Only Orbital Holdings matches; Initech keeps its close name, under the similarity.
        "depth": {"fuzzy": {"on": "cleaned", "candidates": 3, "matchAt": 0.95}, "ai": None},
    }
    rule = {
        "kind": "name_match",
        "normalize": None,
        "confirmWith": None,
        "nameMatch": name_match,
        "window": None,
    }
    card = {
        "id": "people",
        "status": "confirmed",
        "createdBy": "user",
        "name": None,
        "origin": {"kind": "dataset", "datasetId": "people"},
        "steps": [
            {
                "id": "b1",
                "status": "confirmed",
                "createdBy": "user",
                "tool": "bring_over",
                "far": "firms",
                "columns": ["code"],
                "pairing": {"kind": "columns", "left": "firm", "right": "name", "rule": rule},
                "multiple": "first",
                "number": 1,
                "color": 1,
                "restored": [],
            }
        ],
    }
    firms = {
        **card,
        "id": "firms",
        "origin": {"kind": "dataset", "datasetId": "firms"},
        "steps": [],
    }
    return {
        "version": 2,
        "cards": [card, firms],
        "links": [],
        "outputs": [
            {
                "id": "out",
                "status": "confirmed",
                "createdBy": "user",
                "fileName": "people",
                "format": "csv",
                "cardId": "people",
                "columns": [
                    {
                        "id": f"out-{at}",
                        "status": "confirmed",
                        "createdBy": "user",
                        "columnId": column,
                        "name": None,
                    }
                    for at, column in enumerate(["id", "b1:0"])
                ],
                "order": [],
            }
        ],
        "marks": [],
        "runChoices": {
            "aiSteps": {},
            "audits": {"b1": {"kind": "by_hand", "judge": None, "perGroup": 5, "seed": 9}},
        },
    }


def _dataset(key: str) -> dict:
    return {
        "datasetId": key,
        "key": f"{key}.csv",
        "path": f"{key}.csv",
        "sheet": None,
        "format": "csv",
        "name": f"{key}.csv",
        "columns": [],
    }


@pytest.fixture
def ran(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    (tmp_path / "people.csv").write_text(PEOPLE, encoding="utf-8")
    (tmp_path / "firms.csv").write_text(FIRMS, encoding="utf-8")
    work = tmp_path / "crosswalk" / "panel"
    work.mkdir(parents=True)
    done = run(
        _plan(),
        [_dataset("people"), _dataset("firms")],
        tmp_path,
        work,
        dt.datetime(2026, 11, 29, 18, 0, 0),
    )
    monkeypatch.chdir(tmp_path)
    [audit] = done["audits"]
    assert audit["state"] == "waiting"
    return tmp_path / str(done["folder"]) / "audits" / str(audit["sheet"])


def _fill(sheet: Path, verdicts: list[str]) -> None:
    with sheet.open(encoding="utf-8-sig", newline="") as handle:
        rows = list(csv.DictReader(handle))
    assert len(rows) == len(verdicts)
    for row, verdict in zip(rows, verdicts, strict=True):
        row["Verdict"] = verdict
    with sheet.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def test_the_waiting_sheet_is_found_scored_and_saved(ran: Path) -> None:
    not_yet = CliRunner().invoke(cli.app, ["audit"])
    assert not_yet.exit_code == 1
    assert "no verdict yet" in not_yet.output
    _fill(ran, ["correct", "wrong"])
    done = CliRunner().invoke(cli.app, ["audit"])
    assert done.exit_code == 0, done.output
    assert "Bring over 1: accuracy" in done.output
    assert "judged by hand on 2 sampled rows" in done.output
    assert "Rule and fuzzy matches:" in done.output
    record = json.loads((ran.parent.parent / "run.json").read_text(encoding="utf-8"))
    assert record["audits"][0]["state"] == "judged"
    assert (record["audits"][0]["correct"], record["audits"][0]["wrong"]) == (1, 1)
    # Nothing is waiting any more.
    assert CliRunner().invoke(cli.app, ["audit"]).exit_code == 1


def test_a_verdict_that_does_not_read_is_named_by_its_row_and_never_quoted(ran: Path) -> None:
    strange = "Quorbly unsure-ish"
    _fill(ran, ["correct", strange])
    found = CliRunner().invoke(cli.app, ["audit", str(ran)])
    assert found.exit_code == 1
    assert "Row 3 of the sheet has a verdict Crosswalk cannot read." in found.output
    assert strange not in found.output
