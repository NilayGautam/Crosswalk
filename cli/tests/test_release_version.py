"""The version a merge to main publishes, as scripts/release_version.py picks it.

The rule is the approved plan for releasing on every merge: feat and breaking
changes step the middle number while Crosswalk stays below 1.0, anything else
that changes the download is a patch, and "chore: release X.Y.Z" names a version.
"""

from __future__ import annotations

import importlib.util
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "release_version.py"
spec = importlib.util.spec_from_file_location("release_version", SCRIPT)
release_version = importlib.util.module_from_spec(spec)
# dataclasses look the module up by name while the file runs.
sys.modules["release_version"] = release_version
spec.loader.exec_module(release_version)
Merge = release_version.Merge

# The squash merge of PR #8, which set 0.3.0 by hand.
PR_8 = "e3d80e4"
COMMAND_SOURCE = ("cli/src/crosswalk_cli/app.py",)


def test_replaying_main_from_v0_2_0_to_pr_8_gives_the_hand_picked_0_3_0():
    shallow = subprocess.run(
        ["git", "rev-parse", "--is-shallow-repository"], capture_output=True, text=True, check=True
    )
    assert shallow.stdout.strip() == "false", "The replay needs the whole history (fetch-depth: 0)."
    merges = release_version.merges_since((0, 2, 0), PR_8)
    assert [merge.title for merge in merges] == [
        "chore: release 0.3.0 with matching command and runtime versions",
        "feat: open the CLI full-screen and ask name matching as one pipeline",
        "feat: add AI matching with outbound gate, audits, and email verification",
    ]
    assert release_version.next_version((0, 2, 0), merges) == (0, 3, 0)


def test_a_fix_gives_a_patch():
    merges = [Merge("fix: keep the header on wide tables", "", COMMAND_SOURCE)]
    assert release_version.next_version((0, 3, 0), merges) == (0, 3, 1)


def test_a_breaking_change_stays_below_1_0():
    bang = [Merge("feat!: read plans saved by older versions", "", COMMAND_SOURCE)]
    footer = [
        Merge(
            "refactor: rename the plan file",
            "refactor: rename the plan file\n\nBREAKING CHANGE: plan.json is now canvas.json\n",
            COMMAND_SOURCE,
        )
    ]
    assert release_version.next_version((0, 3, 0), bang) == (0, 4, 0)
    assert release_version.next_version((0, 3, 0), footer) == (0, 4, 0)


def test_the_largest_change_among_several_merges_wins():
    merges = [
        Merge("fix: keep the header on wide tables", "", COMMAND_SOURCE),
        Merge("feat: add a picker", "", ("runtime/src/crosswalk_runtime/run.py",)),
    ]
    assert release_version.next_version((0, 3, 0), merges) == (0, 4, 0)


def test_a_hosted_server_only_merge_publishes_nothing():
    merges = [Merge("feat: add a mail template", "", ("apps/api/src/mail.ts", "README.md"))]
    assert release_version.next_version((0, 3, 0), merges) is None


def test_a_change_to_the_web_app_or_the_contract_publishes_a_release_for_the_offline_page():
    # The command's file carries the offline page, which is built from both.
    for path in ("apps/web/src/home.tsx", "packages/contract/src/plan.ts"):
        merges = [Merge("feat: add a home page", "", (path,))]
        assert release_version.next_version((0, 3, 0), merges) == (0, 4, 0)


@pytest.mark.parametrize(
    "path",
    [
        "scripts/build-offline-page.sh",
        "apps/web/postcss.config.mjs",
        "apps/web/package.json",
        "packages/contract/package.json",
        "tsconfig.base.json",
        ".nvmrc",
        "package.json",
        "pnpm-workspace.yaml",
        "pnpm-lock.yaml",
    ],
)
def test_a_change_only_to_what_the_offline_page_is_built_with_publishes_a_release(path):
    merges = [Merge("fix: update a build input", "", (path,))]
    assert release_version.next_version((0, 3, 0), merges) == (0, 3, 1)


def test_a_release_title_names_the_version_even_without_download_changes():
    merges = [Merge("chore: release 1.0.0", "", ("README.md",))]
    assert release_version.next_version((0, 3, 0), merges) == (1, 0, 0)
    with pytest.raises(release_version.ReleaseError):
        release_version.next_version((1, 0, 0), merges)


def test_a_title_not_in_type_summary_form_is_refused():
    assert release_version.title_problem("Update the picker") is not None
    assert release_version.title_problem("feature: add a picker") is not None
    assert release_version.title_problem("fix(cli): keep the header on wide tables") is None
