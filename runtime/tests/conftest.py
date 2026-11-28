"""Builders for plans and synthetic datasets. Nothing here comes from a real file."""

from __future__ import annotations

import csv
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import polars as pl

from crosswalk_runtime.engine import Outcome, carry_out, prepare
from crosswalk_runtime.plan import load_datasets, load_plan
from crosswalk_runtime.table import RunLog

type Rows = Sequence[Sequence[str | None]]


BY = {"status": "confirmed", "createdBy": "user"}

NO_OPS = {
    "trim": False,
    "case": None,
    "padZerosTo": None,
    "stripPunctuation": False,
    "stripLegalSuffixes": False,
    "standardizeNames": False,
    "parseDate": None,
    "takeYear": False,
    "rename": None,
}


def cleaning(
    *, strip: bool = True, case: str = "upper", pad: int | None = None, trim: bool = True
) -> dict[str, Any]:
    return {"trim": trim, "stripPunctuation": strip, "case": case, "padZerosTo": pad}


def name_match(
    *,
    exact: bool = False,
    identifiers: Sequence[tuple[str, str]] = (),
    mode: str = "name_no_conflict",
    case: bool = True,
    punctuation: bool = True,
    suffixes: bool = True,
    spaces: bool = True,
) -> dict[str, Any]:
    return {
        "expectExact": exact,
        "clean": {
            "case": case,
            "punctuation": punctuation,
            "legalSuffixes": suffixes,
            "spaces": spaces,
        },
        "identifiers": [{"left": left, "right": right} for left, right in identifiers],
        "identifierMode": mode,
    }


def rule(
    kind: str = "exact",
    *,
    normalize: dict[str, Any] | None = None,
    confirm: tuple[str, str] | None = None,
    names: dict[str, Any] | None = None,
    window: dict[str, Any] | None = None,
) -> dict[str, Any]:
    return {
        "kind": kind,
        "normalize": normalize,
        "confirmWith": None if confirm is None else {"left": confirm[0], "right": confirm[1]},
        "nameMatch": names,
        "window": window,
    }


def window(
    left: str, right: str, before: int = 0, after: int = 0, *, ends: bool = True
) -> dict[str, Any]:
    return {
        "leftDate": left,
        "rightDate": right,
        "daysBefore": before,
        "daysAfter": after,
        "includeEnds": ends,
    }


def link(
    number: int,
    left: tuple[str, str],
    right: tuple[str, str],
    match_rule: dict[str, Any] | None = None,
    *,
    status: str = "confirmed",
) -> dict[str, Any]:
    return {
        "id": f"l{number}",
        "status": status,
        "createdBy": "user",
        "number": number,
        "color": (number - 1) % 8,
        "left": {"cardId": left[0], "columnId": left[1]},
        "right": {"cardId": right[0], "columnId": right[1]},
        "rule": match_rule or rule(),
        "note": "",
    }


def columns_pairing(left: str, right: str, match_rule: dict[str, Any] | None = None) -> dict:
    return {"kind": "columns", "left": left, "right": right, "rule": match_rule or rule()}


def through(link_id: str) -> dict[str, Any]:
    return {"kind": "link", "linkId": link_id}


def bring_settings(
    far: str,
    columns: Sequence[str],
    pairing: dict[str, Any],
    *,
    multiple: str = "first",
    number: int = 1,
) -> dict[str, Any]:
    return {
        "far": far,
        "columns": list(columns),
        "pairing": pairing,
        "multiple": multiple,
        "number": number,
        "color": (number - 1) % 8,
    }


def bring(
    step_id: str,
    far: str,
    columns: Sequence[str],
    pairing: dict[str, Any] | None = None,
    *,
    multiple: str = "first",
    restored: Sequence[str] = (),
    number: int = 1,
    status: str = "confirmed",
) -> dict[str, Any]:
    return {
        "id": step_id,
        "status": status,
        "createdBy": "user",
        "tool": "bring_over",
        **bring_settings(
            far,
            columns,
            pairing or columns_pairing("gvkey", "gvkey"),
            multiple=multiple,
            number=number,
        ),
        "restored": list(restored),
    }


def clean(step_id: str, column: str, restored: Sequence[str] = (), **ops: Any) -> dict[str, Any]:
    return {
        "id": step_id,
        **BY,
        "tool": "clean",
        "column": column,
        "ops": {**NO_OPS, **ops},
        "restored": list(restored),
    }


def formula(step_id: str, name: str, expression: str) -> dict[str, Any]:
    return {"id": step_id, **BY, "tool": "formula", "name": name, "expression": expression}


def where(step_id: str, expression: str, *, status: str = "confirmed") -> dict[str, Any]:
    return {
        "id": step_id,
        "status": status,
        "createdBy": "user",
        "tool": "keep",
        "rule": {"kind": "where", "expression": expression},
    }


def keep_in(
    step_id: str, column: str, other: tuple[str, str], *, negate: bool = False
) -> dict[str, Any]:
    return {
        "id": step_id,
        **BY,
        "tool": "keep",
        "rule": {
            "kind": "in_card",
            "column": column,
            "other": {"cardId": other[0], "columnId": other[1]},
            "negate": negate,
        },
    }


def dedupe(step_id: str, *columns: str) -> dict[str, Any]:
    return {"id": step_id, **BY, "tool": "dedupe", "columns": list(columns)}


def sample(
    step_id: str, *, rows: int | None = None, share: float | None = None, seed: int = 1
) -> dict[str, Any]:
    size = {"kind": "rows", "rows": rows} if rows is not None else {"kind": "share", "share": share}
    return {"id": step_id, **BY, "tool": "sample", "size": size, "seed": seed}


def card(card_id: str, *steps: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": card_id,
        **BY,
        "name": None,
        "origin": {"kind": "dataset", "datasetId": card_id},
        "steps": list(steps),
    }


def derived(
    card_id: str, origin: dict[str, Any], *steps: dict[str, Any], name: str | None = None
) -> dict[str, Any]:
    return {"id": card_id, **BY, "name": name or card_id, "origin": origin, "steps": list(steps)}


def start(card_id: str, after: str | None = None) -> dict[str, Any]:
    return {"cardId": card_id, "afterStep": after}


def output(
    file_id: str,
    card_id: str,
    columns: Sequence[str | tuple[str, str]],
    *,
    file_name: str | None = None,
    order: Sequence[tuple[str, str]] = (),
    format: str = "csv",
    status: str = "confirmed",
) -> dict[str, Any]:
    return {
        "id": file_id,
        "status": status,
        "createdBy": "user",
        "fileName": file_name or file_id,
        "format": format,
        "cardId": card_id,
        "columns": [
            {
                "id": f"{file_id}-{index}",
                **BY,
                "columnId": column if isinstance(column, str) else column[0],
                "name": None if isinstance(column, str) else column[1],
            }
            for index, column in enumerate(columns)
        ],
        "order": [{"columnId": column, "direction": direction} for column, direction in order],
    }


def plan(
    *outputs: dict[str, Any],
    cards: Sequence[dict[str, Any]] = (),
    links: Sequence[dict[str, Any]] = (),
    marks: Sequence[dict[str, Any]] = (),
) -> dict[str, Any]:
    return {
        "version": 2,
        "cards": list(cards),
        "links": list(links),
        "outputs": list(outputs),
        "marks": list(marks),
    }


def dataset(dataset_id: str, path: str | None = None, **extra: Any) -> dict[str, Any]:
    path = path or f"{dataset_id}.csv"
    return {
        "datasetId": dataset_id,
        "key": path,
        "path": path,
        "sheet": None,
        "format": "csv",
        "name": Path(path).name,
        **extra,
    }


def frame(header: Sequence[str], rows: Rows) -> pl.DataFrame:
    return pl.DataFrame(
        [pl.Series(name, [row[i] for row in rows], pl.String) for i, name in enumerate(header)]
    )


def carry(
    raw_plan: dict[str, Any], tables: dict[str, tuple[Sequence[str], Rows]]
) -> tuple[Outcome, RunLog]:
    """Carry out a plan in memory on the given tables, keyed by dataset id, named <id>.csv."""
    datasets = load_datasets([dataset(dataset_id) for dataset_id in tables])
    frames = {dataset_id: frame(*table) for dataset_id, table in tables.items()}
    log = RunLog()
    read: list[str] = []

    def reader(found: Any) -> pl.DataFrame:
        read.append(found.id)
        return frames[found.id]

    outcome = carry_out(prepare(load_plan(raw_plan, datasets), datasets), reader, log)
    log.write(f"(read: {', '.join(read)})")
    return outcome, log


def table(outcome: Outcome, index: int = 0) -> tuple[list[str], list[tuple[str | None, ...]]]:
    """An output file's header and rows."""
    frame_ = outcome.files[index][1]
    return list(frame_.columns), [tuple(row) for row in frame_.rows()]


def rows_of(outcome: Outcome, index: int = 0) -> list[tuple[str | None, ...]]:
    return table(outcome, index)[1]


def write_csv(folder: Path, name: str, header: Sequence[str], rows: Rows) -> Path:
    path = folder / name
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(header)
        writer.writerows([["" if cell is None else cell for cell in row] for row in rows])
    return path
