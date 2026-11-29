"""Examples of a name match's decisions, drawn on the user's machine for them to read.

After a run, the person can ask to see some of the rows a name match
matched, some it left with no match, both, or the rows its audit judged.
Every example carries the audit's verdict on it and why, when it was
audited, read from the audit's sheet in the run's audits/ folder. The examples are drawn from
the decisions the run wrote, `decisions/<stepId>.parquet` in its folder,
with a seeded random draw, so the same seed always gives the same rows. They
are written as a CSV file in the run's `examples/` folder, and the draw is
added to run.json under `examples`. Nothing else in the run's folder
changes, so drawing examples never changes an output.

The file holds cell values, so it never leaves the machine: what may be
told to the server is the file's name and how many rows of each kind it
holds, and every PlanError here is a plain sentence that quotes no cell.
"""

from __future__ import annotations

import contextlib
import csv
import datetime as dt
import fcntl
import json
import os
import random
import re
from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import polars as pl

from crosswalk_runtime.errors import PlanError
from crosswalk_runtime.templates.fuzzy import shown

# Inside a canvas's folder, crosswalk/<canvas>/: one folder per run.
RUNS = "runs"
# Inside a run's folder: the examples drawn from it, one CSV file per draw.
EXAMPLES = "examples"
# Which examples can be asked for (EXAMPLE_KINDS in folder.ts).
MATCH = "match"
NO_MATCH = "no_match"
BOTH = "both"
# The rows the run's audit of the name match judged, with their verdicts.
AUDITED = "audited"
KINDS = (MATCH, NO_MATCH, BOTH, AUDITED)
# The most examples drawn at once (EXAMPLES_MAX in folder.ts).
MOST = 500
_RUN_NAME = re.compile(r"\d{4}-\d{2}-\d{2}-\d{6}(?:-\d+)?")

# The file's columns, as the person reads them, and the decision field each holds.
# "Row on the card" counts from 1 on the near card as it stood at the name match.
COLUMNS: tuple[tuple[str, str], ...] = (
    ("Decision", "decision"),
    ("Source", "source"),
    ("Reason", "reason"),
    ("Score", "score"),
    ("Near name", "nearValue"),
    ("Near key", "nearKey"),
    ("Partner name", "partnerValue"),
    ("Partner key", "partnerKey"),
    ("Partners", "partners"),
    ("Row on the card", "nearRow"),
    ("Closest names", "closest"),
    ("AI answer", "aiAnswer"),
    ("Confidence", "confidence"),
    ("Model", "model"),
)
# The audit's verdict on a row and why, in every file of examples, blank for a row not audited.
VERDICT = "Verdict"
VERDICT_REASON = "Why"
AUDIT_COLUMNS = (("Audit verdict", VERDICT), ("Audit reason", VERDICT_REASON))
_DECISION_WORDS = {MATCH: "match", NO_MATCH: "no match"}


@dataclass(frozen=True)
class Drawn:
    """What a draw wrote: the file, how many of each kind it holds, and the step's name."""

    path: Path
    matches: int
    no_matches: int
    seed: int
    # How the step is named to the person, such as "Bring over 2".
    label: str

    @property
    def count(self) -> int:
        return self.matches + self.no_matches


def shares(kind: str, count: int, matches: int, no_matches: int) -> tuple[int, int]:
    """How many matches and rows with no match to draw, out of those there are.

    A count larger than there are takes them all. For both, the count is
    split in half, the odd one going to the matches, and a kind with fewer
    rows than its half leaves the rest to the other kind.
    """
    if kind == MATCH:
        return min(count, matches), 0
    if kind == NO_MATCH:
        return 0, min(count, no_matches)
    want_matches = count - count // 2
    want_none = count // 2
    if matches < want_matches:
        want_none += want_matches - matches
        want_matches = matches
    if no_matches < want_none:
        want_matches = min(matches, want_matches + want_none - no_matches)
        want_none = no_matches
    return want_matches, want_none


def draw_examples(
    work: Path,
    run_folder: str,
    step_id: str,
    kind: str,
    count: int,
    seed: int,
    now: dt.datetime,
) -> Drawn:
    """Draws `count` examples of `kind` from a run's name match, writes them, and records the draw.

    `work` is the canvas's folder, crosswalk/<canvas>/, and `run_folder` the
    name of the run's folder in its runs/, such as 2026-11-27-140205.
    `step_id` is the name match's Bring over, as run.json lists its
    decisions. The file is `examples/<stepId>-<kind>-<seed>.csv` in the run's
    folder, with -2, -3, ... when that name is taken. Raises PlanError, in a
    plain sentence, when the run, its decisions, or the examples asked for
    are not there.
    """
    if kind not in KINDS:
        raise PlanError("Examples are of matches, rows with no match, both, or audited rows.")
    if not 1 <= count <= MOST:
        raise PlanError(f"Ask for between 1 and {MOST} examples.")
    if _RUN_NAME.fullmatch(run_folder) is None:
        raise PlanError("That is not the name of a run's folder.")
    folder = work.resolve() / RUNS / run_folder
    if not (folder / "run.json").is_file():
        raise PlanError(
            f"The run {run_folder} is no longer in the canvas's runs folder, so it has no examples."
        )
    with held_run(folder):
        record = read_record(folder)
        listed = listed_decisions(record, step_id)
        frame = read_decisions(folder, listed)
        label = bring_label(record.get("plan"), step_id)
        verdicts = audit_verdicts(folder, record, step_id)
        picked = _pick(frame, kind, count, seed, label, verdicts)
        stem = Path(str(listed["file"])).stem
        path = free_path(folder / EXAMPLES / f"{stem}-{kind}-{seed}.csv")
        path.parent.mkdir(exist_ok=True)
        table = readable(frame[picked.rows])
        shown_rows = frame[picked.rows].get_column("nearRow").to_list()
        table = table.with_columns(
            pl.Series(
                header,
                [verdicts.get(row, ("", ""))[at] or None for row in shown_rows],
                dtype=pl.String,
            )
            for at, (header, _) in enumerate(AUDIT_COLUMNS)
        )
        # With a byte order mark, a spreadsheet opened by double-clicking reads accents as written.
        table.write_csv(path, include_bom=True)
        examples = record.get("examples")
        record["examples"] = [
            *(examples if isinstance(examples, list) else []),
            {
                "stepId": step_id,
                "kind": kind,
                "count": len(picked.rows),
                "seed": seed,
                "file": path.relative_to(folder).as_posix(),
                "createdAt": now.isoformat(),
            },
        ]
        write_record(folder, record)
    return Drawn(path, picked.matches, picked.no_matches, seed, label)


def read_decisions(folder: Path, listed: Mapping[str, Any]) -> pl.DataFrame:
    """The decisions file run.json lists, or PlanError in a plain sentence when it is gone."""
    decisions = folder / str(listed["file"])
    if not decisions.resolve().is_relative_to(folder) or not decisions.is_file():
        raise PlanError(
            "This run's name match decisions are no longer in its folder, "
            "so there are no examples to see. Run the plan again to see some."
        )
    try:
        return pl.read_parquet(decisions)
    except Exception:
        raise PlanError(
            "This run's name match decisions could not be read, so there are no examples "
            "to see. Run the plan again to see some."
        ) from None


def readable(frame: pl.DataFrame) -> pl.DataFrame:
    """Decisions as the person reads them: the columns of COLUMNS, under their headers."""
    table = _with_candidates(frame).with_columns(
        pl.col("decision").replace(_DECISION_WORDS),
        pl.col("nearRow") + 1,
    )
    return table.select([pl.col(field).alias(header) for header, field in COLUMNS])


def read_sheet(path: Path) -> list[dict[str, str]]:
    """A sheet of examples or verdicts as its rows, each by its headers, every cell as text.

    Read with the standard library's csv, so a sheet saved again by a
    spreadsheet, with or without its byte order mark, reads the same.
    """
    with path.open(encoding="utf-8-sig", newline="") as handle:
        return [
            {str(key): "" if value is None else str(value) for key, value in row.items()}
            for row in csv.DictReader(handle)
        ]


def audit_verdicts(
    folder: Path, record: Mapping[str, Any], step_id: str
) -> dict[int, tuple[str, str]]:
    """The verdict and reason of each row the run's audit of the step judged, by its near row.

    A row the audit sampled but no verdict was given yet has a blank one.
    The verdicts are read from the audit's sheet in the run's audits/ folder,
    which is on this machine; a sheet that is gone or cannot be read gives
    the sampled rows with no verdicts.
    """
    entry = next(
        (
            item
            for item in reversed(record.get("audits") or [])
            if isinstance(item, Mapping) and item.get("stepId") == step_id
        ),
        None,
    )
    if entry is None:
        return {}
    found: dict[int, tuple[str, str]] = {}
    for rows in (entry.get("rows") or {}).values():
        for row in rows if isinstance(rows, list) else []:
            if isinstance(row, int):
                found[row] = ("", "")
    sheet = entry.get("file")
    path = folder / str(sheet) if isinstance(sheet, str) else None
    if path is None or not path.resolve().is_relative_to(folder) or not path.is_file():
        return found
    try:
        rows = read_sheet(path)
    except (OSError, UnicodeDecodeError, csv.Error):
        return found
    for item in rows:
        text = item.get("Row on the card", "").strip()
        if text.isdigit() and int(text) - 1 in found:
            found[int(text) - 1] = (
                item.get(VERDICT, "").strip(),
                item.get(VERDICT_REASON, "").strip(),
            )
    return found


def _with_candidates(frame: pl.DataFrame) -> pl.DataFrame:
    """The decisions with their score and their closest names, one a line, each with its score.

    Decisions written before fuzzy steps have neither, and show them blank.
    """
    for name, kind in (("score", pl.Float64), ("aiAnswer", pl.String)):
        if name not in frame.columns:
            frame = frame.with_columns(pl.lit(None, dtype=kind).alias(name))
    found = frame.get_column("candidates").to_list() if "candidates" in frame.columns else []
    # Numbered, so an AI answer of a candidate's number can be read against them.
    closest = [
        "\n".join(
            f"{number}. {item['farName'] or ''} ({shown(item['score'])})"
            for number, item in enumerate(items or (), start=1)
        )
        or None
        for items in found
    ] or [None] * frame.height
    return frame.with_columns(pl.Series("closest", closest, dtype=pl.String))


@dataclass(frozen=True)
class _Picked:
    rows: list[int]
    matches: int
    no_matches: int


def _pick(
    frame: pl.DataFrame,
    kind: str,
    count: int,
    seed: int,
    label: str,
    audited: Mapping[int, object],
) -> _Picked:
    """The rows of the decisions to show: the matches drawn, then the rows with no match drawn.

    Each kind is in the order of the card's rows, and the matches are drawn
    before the rows with no match, so the same seed always gives the same
    rows. Audited rows are drawn from those the run's audit judged.
    """
    decided = frame.get_column("decision").to_list()
    near_rows = frame.get_column("nearRow").to_list()
    draw = random.Random(seed)
    if kind == AUDITED:
        pool = [at for at, row in enumerate(near_rows) if row in audited]
        if not pool:
            raise PlanError(
                f"{label} was not audited in this run, so there are no audited rows to see."
            )
        rows = sorted(draw.sample(pool, min(count, len(pool))))
        matches = sum(1 for at in rows if decided[at] == MATCH)
        return _Picked(rows, matches, len(rows) - matches)
    matched = [row for row, decision in enumerate(decided) if decision == MATCH]
    unmatched = [row for row, decision in enumerate(decided) if decision == NO_MATCH]
    take_matches, take_none = shares(kind, count, len(matched), len(unmatched))
    if take_matches + take_none == 0:
        which = {
            MATCH: "matched no rows",
            NO_MATCH: "found a match for every row",
            BOTH: "decided no rows",
        }[kind]
        raise PlanError(f"{label} {which} in this run, so there are no examples of that to see.")
    first = sorted(draw.sample(matched, take_matches))
    second = sorted(draw.sample(unmatched, take_none))
    return _Picked([*first, *second], take_matches, take_none)


def read_record(folder: Path) -> dict[str, Any]:
    try:
        record = json.loads((folder / "run.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        record = None
    if not isinstance(record, dict):
        raise PlanError("This run's record, run.json, could not be read, so it has no examples.")
    return record


def listed_decisions(record: Mapping[str, Any], step_id: str) -> Mapping[str, Any]:
    """The run's listing of the step's decisions file, as run.json gives it."""
    for listed in record.get("decisions") or []:
        if (
            isinstance(listed, Mapping)
            and listed.get("stepId") == step_id
            and isinstance(listed.get("file"), str)
        ):
            return listed
    raise PlanError(
        "This run kept no decisions for that name match, so there are no examples to see. "
        "Run the plan again to see some."
    )


def bring_label(plan: object, step_id: str) -> str:
    """The step's name as the canvas shows it, such as "Bring over 2", from the run's plan.

    A Classify or Extract step is named by its tool and its column, such as
    'The Classify step "kind"'.
    """
    cards = plan.get("cards") if isinstance(plan, Mapping) else None
    for card in cards if isinstance(cards, list) else []:
        if not isinstance(card, Mapping):
            continue
        # A Bring over that made a card of its own is named by that card's origin.
        steps = [card.get("origin")] if card.get("id") == step_id else []
        steps += [step for step in card.get("steps") or [] if _has_id(step, step_id)]
        for step in steps:
            if isinstance(step, Mapping) and isinstance(step.get("number"), int):
                return f"Bring over {step['number']}"
            if isinstance(step, Mapping) and step.get("tool") in _ROW_TOOLS:
                return f'The {_ROW_TOOLS[str(step["tool"])]} step "{step.get("name")}"'
    return "The name match"


# How a Classify or Extract step is named, by its tool.
_ROW_TOOLS = {"classify": "Classify", "extract": "Extract"}


def _has_id(step: object, step_id: str) -> bool:
    return isinstance(step, Mapping) and step.get("id") == step_id


def free_path(path: Path) -> Path:
    """`path`, or the same name with -2, -3, ... when it is taken."""
    number = 1
    while True:
        found = path if number == 1 else path.with_name(f"{path.stem}-{number}{path.suffix}")
        if not found.exists():
            return found
        number += 1


def write_record(folder: Path, record: Mapping[str, Any]) -> None:
    """Writes run.json whole, so a reader never finds it half written."""
    text = json.dumps(record, indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    written = folder / "run.json.writing"
    written.write_text(text, encoding="utf-8")
    written.replace(folder / "run.json")


@contextlib.contextmanager
def held_run(folder: Path) -> Iterator[None]:
    """Holds the run's folder, so two draws at once each add theirs to run.json."""
    handle = os.open(folder, os.O_RDONLY)
    try:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield
    finally:
        os.close(handle)
