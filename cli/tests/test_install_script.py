"""What scripts/install-cli.sh tells the person, run with stand-ins for uv and crosswalk."""

from __future__ import annotations

import stat
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "install-cli.sh"


def stand_in(folder: Path, name: str) -> None:
    path = folder / name
    path.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


@pytest.mark.parametrize("found", [True, False])
def test_it_sends_the_person_to_the_command_with_no_subcommand(tmp_path: Path, found: bool):
    bin_folder = tmp_path / "bin"
    bin_folder.mkdir()
    stand_in(bin_folder, "uv")
    if found:
        stand_in(bin_folder, "crosswalk")
    done = subprocess.run(
        ["/bin/sh", str(SCRIPT)],
        capture_output=True,
        text=True,
        check=True,
        env={"PATH": f"{bin_folder}:/usr/bin:/bin", "HOME": str(tmp_path)},
    )
    assert "login" not in done.stdout
    assert "run 'crosswalk'" in done.stdout
