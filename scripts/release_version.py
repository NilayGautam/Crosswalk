#!/usr/bin/env python3
"""Picks the version a merge to main publishes, from merged pull request titles.

The version steps from the last vX.Y.Z tag reachable from the commit, by the
largest change among the first-parent commits since that tag that touched the
download (the files below). A title with ! before the colon, or a message with
a BREAKING CHANGE: footer, is breaking; feat is a feature; anything else is a
patch. Below 1.0 a breaking change steps the middle number, so Crosswalk stays
below 1.0 until a pull request titled exactly "chore: release 1.0.0" says so.
A title of that form publishes the named version, whatever files it touched.

  release_version.py --head SHA
      Prints the version a push of SHA to main publishes, or nothing.
  release_version.py --base SHA --head SHA --title TITLE
      For a pull request: checks TITLE and prints what merging it would publish.

Only the standard library is used, so the workflows run it with any Python 3.
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from dataclasses import dataclass

# What the installer fetches: both wheels are built from these, and the release
# carries the installer itself. The command's wheel carries the offline page, so the
# web app, the contract and the build's own settings and dependencies count too.
DOWNLOAD = (
    "cli/src/",
    "runtime/src/",
    "apps/web/src/",
    "apps/web/offline/",
    "apps/web/scripts/build-offline.mjs",
    "apps/web/scripts/offline-scan.mjs",
    "apps/web/postcss.config.mjs",
    "apps/web/package.json",
    "packages/contract/src/",
    "packages/contract/package.json",
    "tsconfig.base.json",
    ".nvmrc",
    "package.json",
    "pnpm-workspace.yaml",
    "pnpm-lock.yaml",
    "scripts/build-offline-page.sh",
    "cli/pyproject.toml",
    "runtime/pyproject.toml",
    "apps/web/public/install.sh",
)

TYPES = (
    "feat",
    "fix",
    "chore",
    "test",
    "refactor",
    "docs",
    "perf",
    "build",
    "ci",
    "style",
    "revert",
)
TITLE = re.compile(r"^(?P<type>[a-z]+)(?:\([^)]+\))?(?P<bang>!)?: \S")
OVERRIDE = re.compile(r"^chore: release (\d+)\.(\d+)\.(\d+)$")
BREAKING_FOOTER = re.compile(r"^BREAKING[ -]CHANGE: ", re.MULTILINE)
# GitHub's squash merge may append the pull request's number to the subject.
PR_NUMBER = re.compile(r" \(#\d+\)$")
TAG = re.compile(r"^v(\d+)\.(\d+)\.(\d+)$")

Version = tuple[int, int, int]
PATCH, MINOR, BREAKING = 1, 2, 3


@dataclass(frozen=True)
class Merge:
    title: str
    message: str
    files: tuple[str, ...]


class ReleaseError(Exception):
    pass


def show(version: Version) -> str:
    return ".".join(str(part) for part in version)


def title_problem(title: str) -> str | None:
    match = TITLE.match(title)
    if match is None:
        return f'"{title}" is not in "type: summary" form, such as "fix: keep the header on wide tables".'
    if match["type"] not in TYPES:
        return f'"{match["type"]}" is not one of the types {", ".join(TYPES)}.'
    return None


def change_size(merge: Merge) -> int:
    match = TITLE.match(merge.title)
    if match and (match["bang"] or BREAKING_FOOTER.search(merge.message)):
        return BREAKING
    if match and match["type"] == "feat":
        return MINOR
    return PATCH


def changes_download(merge: Merge) -> bool:
    return any(path.startswith(DOWNLOAD) for path in merge.files)


def next_version(last: Version, merges: list[Merge]) -> Version | None:
    """The version after `last` for these merges, or None when nothing people download changed."""
    named = [
        tuple(int(part) for part in match.groups())
        for merge in merges
        if (match := OVERRIDE.match(merge.title))
    ]
    if named:
        chosen = max(named)
        if chosen <= last:
            raise ReleaseError(
                f"chore: release {show(chosen)} names a version not above {show(last)}."
            )
        return chosen
    sizes = [change_size(merge) for merge in merges if changes_download(merge)]
    if not sizes:
        return None
    major, minor, patch = last
    size = max(sizes)
    if size == BREAKING and major > 0:
        return (major + 1, 0, 0)
    if size >= MINOR:
        return (major, minor + 1, 0)
    return (major, minor, patch + 1)


def git(*args: str) -> str:
    return subprocess.run(["git", *args], capture_output=True, text=True, check=True).stdout


def versions_in(tags: str) -> list[Version]:
    return [
        tuple(int(part) for part in match.groups())
        for tag in tags.split()
        if (match := TAG.match(tag))
    ]


def last_release(commit: str) -> Version:
    versions = versions_in(git("tag", "--merged", commit, "--list", "v*"))
    if not versions:
        raise ReleaseError(f"No vX.Y.Z tag is reachable from {commit}.")
    return max(versions)


def title_of(message: str, parents: int) -> str:
    """A merge commit keeps the pull request title on its first body line; others in the subject."""
    lines = [line.strip() for line in message.splitlines()]
    if parents > 1:
        body = [line for line in lines[1:] if line]
        title = body[0] if body else lines[0]
    else:
        title = lines[0] if lines else ""
    return PR_NUMBER.sub("", title)


def merges_since(last: Version, head: str) -> list[Merge]:
    merges = []
    for commit in git("rev-list", "--first-parent", f"v{show(last)}..{head}").split():
        parents = len(git("rev-list", "--parents", "-n", "1", commit).split()) - 1
        message = git("log", "-1", "--format=%B", commit)
        files = git("diff", "--name-only", f"{commit}^1", commit).split()
        merges.append(Merge(title_of(message, parents), message, tuple(files)))
    return merges


def for_push(head: str) -> tuple[str | None, str]:
    """The version a push of `head` to main publishes, and a sentence saying why."""
    newer = versions_in(git("tag", "--contains", head, "--list", "v*"))
    if newer:
        return None, f"v{show(max(newer))} already contains this commit, so nothing is published."
    last = last_release(head)
    chosen = next_version(last, merges_since(last, head))
    if chosen is None:
        return (
            None,
            f"Nothing people download changed since v{show(last)}, so nothing is published.",
        )
    if git("tag", "--list", f"v{show(chosen)}").strip():
        raise ReleaseError(f"v{show(chosen)} already exists, so it is not published again.")
    return show(chosen), f"v{show(last)} steps to v{show(chosen)}."


def for_pull_request(base: str, head: str, title: str) -> tuple[str | None, str]:
    problem = title_problem(title)
    if problem:
        raise ReleaseError(f"{problem} The title decides the version its merge publishes.")
    last = last_release(base)
    files = git("diff", "--name-only", git("merge-base", base, head).strip(), head).split()
    merges = [*merges_since(last, base), Merge(title, title, tuple(files))]
    chosen = next_version(last, merges)
    if chosen is None:
        return None, "Merging this publishes no release: nothing people download changes."
    why = f"Merging this publishes v{show(chosen)}, the next version after v{show(last)}."
    return show(chosen), why


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--head", required=True)
    parser.add_argument("--base")
    parser.add_argument("--title")
    args = parser.parse_args()
    try:
        if args.base is not None:
            version, why = for_pull_request(args.base, args.head, args.title or "")
        else:
            version, why = for_push(args.head)
    except ReleaseError as error:
        print(error, file=sys.stderr)
        return 1
    print(why, file=sys.stderr)
    if output := os.environ.get("GITHUB_OUTPUT"):
        with open(output, "a", encoding="utf-8") as file:
            file.write(f"version={version or ''}\n")
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(summary, "a", encoding="utf-8") as file:
            file.write(f"{why}\n")
    if version:
        print(version)
    return 0


if __name__ == "__main__":
    sys.exit(main())
