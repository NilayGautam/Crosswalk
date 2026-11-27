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


def ref(dataset: str, column: str) -> dict[str, str]:
    return {"datasetId": dataset, "column": column}


def match(
    number: int,
    left: tuple[str, str],
    right: tuple[str, str],
    *,
    kind: str = "exact",
    normalize: dict[str, Any] | None = None,
    confirm: tuple[tuple[str, str], tuple[str, str]] | None = None,
    unmatched: str = "keep",
    multiple: str = "all",
    status: str = "confirmed",
) -> dict[str, Any]:
    return {
        "id": f"m{number}",
        "status": status,
        "createdBy": "user",
        "number": number,
        "color": (number - 1) % 8,
        "left": ref(*left),
        "right": ref(*right),
        "kind": kind,
        "normalize": normalize,
        "confirmWith": None
        if confirm is None
        else {"left": ref(*confirm[0]), "right": ref(*confirm[1])},
        "note": "",
        "unmatched": unmatched,
        "multiple": multiple,
    }


def cleaning(
    *, strip: bool = True, case: str = "upper", pad: int | None = None, trim: bool = True
) -> dict[str, Any]:
    return {"trim": trim, "stripPunctuation": strip, "case": case, "padZerosTo": pad}


def column(name: str, dataset: str, source: str, *, status: str = "confirmed") -> dict[str, Any]:
    return {
        "id": f"c-{name}",
        "status": status,
        "createdBy": "user",
        "name": name,
        "source": {"kind": "column", "from": ref(dataset, source), "viaMatch": None},
    }


def formula(name: str, expression: str) -> dict[str, Any]:
    return {
        "id": f"c-{name}",
        "status": "confirmed",
        "createdBy": "ai",
        "name": name,
        "source": {"kind": "formula", "expression": expression},
    }


def where(expression: str, *, status: str = "confirmed") -> dict[str, Any]:
    return {
        "id": f"r-{expression}",
        "status": status,
        "createdBy": "user",
        "kind": "where",
        "expression": expression,
    }


def listed(
    target: tuple[str, str], listed_in: tuple[str, str], *, negate: bool = False
) -> dict[str, Any]:
    return {
        "id": f"r-{target}-{listed_in}-{negate}",
        "status": "confirmed",
        "createdBy": "user",
        "kind": "in_dataset",
        "column": ref(*target),
        "listedIn": ref(*listed_in),
        "negate": negate,
    }


def plan(
    main: str,
    columns: Sequence[dict[str, Any]],
    *,
    matches: Sequence[dict[str, Any]] = (),
    rows: Sequence[dict[str, Any]] = (),
    remove_duplicates: bool = False,
    order: Sequence[tuple[str, str]] = (),
    file_name: str = "output",
    format: str = "csv",
) -> dict[str, Any]:
    return {
        "version": 1,
        "matches": list(matches),
        "output": {
            "mainDatasetId": main,
            "rowUnit": "one row per case",
            "columns": list(columns),
            "rows": list(rows),
            "removeDuplicates": remove_duplicates,
            "order": [{"column": name, "direction": direction} for name, direction in order],
            "fileName": file_name,
            "format": format,
        },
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
    """Carry out a plan in memory on the given tables, keyed by dataset id."""
    datasets = load_datasets([dataset(dataset_id) for dataset_id in tables])
    frames = {dataset_id: frame(*table) for dataset_id, table in tables.items()}
    log = RunLog()
    outcome = carry_out(prepare(load_plan(raw_plan), datasets), lambda found: frames[found.id], log)
    return outcome, log


def rows_of(outcome: Outcome) -> list[tuple[str | None, ...]]:
    return [tuple(row) for row in outcome.frame.rows()]


def write_csv(folder: Path, name: str, header: Sequence[str], rows: Rows) -> Path:
    path = folder / name
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(header)
        writer.writerows([["" if cell is None else cell for cell in row] for row in rows])
    return path
