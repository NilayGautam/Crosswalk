"""The crosswalk/ folder in a data folder, where every canvas is saved."""

from __future__ import annotations

import fcntl
import json
import os
import subprocess
import sys
import threading
from pathlib import Path

import pytest
from crosswalk_runtime.outbound import TokenKey

from crosswalk_cli.runs import with_saved_marks
from crosswalk_cli.workspace import (
    CanvasFolder,
    CanvasInUse,
    Damaged,
    NotOurs,
    Workspace,
    compare,
    folder_name,
    in_use,
    read_canvas,
)

NOW = "2026-11-28T10:00:00.000Z"


def card(key: str, columns: tuple[str, ...] = ("id", "name")) -> dict:
    return {
        "key": key,
        "name": key,
        "path": key,
        "sheet": None,
        "format": "csv",
        "rowCount": 3,
        "profiledRows": 3,
        "columns": [
            {
                "name": name,
                "type": "text",
                "nullRate": 0,
                "distinctCount": 3,
                "uniqueRate": 1,
                "shape": "text, 3 characters",
            }
            for name in columns
        ],
    }


def empty_plan() -> dict:
    return {"version": 2, "cards": [], "links": [], "outputs": [], "marks": []}


def plan_with_file(file_name: str) -> dict:
    return {
        **empty_plan(),
        "outputs": [
            {
                "id": "f1",
                "status": "confirmed",
                "createdBy": "user",
                "fileName": file_name,
                "format": "csv",
                "cardId": None,
                "columns": [],
                "order": [],
            }
        ],
    }


def canvas(name: str = "Firm panel", *cards: dict) -> dict:
    return {
        "schemaVersion": 2,
        "name": name,
        "createdAt": NOW,
        "updatedAt": NOW,
        "datasets": [
            {**item, "id": f"d{index}", "x": 0, "y": 0, "confidential": False, "updatedAt": NOW}
            for index, item in enumerate(cards, start=1)
        ],
        "plan": empty_plan(),
        "revision": 0,
        "chat": [],
        "templateRequests": [],
        "cardPositions": {},
    }


def old_canvas(name: str = "Firm panel", *cards: dict) -> dict:
    """A canvas as it was saved before Canvas tools."""
    return {
        "schemaVersion": 1,
        "name": name,
        "createdAt": NOW,
        "updatedAt": NOW,
        "datasets": [
            {**item, "id": f"d{index}", "x": 0, "y": 0, "confidential": False, "updatedAt": NOW}
            for index, item in enumerate(cards, start=1)
        ],
        "plan": {
            "version": 1,
            "matches": [],
            "output": {
                "mainDatasetId": None,
                "rowUnit": "",
                "columns": [],
                "rows": [],
                "removeDuplicates": False,
                "order": [],
                "fileName": "output",
                "format": "csv",
            },
        },
        "revision": 0,
        "chat": [],
        "templateRequests": [],
    }


def test_the_folder_is_made_with_its_marker_and_one_token_key_for_every_canvas(tmp_path: Path):
    workspace = Workspace(tmp_path)
    assert not workspace.is_ours()
    first = workspace.create(canvas("One"))
    second = workspace.create(canvas("Two"))
    assert workspace.is_ours()
    key = workspace.token_key()
    assert len(key) == 32
    assert Workspace(tmp_path).token_key() == key
    assert (tmp_path / "crosswalk" / "token-key").stat().st_mode & 0o777 == 0o600
    first.release()
    second.release()


def test_the_runtime_gives_one_token_per_value_in_a_folder_and_another_in_another_folder(
    tmp_path: Path,
):
    tokens = []
    for name in ("one", "two"):
        folder = tmp_path / name
        folder.mkdir()
        workspace = Workspace(folder)
        first = workspace.create(canvas("First"))
        second = workspace.create(canvas("Second"))
        # Every canvas of the folder reads the same key, so a value gets the same token in each.
        made = [TokenKey.of_folder(folder).token("Acme Holdings") for _ in (first, second)]
        assert made[0] == made[1]
        tokens.append(made[0])
        first.release()
        second.release()
    assert tokens[0] != tokens[1]


def test_a_run_keeps_a_dataset_confidential_when_the_canvas_saved_it_so(tmp_path: Path):
    workspace = Workspace(tmp_path)
    saved = canvas("Firm panel", card("firms.csv"), card("cases.csv"))
    saved["datasets"][0]["confidential"] = True
    folder = workspace.create(saved)
    sent = [
        {"datasetId": "d1", "confidential": False},
        {"datasetId": "d2"},
        {"datasetId": "d3", "confidential": True},
    ]
    assert [item["confidential"] for item in with_saved_marks(sent, folder.path)] == [
        True,
        False,
        True,
    ]
    # A canvas folder that cannot be read changes nothing the server sent.
    assert with_saved_marks(sent, tmp_path / "gone")[2]["confidential"] is True
    folder.release()


def test_a_top_level_crosswalk_that_is_not_crosswalks_is_refused_and_left_alone(tmp_path: Path):
    (tmp_path / "crosswalk").mkdir()
    (tmp_path / "crosswalk" / "mine.csv").write_text("a\n1\n", encoding="utf-8")
    with pytest.raises(NotOurs, match="rename yours"):
        Workspace(tmp_path).check()
    with pytest.raises(NotOurs):
        Workspace(tmp_path).create(canvas())
    assert sorted(path.name for path in (tmp_path / "crosswalk").iterdir()) == ["mine.csv"]
    (tmp_path / "crosswalk" / "mine.csv").unlink()
    (tmp_path / "crosswalk").rmdir()
    (tmp_path / "crosswalk").write_text("a file", encoding="utf-8")
    with pytest.raises(NotOurs):
        Workspace(tmp_path).check()


def test_folder_names_are_safe_and_numbered_past_the_ones_taken():
    assert folder_name("Firm panel: 2010/2020", set()) == "firm-panel-2010-2020"
    assert folder_name("Études  ", set()) == "études"
    assert folder_name("///", set()) == "canvas"
    assert folder_name("Firm panel", {"Firm-Panel", "firm-panel-2"}) == "firm-panel-3"
    assert len(folder_name("x" * 200, set())) <= 60


def test_two_names_that_make_one_folder_name_get_their_own_folders(tmp_path: Path):
    workspace = Workspace(tmp_path)
    one = workspace.create(canvas("Firm panel"))
    two = workspace.create(canvas("Firm: panel"))
    assert [one.path.name, two.path.name] == ["firm-panel", "firm-panel-2"]
    # A name a canvas has already is refused, whatever its case.
    with pytest.raises(Damaged, match="just made"):
        workspace.create(canvas("FIRM PANEL"))
    one.release()
    two.release()


def test_saved_canvases_are_listed_most_recent_first_and_a_damaged_one_last(tmp_path: Path):
    workspace = Workspace(tmp_path)
    for name, updated in (("Old", "2026-11-01T00:00:00.000Z"), ("New", "2026-11-20T00:00:00.000Z")):
        made = workspace.create({**canvas(name), "updatedAt": updated})
        made.release()
    broken = tmp_path / "crosswalk" / "broken"
    broken.mkdir()
    (broken / "canvas.json").write_text('{"schemaVersion": 1, "name": "Half', encoding="utf-8")
    listed = workspace.saved()
    assert [item.name for item in listed] == ["New", "Old", "broken"]
    assert listed[2].canvas is None
    assert "not readable JSON" in str(listed[2].problem)
    assert workspace.names() == ["New", "Old"]


def test_a_canvas_that_does_not_follow_the_contract_is_never_read_or_written(tmp_path: Path):
    folder = Workspace(tmp_path).create(canvas())
    with pytest.raises(Damaged, match="datasets"):
        folder.save({**canvas(), "datasets": [{"key": "no place"}]})
    newer = {**canvas(), "schemaVersion": 3}
    (folder.path / "canvas.json").write_text(json.dumps(newer), encoding="utf-8")
    with pytest.raises(Damaged, match="newer crosswalk"):
        read_canvas(folder.path)
    folder.release()


def test_a_canvas_saved_with_typesafe_as_its_matcher_still_opens(tmp_path: Path):
    # OpenRouter replaced TypeSafe; the server reads such a choice as not made and asks again.
    folder = Workspace(tmp_path).create(canvas())
    choice = {"provider": "typesafe", "model": "jev-latest", "columns": []}
    judge = {"kind": "wide", "judge": {"provider": "typesafe", "model": "jev-latest"}, "seed": 1}
    saved = {
        **canvas(),
        "plan": {
            **empty_plan(),
            "runChoices": {"aiSteps": {"b1": choice}, "audits": {"b1": judge}},
        },
    }
    (folder.path / "canvas.json").write_text(json.dumps(saved), encoding="utf-8")
    folder.release()
    assert read_canvas(folder.path)["plan"]["runChoices"]["aiSteps"]["b1"] == choice
    with pytest.raises(Damaged, match="runChoices"):
        unknown = {**choice, "provider": "made-up"}
        folder.save(
            {**saved, "plan": {**saved["plan"], "runChoices": {"aiSteps": {"b1": unknown}}}}
        )


def test_canvas_json_is_replaced_whole_and_nothing_is_left_beside_it(tmp_path: Path):
    folder = Workspace(tmp_path).create(canvas())
    answer = folder.apply({"kind": "chat", "entries": [{"role": "user", "text": "hello"}]})
    assert answer["ok"] is True
    assert sorted(path.name for path in folder.path.iterdir()) == ["canvas.json", "canvas.lock"]
    assert read_canvas(folder.path)["chat"] == [{"role": "user", "text": "hello"}]
    folder.release()


def test_a_chat_turn_keeps_what_no_template_could_do_with_the_canvas(tmp_path: Path):
    folder = Workspace(tmp_path).create(canvas())
    request = {
        "request": "Run a regression of damages on firm size",
        "createdAt": "2026-11-29T18:00:00Z",
    }
    reply = {
        "role": "assistant",
        "text": "Crosswalk cannot run regressions yet.",
        "requested": [request["request"]],
    }
    answer = folder.apply(
        {
            "kind": "chat",
            "entries": [{"role": "user", "text": "regress damages on size"}, reply],
            "templateRequests": [request],
        }
    )
    assert answer["ok"] is True
    saved = read_canvas(folder.path)
    assert saved["templateRequests"] == [request]
    assert saved["chat"][-1] == reply
    folder.release()


def test_changes_are_saved_and_a_plan_on_an_older_revision_is_refused(tmp_path: Path):
    folder = Workspace(tmp_path).create(canvas("Firm panel", card("firms.csv")))
    plan = plan_with_file("one firm")
    saved = folder.apply({"kind": "plan", "plan": plan, "revision": 0})
    assert (saved["ok"], saved["revision"]) == (True, 1)
    assert saved["updatedAt"] != NOW
    stale = folder.apply({"kind": "plan", "plan": canvas()["plan"], "revision": 0})
    assert stale == {
        "ok": False,
        "error": "The plan was changed somewhere else first.",
        "stale": True,
    }
    moved = folder.apply({"kind": "move", "cardId": "d1", "x": 500, "y": -20})
    assert moved["ok"] is True
    # Any other card is a derived card, which keeps its own position.
    placed = folder.apply({"kind": "move", "cardId": "count-1", "x": 40, "y": 80})
    assert placed["ok"] is True
    missing = folder.apply({"kind": "move", "x": 0, "y": 0})
    assert missing["ok"] is False
    unknown = folder.apply({"kind": "rename", "name": "x"})
    assert "does not know" in unknown["error"]
    # A change that would break the file is refused, and the file stays as it was.
    broken = folder.apply({"kind": "datasets", "datasets": [{"key": "firms.csv"}]})
    assert broken["ok"] is False
    saved_now = read_canvas(folder.path)
    assert saved_now["revision"] == 1
    assert saved_now["plan"]["outputs"][0]["fileName"] == "one firm"
    assert (saved_now["datasets"][0]["x"], saved_now["datasets"][0]["y"]) == (500, -20)
    assert saved_now["cardPositions"] == {"count-1": {"x": 40, "y": 80}}
    folder.release()


def test_a_canvas_saved_before_canvas_tools_is_read_and_kept_until_a_change_is_saved(
    tmp_path: Path,
):
    made = Workspace(tmp_path).create(canvas("Firm panel", card("firms.csv")))
    made.release()
    old = old_canvas("Firm panel", card("firms.csv"))
    (made.path / "canvas.json").write_text(json.dumps(old), encoding="utf-8")
    # It is read in its old shape, as it was saved.
    assert read_canvas(made.path) == old
    [listed] = Workspace(tmp_path).saved()
    assert (listed.name, listed.problem) == ("Firm panel", None)

    folder = CanvasFolder.open(made.path)
    converted = {**canvas("Firm panel", card("firms.csv")), "revision": 1}
    folder.upgrade(converted)
    assert read_canvas(made.path) == converted
    assert json.loads((made.path / "canvas.v1.json").read_text("utf-8")) == old
    # The old file stays while nothing is saved, and goes once a change is.
    assert folder.apply({"kind": "move", "cardId": "d1", "x": 1, "y": 2})["ok"] is True
    assert not (made.path / "canvas.v1.json").exists()
    folder.release()


def test_a_converted_canvas_that_does_not_follow_the_contract_leaves_the_old_one_alone(
    tmp_path: Path,
):
    made = Workspace(tmp_path).create(canvas())
    old = old_canvas()
    (made.path / "canvas.json").write_text(json.dumps(old), encoding="utf-8")
    with pytest.raises(Damaged):
        made.upgrade({**canvas(), "cardPositions": "nowhere"})
    assert read_canvas(made.path) == old
    assert not (made.path / "canvas.v1.json").exists()
    # The old shape is read, never written.
    with pytest.raises(Damaged):
        made.save(old)
    made.release()


def test_a_canvas_is_held_by_one_command_at_a_time(tmp_path: Path):
    workspace = Workspace(tmp_path)
    made = workspace.create(canvas("One"))
    other = workspace.create(canvas("Two"))
    assert in_use(made.path)
    with pytest.raises(CanvasInUse, match="open in another crosswalk command"):
        CanvasFolder.open(made.path)
    # Another canvas of the same data folder can be open at the same time.
    assert in_use(other.path)
    made.release()
    assert not in_use(made.path)
    again = CanvasFolder.open(made.path)
    assert again.canvas["name"] == "One"
    again.release()
    other.release()


def test_a_lock_taken_on_a_file_another_command_deleted_is_taken_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    made = Workspace(tmp_path).create(canvas())
    made.release()
    real = fcntl.flock
    calls: list[int] = []

    def flock_after_a_release(handle: int, how: int) -> None:
        calls.append(handle)
        if len(calls) == 1:
            # The command that held the canvas lets go between this one's open and its lock.
            (made.path / "canvas.lock").unlink()
        real(handle, how)

    monkeypatch.setattr(fcntl, "flock", flock_after_a_release)
    first = CanvasFolder.open(made.path)
    monkeypatch.undo()
    assert len(calls) == 2
    with pytest.raises(CanvasInUse):
        CanvasFolder.open(made.path)
    first.release()


def test_a_canvas_opens_while_another_command_only_looks_at_its_lock(tmp_path: Path):
    made = Workspace(tmp_path).create(canvas())
    made.release()
    # Another command checks whether the canvas is open, holding the lock for a moment.
    looking = os.open(made.path / "canvas.lock", os.O_RDONLY | os.O_CREAT, 0o644)
    fcntl.flock(looking, fcntl.LOCK_EX | fcntl.LOCK_NB)
    done = threading.Timer(0.1, lambda: os.close(looking))
    done.start()
    try:
        opened = CanvasFolder.open(made.path)
    finally:
        done.join()
    opened.release()


def test_a_command_that_dies_lets_go_of_its_canvas(tmp_path: Path):
    made = Workspace(tmp_path).create(canvas())
    made.release()
    # Another process opens the canvas and ends without letting go of it.
    holds = (
        "import os, sys; from pathlib import Path; "
        "from crosswalk_cli.workspace import CanvasFolder; "
        "CanvasFolder.open(Path(sys.argv[1])); "
        "os._exit(0)"
    )
    # The other process looks for the package where this one found it, installed or not.
    env = {**os.environ, "PYTHONPATH": os.pathsep.join(sys.path)}
    subprocess.run([sys.executable, "-c", holds, str(made.path)], check=True, env=env)
    assert not in_use(made.path)
    CanvasFolder.open(made.path).release()


def test_files_that_changed_or_vanished_are_told_apart_from_files_left_unticked():
    saved = canvas("Panel", card("same.csv"), card("changed.csv"), card("gone.csv"))
    now = [card("same.csv"), card("changed.csv", ("id", "name", "year")), card("new.csv")]
    marks = compare(saved, now)
    assert (marks.changed, marks.missing) == (["changed.csv"], ["gone.csv"])
    assert compare(None, now).changed == []
