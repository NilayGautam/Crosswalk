"""The offline lock and lazy AI loading: offline mode has no AI and no network anywhere."""

from __future__ import annotations

import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

from crosswalk_runtime import PlanError, estimate, run
from crosswalk_runtime.offline import offline_problems
from test_ai_match import ai_plan, folder_of
from test_run import DATASETS, NOW, full_plan, make_folder

TESTS = Path(__file__).resolve().parent


def datasets_of(folder: Path) -> list[dict]:
    return [
        {
            "datasetId": "people",
            "key": "people.csv",
            "path": "people.csv",
            "sheet": None,
            "format": "csv",
            "name": "people",
            "confidential": False,
            "columns": [{"id": c, "name": c} for c in ("id", "firm", "state")],
        },
        {
            "datasetId": "firms",
            "key": "firms.csv",
            "path": "firms.csv",
            "sheet": None,
            "format": "csv",
            "name": "firms",
            "confidential": False,
            "columns": [{"id": c, "name": c} for c in ("name", "code", "state")],
        },
    ]


def test_an_offline_estimate_and_run_reach_no_network_and_load_no_ai_client_or_library(
    tmp_path: Path,
) -> None:
    # A fresh interpreter, since another test may have loaded them in this one.
    script = textwrap.dedent(
        f"""
        import datetime as dt, sys
        from pathlib import Path
        import socket
        reached = []
        def watch(name):
            real = getattr(socket, name)
            def watched(*args, **kwargs):
                reached.append((name, str(args)[:80]))
                return real(*args, **kwargs)
            setattr(socket, name, watched)
        for name in ("getaddrinfo", "create_connection"):
            watch(name)
        real_connect = socket.socket.connect
        def connect(self, address):
            reached.append(("connect", str(address)))
            return real_connect(self, address)
        socket.socket.connect = connect
        sys.path.insert(0, {str(TESTS)!r})
        from test_run import DATASETS, NOW, full_plan, make_folder
        from crosswalk_runtime import estimate, run
        folder = make_folder(Path({str(tmp_path)!r}))
        work = folder / "crosswalk" / "canvas"
        work.mkdir(parents=True)
        estimate(full_plan(), DATASETS, folder, work, offline=True)
        run(full_plan(), DATASETS, folder, work, dt.datetime(2026, 11, 27, 14, 2, 5), offline=True)
        loaded = sorted(
            name for name in sys.modules
            if name.split(".")[0] == "anthropic"
            or name in ("crosswalk_runtime.ai.claude", "crosswalk_runtime.ai.openrouter")
        )
        print("LOADED", loaded[:5])
        print("REACHED", reached)
        """
    )
    done = subprocess.run(
        [sys.executable, "-c", script], capture_output=True, text=True, check=False
    )
    assert done.returncode == 0, done.stderr
    assert "LOADED []" in done.stdout
    assert "REACHED []" in done.stdout


@pytest.mark.parametrize("what", [estimate, run])
def test_offline_refuses_a_plan_with_an_ai_step_before_reading_anything(
    tmp_path: Path, what
) -> None:
    folder = folder_of(tmp_path)
    work = folder / "crosswalk" / "canvas"
    work.mkdir(parents=True)
    extra = {"now": NOW} if what is run else {}
    with pytest.raises(PlanError) as refused:
        what(ai_plan(by_link=False), datasets_of(folder), folder, work, offline=True, **extra)
    assert "AI steps" in str(refused.value)
    assert "choose Online" in str(refused.value)
    assert not (work / "runs").exists()


def test_an_audit_choice_kept_for_a_removed_step_does_not_stop_an_offline_run(
    tmp_path: Path,
) -> None:
    # The AI step was removed from the canvas, but the audit choice made for it was saved.
    folder = make_folder(tmp_path)
    work = folder / "crosswalk" / "canvas"
    work.mkdir(parents=True)
    plan = full_plan()
    plan["runChoices"] = {
        "aiSteps": {},
        "audits": {
            "gone": {"kind": "deep", "judge": {"provider": "anthropic", "model": "x"}, "seed": 1}
        },
    }
    assert offline_problems(plan) == []
    assert run(plan, DATASETS, folder, work, NOW, offline=True)["audits"] == []
    assert offline_problems(ai_plan(by_link=False, audit={"kind": "deep", "judge": None})) != []


def test_offline_and_online_runs_of_a_plan_without_ai_write_the_same_script(
    tmp_path: Path,
) -> None:
    saved = {}
    for mode in (True, False):
        folder = make_folder(tmp_path / ("offline" if mode else "online"))
        work = folder / "crosswalk" / "canvas"
        work.mkdir(parents=True)
        done = run(full_plan(), DATASETS, folder, work, NOW, offline=mode)
        saved[mode] = (
            (folder / str(done["folder"]) / "script.py").read_bytes(),
            (folder / str(done["folder"]) / "output.csv").read_bytes(),
            (folder / str(done["folder"]) / "firms.csv").read_bytes(),
        )
    assert saved[True] == saved[False]
