"""A Plan as the runtime reads it, and the checks that need no data.

The shape is defined by packages/contract/src/plan.ts and its meaning by
packages/contract/PLAN.md. A plan that reaches the runtime has passed the
server's schema, so a dict of the wrong shape is reported in one sentence
rather than field by field.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from crosswalk_runtime.errors import PlanError
from crosswalk_runtime.formula import Formula, Src, column_key, parse_formula, walk

PLAN_VERSION = 1
FORMATS = ("csv", "xlsx", "dta")
_FILE_NAME = re.compile(r'[^/\\:*?"<>|\x00]+')


@dataclass(frozen=True)
class Ref:
    dataset_id: str
    column: str


@dataclass(frozen=True)
class Normalize:
    trim: bool
    strip_punctuation: bool
    case: str
    pad_zeros_to: int | None


@dataclass(frozen=True)
class Match:
    id: str
    number: int
    left: Ref
    right: Ref
    kind: str
    normalize: Normalize | None
    confirm_with: tuple[Ref, Ref] | None
    unmatched: str
    multiple: str

    @property
    def label(self) -> str:
        return f"Match {self.number}"


@dataclass(frozen=True)
class OutputColumn:
    """A column copied from a dataset, or a formula."""

    name: str
    source: Ref | Formula


@dataclass(frozen=True)
class WhereRule:
    formula: Formula


@dataclass(frozen=True)
class InDatasetRule:
    column: Ref
    listed_in: Ref
    negate: bool


@dataclass(frozen=True)
class Sort:
    column: str
    descending: bool


@dataclass(frozen=True)
class Dataset:
    id: str
    name: str
    path: str
    sheet: str | None
    format: str


@dataclass(frozen=True)
class Plan:
    main: str
    matches: tuple[Match, ...]
    columns: tuple[OutputColumn, ...]
    rows: tuple[WhereRule | InDatasetRule, ...]
    remove_duplicates: bool
    order: tuple[Sort, ...]
    file_name: str
    format: str


@dataclass(frozen=True)
class JoinStep:
    """One confirmed match as it is applied: a join, or a check when both sides are joined."""

    match: Match
    near: Ref
    far: Ref
    near_confirm: Ref | None
    far_confirm: Ref | None
    check: bool


def _ref(raw: Mapping[str, Any]) -> Ref:
    return Ref(str(raw["datasetId"]), str(raw["column"]))


def _proposed(raw: Mapping[str, Any], what: str) -> str | None:
    if raw["status"] == "confirmed":
        return None
    return f"{what} is still proposed. Accept or reject it on the canvas before running."


def _match(raw: Mapping[str, Any]) -> Match:
    normalize = raw.get("normalize")
    confirm = raw.get("confirmWith")
    return Match(
        id=str(raw["id"]),
        number=int(raw["number"]),
        left=_ref(raw["left"]),
        right=_ref(raw["right"]),
        kind=str(raw["kind"]),
        normalize=None
        if normalize is None
        else Normalize(
            trim=bool(normalize["trim"]),
            strip_punctuation=bool(normalize["stripPunctuation"]),
            case=str(normalize["case"]),
            pad_zeros_to=normalize["padZerosTo"],
        ),
        confirm_with=None if confirm is None else (_ref(confirm["left"]), _ref(confirm["right"])),
        unmatched=str(raw["unmatched"]),
        multiple=str(raw["multiple"]),
    )


def _formula(text: str, where: str) -> Formula:
    try:
        return parse_formula(text)
    except PlanError as error:
        raise PlanError(f"{where}: {error}") from None


def _column(raw: Mapping[str, Any]) -> OutputColumn:
    source = raw["source"]
    name = str(raw["name"])
    if source["kind"] == "column":
        return OutputColumn(name, _ref(source["from"]))
    return OutputColumn(name, _formula(str(source["expression"]), f'Output column "{name}"'))


def _rule(raw: Mapping[str, Any], number: int) -> WhereRule | InDatasetRule:
    if raw["kind"] == "where":
        return WhereRule(_formula(str(raw["expression"]), f"Row rule {number}"))
    return InDatasetRule(_ref(raw["column"]), _ref(raw["listedIn"]), bool(raw["negate"]))


def load_datasets(datasets: Sequence[Mapping[str, Any]]) -> dict[str, Dataset]:
    """The run's datasets, as the server sends them (RunDataset in folder.ts), by id."""
    try:
        loaded = [
            Dataset(
                id=str(raw["datasetId"]),
                name=str(raw["name"]),
                path=str(raw["path"]),
                sheet=None if raw.get("sheet") is None else str(raw["sheet"]),
                format=str(raw["format"]),
            )
            for raw in datasets
        ]
    except (KeyError, TypeError) as error:
        raise PlanError(f"A dataset of the run is not in the expected form ({error}).") from None
    return {dataset.id: dataset for dataset in loaded}


def load_plan(raw: Mapping[str, Any]) -> Plan:
    """The plan's confirmed parts. A proposed part, or a formula that does not parse, is refused."""
    try:
        return _load(raw)
    except (KeyError, TypeError, ValueError, AttributeError) as error:
        raise PlanError(f"The plan is not in the expected form ({error}).") from None


def _load(raw: Mapping[str, Any]) -> Plan:
    if raw["version"] != PLAN_VERSION:
        raise PlanError(
            f"The plan is version {raw['version']}, and this runtime reads version {PLAN_VERSION}."
        )
    output = raw["output"]
    proposed = [
        *(_proposed(match, f"Match {match['number']}") for match in raw["matches"]),
        *(_proposed(column, f'Output column "{column["name"]}"') for column in output["columns"]),
        *(
            _proposed(rule, f"Row rule {number}")
            for number, rule in enumerate(output["rows"], start=1)
        ),
    ]
    problems = [problem for problem in proposed if problem is not None]
    if output.get("proposedFile") is not None:
        # A file name the chat proposed changes nothing until it is accepted, so it cannot run.
        problems.append(
            "The new file name and format are still proposed. Accept or reject them on the "
            "canvas before running."
        )
    if output.get("proposedMainDataset") is not None:
        problems.append(
            "The main dataset is still proposed. Accept or reject it on the canvas before running."
        )
    if output.get("proposedRowUnit") is not None:
        problems.append(
            "The words for what one row is are still proposed. Accept or reject them on the "
            "canvas before running."
        )
    if problems:
        raise PlanError(*problems)
    if output["mainDatasetId"] is None:
        raise PlanError("Choose the main dataset: the one whose rows the output starts from.")
    if output["format"] not in FORMATS:
        raise PlanError(f"The output cannot be written as {output['format']}.")
    file_name = str(output["fileName"])
    if not _FILE_NAME.fullmatch(file_name) or len(file_name) > 120:
        raise PlanError('A file name cannot contain / \\ : * ? " < > |')
    return Plan(
        main=str(output["mainDatasetId"]),
        matches=tuple(sorted((_match(match) for match in raw["matches"]), key=_number)),
        columns=tuple(_column(column) for column in output["columns"]),
        rows=tuple(_rule(rule, number) for number, rule in enumerate(output["rows"], start=1)),
        remove_duplicates=bool(output["removeDuplicates"]),
        order=tuple(
            Sort(str(sort["column"]), sort["direction"] == "desc") for sort in output["order"]
        ),
        file_name=file_name,
        format=str(output["format"]),
    )


def _number(match: Match) -> int:
    return match.number


def _side_problems(match: Match, datasets: Mapping[str, Dataset]) -> list[str]:
    problems: list[str] = []
    refs = [match.left, match.right, *(match.confirm_with or ())]
    if any(ref.dataset_id not in datasets for ref in refs):
        problems.append(f"{match.label} uses a dataset that is no longer on the canvas.")
    if match.left.dataset_id == match.right.dataset_id:
        problems.append(f"{match.label} joins a dataset to itself.")
    if match.kind == "exact" and (match.normalize is not None or match.confirm_with is not None):
        problems.append(f"{match.label} is exact, so it cannot clean keys or confirm with others.")
    if match.kind == "normalized_id" and match.normalize is None:
        problems.append(f"{match.label} needs to say how its keys are cleaned.")
    if match.confirm_with is not None and (
        match.confirm_with[0].dataset_id != match.left.dataset_id
        or match.confirm_with[1].dataset_id != match.right.dataset_id
    ):
        problems.append(
            f"{match.label} confirms with columns that are not on the two datasets it joins."
        )
    return problems


def join_steps(plan: Plan, datasets: Mapping[str, Dataset]) -> tuple[list[JoinStep], list[str]]:
    """The order matches are applied in, and the datasets joined, main first.

    Joins come first, each time the lowest-numbered match with exactly one
    side joined. Then every match with both sides joined is a check, in number
    order. A match with neither side joined is left out.
    """
    if plan.main not in datasets:
        raise PlanError("The main dataset is no longer on the canvas.")
    problems = [problem for match in plan.matches for problem in _side_problems(match, datasets)]
    if problems:
        raise PlanError(*problems)
    joined = [plan.main]
    steps: list[JoinStep] = []
    waiting = list(plan.matches)
    while True:
        ready = next(
            (
                match
                for match in waiting
                if (match.left.dataset_id in joined) != (match.right.dataset_id in joined)
            ),
            None,
        )
        if ready is None:
            break
        waiting.remove(ready)
        steps.append(_step(ready, near_is_left=ready.left.dataset_id in joined, check=False))
        joined.append(steps[-1].far.dataset_id)
    for match in waiting:
        if match.left.dataset_id in joined and match.right.dataset_id in joined:
            steps.append(_step(match, near_is_left=True, check=True))
    return steps, joined


def _step(match: Match, *, near_is_left: bool, check: bool) -> JoinStep:
    confirm = match.confirm_with
    near, far = (match.left, match.right) if near_is_left else (match.right, match.left)
    near_confirm, far_confirm = (None, None) if confirm is None else confirm
    if not near_is_left:
        near_confirm, far_confirm = far_confirm, near_confirm
    return JoinStep(match, near, far, near_confirm, far_confirm, check)


def static_problems(
    plan: Plan, datasets: Mapping[str, Dataset], joined: Sequence[str]
) -> list[str]:
    """What is wrong with the plan before any file is read."""
    problems: list[str] = []
    # Joins are ordered by number and reports name each match by it, so a tie has no one meaning.
    numbers = [match.number for match in plan.matches]
    if len(set(numbers)) != len(numbers):
        problems.append("Two matches have the same number.")
    # Each match that repeats an earlier one's columns is named once, beside the first of them.
    for index, later in enumerate(plan.matches):
        first = next((match for match in plan.matches[:index] if _same_columns(match, later)), None)
        if first is not None:
            problems.append(
                f"Match {first.number} and match {later.number} join the same two columns."
            )
    if not plan.columns:
        problems.append("Add at least one column to the output.")
    names: set[str] = set()
    by_name = {dataset.name: dataset.id for dataset in datasets.values()}
    for column in plan.columns:
        key = column_key(column.name)
        if key in names:
            problems.append(f'Two output columns are called "{column.name}".')
        names.add(key)
        where = f'Output column "{column.name}"'
        if isinstance(column.source, Ref):
            problems.extend(_reach(column.source, joined, where))
        else:
            problems.extend(_formula_reach(column.source, by_name, joined, where))
    for number, rule in enumerate(plan.rows, start=1):
        where = f"Row rule {number}"
        if isinstance(rule, WhereRule):
            problems.extend(_formula_reach(rule.formula, by_name, joined, where))
        else:
            problems.extend(_reach(rule.column, joined, where))
            if rule.listed_in.dataset_id not in datasets:
                problems.append(f"{where} uses a dataset that is no longer on the canvas.")
    for sort in plan.order:
        if column_key(sort.column) not in names:
            problems.append(
                f'The output is sorted by "{sort.column}", which is not an output column.'
            )
    return problems


def _same_columns(a: Match, b: Match) -> bool:
    """Whether two matches join the same pair of columns, in either direction."""
    return (a.left, a.right) in ((b.left, b.right), (b.right, b.left))


def _reach(ref: Ref, joined: Sequence[str], where: str) -> list[str]:
    if ref.dataset_id in joined:
        return []
    return [f"{where} needs a confirmed match that connects its dataset to the main one."]


def _formula_reach(
    formula: Formula, by_name: Mapping[str, str], joined: Sequence[str], where: str
) -> list[str]:
    problems: list[str] = []
    for part in walk(formula):
        if (
            isinstance(part, Src)
            and part.dataset in by_name
            and by_name[part.dataset] not in joined
        ):
            problem = (
                f"{where} uses {part.dataset}, which needs a confirmed match that connects it "
                "to the main dataset."
            )
            if problem not in problems:
                problems.append(problem)
    return problems
