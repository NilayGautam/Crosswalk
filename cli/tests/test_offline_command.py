"""The real command, offline: no outbound connection and no AI, watched from the first import.

The command runs in a fresh interpreter, so nothing another test imported counts. A stand-in page
folder is served, and its tab is played by an HTTP client: enter, approve, save a plan, estimate
it, run it, and read the files that were written. Any connection beyond this computer is refused
as well as recorded.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

PLAN = json.loads(Path(__file__).with_name("offline_plan.json").read_text())
DRIVER = Path(__file__).with_name("offline_driver.py")


def test_the_command_runs_a_plan_offline_with_no_outbound_connection_and_no_ai(
    tmp_path: Path,
) -> None:
    folder = tmp_path / "data"
    folder.mkdir()
    (folder / "people.csv").write_text("id,firm,state\n1,Acme,TX\n2,,CA\n3,Beta,NY\n")
    page = tmp_path / "page"
    (page / "canvas").mkdir(parents=True)
    (page / "canvas" / "index.html").write_text("page")
    done = subprocess.run(
        [sys.executable, str(DRIVER), str(page), json.dumps(PLAN)],
        cwd=folder,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    result = json.loads(done.stdout.split("RESULT ", 1)[1])
    assert result == {
        "estimate": "estimated",
        "estimate_error": None,
        "state": "succeeded",
        "error": None,
        "exit": 130,
        "reached": [],
        "blocked": [],
        "ai_modules": [],
    }
    [written] = folder.glob("crosswalk/*/runs/*/people-out.csv")
    assert written.read_text().splitlines() == ["id,firm,state", "1,Acme,TX", "3,Beta,NY"]
