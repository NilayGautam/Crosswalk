"""What scripts/install-cli.sh tells the person, run with stand-ins for uv and crosswalk."""

from __future__ import annotations

import stat
import subprocess
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"


def stand_in(folder: Path, name: str) -> None:
    path = folder / name
    path.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


def a_copy_of_the_scripts(tmp_path: Path) -> Path:
    """The install script on a scratch tree, so building the page leaves the repository alone."""
    scripts = tmp_path / "repo" / "scripts"
    scripts.mkdir(parents=True)
    for name in ("install-cli.sh", "build-offline-page.sh"):
        (scripts / name).write_bytes((SCRIPTS / name).read_bytes())
    (tmp_path / "repo" / "cli" / "src" / "crosswalk_cli").mkdir(parents=True)
    return scripts / "install-cli.sh"


def pnpm_that_builds_the_page(folder: Path) -> None:
    """Stands in for `pnpm --dir ROOT ...`: leaves a built page where the real one would."""
    path = folder / "pnpm"
    path.write_text(
        '#!/bin/sh\nmkdir -p "$2/apps/web/out-offline/canvas"\n'
        'echo page > "$2/apps/web/out-offline/canvas/index.html"\n',
        encoding="utf-8",
    )
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


@pytest.mark.parametrize("found", [True, False])
def test_it_sends_the_person_to_the_command_with_no_subcommand(tmp_path: Path, found: bool):
    bin_folder = tmp_path / "bin"
    bin_folder.mkdir()
    stand_in(bin_folder, "uv")
    pnpm_that_builds_the_page(bin_folder)
    script = a_copy_of_the_scripts(tmp_path)
    if found:
        stand_in(bin_folder, "crosswalk")
    done = subprocess.run(
        ["/bin/sh", str(script)],
        capture_output=True,
        text=True,
        check=True,
        env={"PATH": f"{bin_folder}:/usr/bin:/bin", "HOME": str(tmp_path)},
    )
    assert "login" not in done.stdout
    assert "run 'crosswalk'" in done.stdout
    page = script.parents[1] / "cli" / "src" / "crosswalk_cli" / "page" / "canvas" / "index.html"
    assert page.is_file()
