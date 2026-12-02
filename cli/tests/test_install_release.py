"""What apps/web/public/install.sh tells the person, run with stand-ins for its commands."""

from __future__ import annotations

import stat
import subprocess
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "apps" / "web" / "public" / "install.sh"

NEW_WINDOW = "Open a new terminal window in a folder of data files and run: crosswalk"
SAME_WINDOW = "Open a terminal in a folder of data files and run: crosswalk"


def stand_in(folder: Path, name: str, body: str = "exit 0") -> None:
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    path.write_text(f"#!/bin/sh\n{body}\n", encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


def install(home: Path, bin_folder: Path, quiet: bool = False) -> str:
    done = subprocess.run(
        ["/bin/sh", str(SCRIPT)],
        capture_output=True,
        text=True,
        check=True,
        env={
            "PATH": f"{bin_folder}:/usr/bin:/bin",
            "HOME": str(home),
            "CROSSWALK_VERSION": "9.9.9",
            **({"CROSSWALK_QUIET": "1"} if quiet else {}),
        },
    )
    return done.stdout


def test_a_first_install_that_adds_uv_asks_for_a_new_terminal(tmp_path: Path):
    home = tmp_path / "home"
    bin_folder = tmp_path / "bin"
    installed = home / ".local" / "bin"
    # Like uv's own installer: it puts uv in ~/.local/bin, which this shell does not have yet,
    # and uv tool install puts crosswalk beside it.
    stand_in(
        tmp_path / "made",
        "uv",
        '[ "$1 $2" = "tool install" ] && cp "$0" "$HOME/.local/bin/crosswalk"; exit 0',
    )
    made = tmp_path / "made" / "uv"
    stand_in(
        bin_folder,
        "curl",
        f'echo \'mkdir -p "$HOME/.local/bin" && cp {made} "$HOME/.local/bin/uv"\'',
    )
    output = install(home, bin_folder)
    assert (installed / "crosswalk").exists()
    assert NEW_WINDOW in output


def test_an_install_already_on_the_path_says_to_run_it(tmp_path: Path):
    home = tmp_path / "home"
    bin_folder = tmp_path / "bin"
    stand_in(bin_folder, "curl")
    stand_in(bin_folder, "uv")
    stand_in(bin_folder, "crosswalk")
    output = install(home, bin_folder)
    assert SAME_WINDOW in output
    assert NEW_WINDOW not in output


def test_a_quiet_install_leaves_out_the_closing_instructions(tmp_path: Path):
    home = tmp_path / "home"
    bin_folder = tmp_path / "bin"
    for name in ("curl", "uv", "crosswalk"):
        stand_in(bin_folder, name)
    output = install(home, bin_folder, quiet=True)
    assert "Done." not in output
    assert "Installing crosswalk 9.9.9..." in output
