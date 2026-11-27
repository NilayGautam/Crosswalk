"""Carry out a plan on tables already in memory, step by step, as PLAN.md says."""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field

import polars as pl

from crosswalk_runtime.errors import PlanError
from crosswalk_runtime.formula import column_key, reference_problems
from crosswalk_runtime.plan import (
    Dataset,
    InDatasetRule,
    JoinStep,
    Plan,
    Ref,
    WhereRule,
    join_steps,
    static_problems,
)
from crosswalk_runtime.table import RunLog, Table
from crosswalk_runtime.templates.columns import make_columns
from crosswalk_runtime.templates.join import check, join
from crosswalk_runtime.templates.order import remove_duplicates, sort_rows
from crosswalk_runtime.templates.rows import keep_in_dataset, keep_where

type Reader = Callable[[Dataset], pl.DataFrame]


@dataclass
class Outcome:
    frame: pl.DataFrame
    matches: list[dict[str, object]]
    rows_after_rules: list[int]
    timings: dict[str, float] = field(default_factory=dict)


@dataclass(frozen=True)
class Prepared:
    """A plan checked against its datasets before any file is read."""

    plan: Plan
    datasets: dict[str, Dataset]
    steps: list[JoinStep]
    joined: list[str]

    @property
    def needed(self) -> list[str]:
        """The datasets to read: every joined one, then those only a row rule lists."""
        listed = [
            rule.listed_in.dataset_id for rule in self.plan.rows if isinstance(rule, InDatasetRule)
        ]
        return list(dict.fromkeys([*self.joined, *listed]))


def prepare(plan: Plan, datasets: dict[str, Dataset]) -> Prepared:
    """Raise PlanError for everything that is wrong before any file is read."""
    steps, joined = join_steps(plan, datasets)
    problems = static_problems(plan, datasets, joined)
    if problems:
        raise PlanError(*problems)
    return Prepared(plan, datasets, steps, joined)


class _Clock:
    def __init__(self, timings: dict[str, float]) -> None:
        self.timings = timings
        self.started = time.perf_counter()

    def lap(self, step: str) -> float:
        now = time.perf_counter()
        seconds = now - self.started
        self.timings[step] = round(self.timings.get(step, 0.0) + seconds, 6)
        self.started = now
        return seconds


def _column_problems(prepared: Prepared, frames: Mapping[str, pl.DataFrame]) -> list[str]:
    """References to columns the files do not have."""
    plan, datasets = prepared.plan, prepared.datasets
    problems: list[str] = []

    def need(ref: Ref, where: str) -> None:
        frame = frames.get(ref.dataset_id)
        if frame is not None and ref.column not in frame.columns:
            name = datasets[ref.dataset_id].name
            problems.append(f'{where} uses the column "{ref.column}", which {name} does not have.')

    for step in prepared.steps:
        for ref in (step.near, step.far, step.near_confirm, step.far_confirm):
            if ref is not None:
                need(ref, step.match.label)
    # Every dataset counts for telling names apart. One that is not read is not
    # joined, which `static_problems` has already said.
    names: dict[str, list[str] | None] = {}
    for dataset_id, dataset in datasets.items():
        frame = frames.get(dataset_id)
        columns = [] if frame is None else list(frame.columns)
        names[dataset.name] = None if dataset.name in names else columns
    for number, rule in enumerate(plan.rows, start=1):
        where = f"Row rule {number}"
        if isinstance(rule, WhereRule):
            problems.extend(f"{where}: {p}" for p in reference_problems(rule.formula, [], names))
        else:
            need(rule.column, where)
            need(rule.listed_in, where)
    for index, column in enumerate(plan.columns):
        where = f'Output column "{column.name}"'
        if isinstance(column.source, Ref):
            need(column.source, where)
        else:
            earlier = [earlier.name for earlier in plan.columns[:index]]
            problems.extend(
                f"{where}: {p}" for p in reference_problems(column.source, earlier, names)
            )
    return problems


def carry_out(prepared: Prepared, read: Reader, log: RunLog) -> Outcome:
    """Every step of the plan, from reading to sorting. Nothing is written here."""
    plan, datasets = prepared.plan, prepared.datasets
    outcome = Outcome(pl.DataFrame(), [], [])
    clock = _Clock(outcome.timings)
    names = {dataset_id: dataset.name for dataset_id, dataset in datasets.items()}

    frames: dict[str, pl.DataFrame] = {}
    for dataset_id in prepared.needed:
        frames[dataset_id] = frame = read(datasets[dataset_id])
        seconds = clock.lap("read")
        log.write(
            f"Read {names[dataset_id]}: {frame.height} rows, {frame.width} columns "
            f"({seconds:.2f} s)."
        )
    problems = _column_problems(prepared, frames)
    if problems:
        raise PlanError(*problems)

    table = Table.start(plan.main, frames[plan.main])
    log.write(f"Started from the {table.frame.height} rows of {names[plan.main]}.")
    for step in prepared.steps:
        if step.check:
            table, report = check(table, step)
            log.write(
                f"{step.match.label} checked {names[step.near.dataset_id]} against "
                f"{names[step.far.dataset_id]}: {report['matchedRows']} rows agree, "
                f"{report['unmatchedRows']} dropped."
            )
        else:
            table, report = join(table, step, frames[step.far.dataset_id], log, names)
            log.write(
                f"{step.match.label} joined {names[step.far.dataset_id]} to "
                f"{names[step.near.dataset_id]}: {report['matchedRows']} of {report['nearRows']} "
                f"rows found a partner, {report['multipleRows']} found more than one; "
                f"{table.frame.height} rows now."
            )
        outcome.matches.append(report)
    clock.lap("join")

    dataset_ids = {dataset.name: dataset_id for dataset_id, dataset in datasets.items()}
    for number, rule in enumerate(plan.rows, start=1):
        if isinstance(rule, WhereRule):
            table = keep_where(table, rule.formula, dataset_ids)
        else:
            listed = frames[rule.listed_in.dataset_id].get_column(rule.listed_in.column)
            table = keep_in_dataset(table, rule.column, listed, negate=rule.negate)
        outcome.rows_after_rules.append(table.frame.height)
        log.write(f"Row rule {number} kept {table.frame.height} rows.")
    clock.lap("rows")

    frame = make_columns(table, plan.columns, dataset_ids)
    log.write(f"Made {frame.width} output columns.")
    if plan.remove_duplicates:
        frame = remove_duplicates(frame)
        log.write(f"Removing duplicates left {frame.height} rows.")
    by_name = {column_key(name): name for name in frame.columns}
    frame = sort_rows(
        frame, [(by_name[column_key(sort.column)], sort.descending) for sort in plan.order]
    )
    if plan.order:
        log.write(f"Sorted by {', '.join(sort.column for sort in plan.order)}.")
    clock.lap("columns")
    outcome.frame = frame
    return outcome


def result(outcome: Outcome, seconds: float, output_path: str | None) -> dict[str, object]:
    """The RunResult the canvas shows (runResultSchema in folder.ts)."""
    return {
        "rows": outcome.frame.height,
        "columns": outcome.frame.width,
        "matches": outcome.matches,
        "rowsAfterRules": outcome.rows_after_rules,
        "seconds": round(seconds, 3),
        "outputPath": output_path,
    }
