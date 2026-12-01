"""Opening a sample whose cells begin like spreadsheet formulas, only in a known text editor."""

import os
import subprocess
import sys
from pathlib import Path

import pytest

from crosswalk_cli.runs import open_as_text

linux = pytest.mark.skipif(sys.platform != "linux", reason="Linux chooses by desktop entry")


class Desktop:
    """A computer whose plain text is tied to an app, and every app launch noted, not made."""

    def __init__(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
        tied_to: str,
        answer: str | None = None,
    ) -> None:
        bin_folder = tmp_path / "bin"
        bin_folder.mkdir()
        query = bin_folder / "xdg-mime"
        query.write_text(f"#!/bin/sh\n{answer or f'echo {tied_to}.desktop'}\n")
        query.chmod(0o755)
        monkeypatch.setenv("PATH", f"{bin_folder}{os.pathsep}{os.environ['PATH']}")
        self.applications = tmp_path / "share" / "applications"
        self.applications.mkdir(parents=True)
        monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "share"))
        monkeypatch.setenv("XDG_DATA_DIRS", str(tmp_path / "none"))
        self.launched: list[list[str]] = []
        self.timeout = False
        run = subprocess.run

        def note(command, *args, **kwargs):
            if command[0] in {"gio", "xdg-open", "open"}:
                self.launched.append(command)
                if self.timeout:
                    raise subprocess.TimeoutExpired(command, 1)
            return run(command, *args, **kwargs)

        monkeypatch.setattr(subprocess, "run", note)

    def install(self, name: str) -> Path:
        entry = self.applications / f"{name}.desktop"
        entry.write_text("[Desktop Entry]\nType=Application\nExec=app %f\n")
        return entry


def sample(tmp_path: Path) -> Path:
    path = tmp_path / "cases-firms-5.txt"
    path.write_text("Pair,firm_name\n1,=1+2\n")
    return path


@linux
def test_a_sample_opens_in_the_known_text_editor_plain_text_is_tied_to(tmp_path: Path, monkeypatch):
    # The captain's choice: a sample whose cells begin like formulas opens as text.
    # Pluma is last in the built-in order, so only the preference puts it first.
    desktop = Desktop(tmp_path, monkeypatch, "pluma")
    desktop.install("org.gnome.TextEditor")
    entry = desktop.install("pluma")
    assert open_as_text(sample(tmp_path))
    assert desktop.launched == [["gio", "launch", str(entry), str(sample(tmp_path))]]


@linux
@pytest.mark.parametrize("answer", ["exit 1", "printf '\\377\\376'", "sleep 5"])
def test_an_installed_editor_is_found_when_the_preference_cannot_be_read(
    tmp_path: Path, monkeypatch, answer: str
):
    # The preference is optional: no answer, an undecodable one or a late one still finds one.
    monkeypatch.setattr("crosswalk_cli.runs.OPEN_SECONDS", 0.3)
    desktop = Desktop(tmp_path, monkeypatch, "any", answer)
    entry = desktop.install("mousepad")
    assert open_as_text(sample(tmp_path))
    assert desktop.launched == [["gio", "launch", str(entry), str(sample(tmp_path))]]


@linux
def test_a_spreadsheet_tied_to_plain_text_is_never_given_a_sample(tmp_path: Path, monkeypatch):
    desktop = Desktop(tmp_path, monkeypatch, "calc")
    desktop.install("calc")
    assert not open_as_text(sample(tmp_path))
    assert desktop.launched == []


@linux
def test_a_known_editor_is_used_when_plain_text_is_tied_to_a_spreadsheet(
    tmp_path: Path, monkeypatch
):
    desktop = Desktop(tmp_path, monkeypatch, "calc")
    desktop.install("calc")
    entry = desktop.install("mousepad")
    assert open_as_text(sample(tmp_path))
    assert desktop.launched == [["gio", "launch", str(entry), str(sample(tmp_path))]]


@linux
@pytest.mark.skipif(os.geteuid() == 0, reason="root reads every folder")
def test_an_unreadable_desktop_folder_leaves_the_sample_saved_and_not_opened(
    tmp_path: Path, monkeypatch
):
    desktop = Desktop(tmp_path, monkeypatch, "org.gnome.TextEditor")
    desktop.install("org.gnome.TextEditor")
    desktop.applications.chmod(0)
    try:
        assert not open_as_text(sample(tmp_path))
    finally:
        desktop.applications.chmod(0o755)
    assert desktop.launched == []


@linux
def test_a_launch_that_cannot_be_confirmed_is_not_reported_as_opened(tmp_path: Path, monkeypatch):
    desktop = Desktop(tmp_path, monkeypatch, "org.gnome.TextEditor")
    desktop.install("org.gnome.TextEditor")
    desktop.timeout = True
    assert not open_as_text(sample(tmp_path))
    assert len(desktop.launched) == 1


def test_a_sample_opens_in_text_edit_on_a_mac(tmp_path: Path, monkeypatch):
    desktop = Desktop(tmp_path, monkeypatch, "any")
    monkeypatch.setattr(sys, "platform", "darwin")
    assert open_as_text(sample(tmp_path))
    assert desktop.launched == [["open", "-a", "TextEdit", str(sample(tmp_path))]]
    desktop.timeout = True
    assert not open_as_text(sample(tmp_path))


def test_a_sample_opens_in_notepad_on_windows(tmp_path: Path, monkeypatch):
    started: list[list[str]] = []
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(subprocess, "Popen", lambda command, *a, **k: started.append(command))
    assert open_as_text(sample(tmp_path))
    assert started == [["notepad.exe", str(sample(tmp_path))]]
