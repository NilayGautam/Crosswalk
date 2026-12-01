"""Opening a sample whose cells begin like spreadsheet formulas in a text editor, on Linux."""

import os
import subprocess
import sys
from pathlib import Path

import pytest

from crosswalk_cli.runs import open_as_text

pytestmark = pytest.mark.skipif(sys.platform != "linux", reason="Linux chooses by desktop entry")


def desktop(
    tmp_path: Path, monkeypatch, name: str, categories: str
) -> tuple[Path, list[list[str]]]:
    """Plain text tied to the app `name`, and every app launch, which is noted, not made."""
    bin_folder = tmp_path / "bin"
    bin_folder.mkdir()
    query = bin_folder / "xdg-mime"
    query.write_text(f"#!/bin/sh\necho {name}\n")
    query.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_folder}{os.pathsep}{os.environ['PATH']}")
    applications = tmp_path / "share" / "applications"
    applications.mkdir(parents=True)
    entry = applications / name
    entry.write_text(f"[Desktop Entry]\nType=Application\nExec=app %f\nCategories={categories}\n")
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "share"))
    launched: list[list[str]] = []
    run = subprocess.run

    def note(command, *args, **kwargs):
        if command[0] in {"gio", "xdg-open"}:
            launched.append(command)
        return run(command, *args, **kwargs)

    monkeypatch.setattr(subprocess, "run", note)
    return entry, launched


def test_a_sample_opens_in_the_text_editor_plain_text_is_tied_to(tmp_path: Path, monkeypatch):
    # The captain's choice: a sample whose cells begin like formulas opens as text.
    entry, launched = desktop(tmp_path, monkeypatch, "editor.desktop", "Utility;TextEditor;")
    sample = tmp_path / "cases-firms-5.txt"
    sample.write_text("Pair,firm_name\n1,=1+2\n")
    assert open_as_text(sample)
    assert launched == [["gio", "launch", str(entry), str(sample)]]


def test_a_sample_is_not_opened_when_plain_text_is_tied_to_a_spreadsheet(
    tmp_path: Path, monkeypatch
):
    _entry, launched = desktop(tmp_path, monkeypatch, "calc.desktop", "Office;Spreadsheet;")
    sample = tmp_path / "cases-firms-5.txt"
    sample.write_text("Pair,firm_name\n1,=1+2\n")
    assert not open_as_text(sample)
    assert launched == []
