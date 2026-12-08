"""A Plan as the runtime reads it, and the checks that need no data.

The shape is defined by packages/contract/src/plan.ts and its meaning by
packages/contract/PLAN.md. A plan that reaches the runtime has passed the
server's schema, so a dict of the wrong shape is reported in one sentence
rather than field by field. Its parts are kept as the plain data they are,
read through the small helpers here.
"""

from __future__ import annotations

import re
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from crosswalk_runtime.errors import PlanError
from crosswalk_runtime.formula import Formula, parse_formula

PLAN_VERSION = 2
FORMATS = ("csv", "xlsx", "dta")
_FILE_NAME = re.compile(r'[^/\\:*?"<>|\x00]+')

type Raw = Mapping[str, Any]

STEP_LABELS = {
    "clean": "Clean",
    "formula": "Formula",
    "bring_over": "Bring over",
    "classify": "Classify",
    "extract": "Extract",
    "keep": "Keep",
    "dedupe": "Dedupe",
    "sample": "Sample",
}
ORIGIN_LABELS = {
    "split": "Split",
    "count": "Count",
    "spread": "Spread over years",
    "stack": "Stack",
    "bring_over": "Bring over",
}
# The AI matcher's prompt version: AI_MATCH_PROMPT_VERSION in plan.ts and PROMPT_VERSION
# in ai_match.py.
AI_MATCH_PROMPT_VERSION = "1"
# The version of the instructions writer: MATCH_WRITER_VERSION in plan.ts.
MATCH_WRITER_VERSION = "1"
# The lexical matching stage's version (templates/lexical.py): LEXICAL_VERSION in plan.ts.
LEXICAL_VERSION = "1"
# The prompt versions of Classify and Extract: CLASSIFY_PROMPT_VERSION and
# EXTRACT_PROMPT_VERSION in plan.ts, asked by templates/ai_rows.py.
CLASSIFY_PROMPT_VERSION = "1"
EXTRACT_PROMPT_VERSION = "1"
# The steps that ask an AI about each row of their card (AI_ROW_TOOLS in plan.ts).
AI_ROW_TOOLS = ("classify", "extract")


@dataclass(frozen=True)
class Dataset:
    id: str
    name: str
    path: str
    sheet: str | None
    format: str
    # The column names on the dataset's card, when the server sent them.
    columns: tuple[str, ...] | None = None
    # The row that holds the column names, counting from 1, or None when the
    # file has none and its columns are named by position.
    header: int | None = 1
    # Sent as confidential, which makes every column of its card confidential.
    confidential: bool = False


def header_row(raw: object) -> int | None:
    """The header row a dataset's "header" setting names (DatasetHeader in index.ts).

    Left out, the first row holds the column names. `{"row": n}` names row n,
    and `{"none": true}` says there are no column names, which gives None.
    """
    if raw is None:
        return 1
    if isinstance(raw, Mapping):
        if raw.get("none") is True and len(raw) == 1:
            return None
        row = raw.get("row")
        if isinstance(row, int) and not isinstance(row, bool) and row >= 1 and len(raw) == 1:
            return row
    raise PlanError("A dataset's header row is not in the expected form.")


@dataclass(frozen=True)
class Card:
    """A card of the plan: one a dataset starts, or a derived card. `raw` is its plain data."""

    id: str
    name: str
    origin: Raw
    steps: tuple[Raw, ...]

    @property
    def kind(self) -> str:
        return str(self.origin["kind"])

    def step_index(self, step_id: str | None) -> int | None:
        """How many steps a start after `step_id` takes: 0 for None, None for a step it lacks."""
        if step_id is None:
            return 0
        for index, step in enumerate(self.steps):
            if step["id"] == step_id:
                return index + 1
        return None

    def label(self, position: int) -> str:
        """How problems name the step at `position`, counting from 1."""
        step = self.steps[position - 1]
        return f"Step {position} on {self.name} ({STEP_LABELS[str(step['tool'])]})"

    @property
    def origin_label(self) -> str:
        return f"The {ORIGIN_LABELS[self.kind]} card {self.name}"


@dataclass(frozen=True)
class Plan:
    """The plan's cards, by id, with every dataset's card, its links, and its output files."""

    cards: dict[str, Card]
    links: dict[str, Raw]
    outputs: tuple[Raw, ...]
    raw: Raw
    # Every formula of the plan, parsed once, by its text.
    formulas: dict[str, Formula] = field(default_factory=dict)
    # Read with `defer_formulas`: each formula that does not parse, by its text, with why,
    # so it stops only what works out a step it is on.
    broken: dict[str, str] = field(default_factory=dict)

    def card(self, card_id: str) -> Card | None:
        return self.cards.get(card_id)

    def name(self, card_id: str) -> str:
        found = self.cards.get(card_id)
        return "a removed card" if found is None else found.name

    def formula(self, text: str, label: str | None = None) -> Formula:
        """The parsed formula; `label` names the step that needs it, should it not parse."""
        if text in self.broken:
            raise PlanError(self.broken[text] if label is None else f"{label}: {self.broken[text]}")
        return self.formulas[text]


def starts_of(origin: Raw) -> list[Raw]:
    """The starts a derived card is made from, as `startsOf` in plan.ts gives them."""
    kind = origin["kind"]
    if kind == "dataset":
        return []
    if kind == "stack":
        return list(origin["from"])
    return [origin["from"]]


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
                columns=None
                if raw.get("columns") is None
                else tuple(
                    str(column["name"]) if isinstance(column, Mapping) else str(column)
                    for column in raw["columns"]
                ),
                header=header_row(raw.get("header")),
                confidential=raw.get("confidential") is True,
            )
            for raw in datasets
        ]
    except (KeyError, TypeError) as error:
        raise PlanError(f"A dataset of the run is not in the expected form ({error}).") from None
    return {dataset.id: dataset for dataset in loaded}


def load_plan(
    raw: Mapping[str, Any],
    datasets: Mapping[str, Dataset],
    *,
    proposed: bool = False,
    defer_formulas: bool = False,
) -> Plan:
    """The plan read against its datasets, with every check that needs no file.

    A proposed part, a proposed file name, or a formula that does not parse
    is refused. With `proposed`, as for measuring, proposed
    parts are read as if accepted, and only the parts are read: nothing is
    refused that would only stop a run. With `defer_formulas`, as for
    drawing sample pairs, a formula that does not parse is refused only when
    a step it is on is worked out.
    """
    try:
        return _load(raw, datasets, proposed=proposed, defer_formulas=defer_formulas)
    except (KeyError, TypeError, ValueError, AttributeError) as error:
        raise PlanError(f"The plan is not in the expected form ({error}).") from None


def _parts(raw: Raw) -> Iterator[tuple[str, Raw]]:
    """Every part with a status, with how a problem names it."""
    for card in raw["cards"]:
        if card["origin"]["kind"] != "dataset":
            yield f"The card {card.get('name') or card['id']}", card
        for step in card["steps"]:
            yield f"A {STEP_LABELS.get(step['tool'], 'new')} step", step
    for link in raw["links"]:
        yield f"Link {link['number']}", link
    for file in raw["outputs"]:
        yield f"The file {file['fileName']}", file
        for column in file["columns"]:
            yield f"A column of {file['fileName']}", column
    for mark in raw["marks"]:
        yield "A confidential mark", mark


def _load(
    raw: Raw, datasets: Mapping[str, Dataset], *, proposed: bool, defer_formulas: bool
) -> Plan:
    if raw["version"] != PLAN_VERSION:
        raise PlanError(
            f"The plan is version {raw['version']}, and this runtime reads version {PLAN_VERSION}."
        )
    if not proposed:
        problems = [
            f"{what} is still proposed. Accept or reject it on the canvas before running."
            for what, part in _parts(raw)
            if part["status"] != "confirmed"
        ]
        problems.extend(
            f"The new name and format of {file['fileName']} are still proposed. Accept or "
            "reject them on the canvas before running."
            for file in raw["outputs"]
            if file.get("proposedFile") is not None
        )
        if problems:
            raise PlanError(*dict.fromkeys(problems))

    cards: dict[str, Card] = {}
    for card in raw["cards"]:
        origin = card["origin"]
        if origin["kind"] == "dataset":
            dataset = datasets.get(str(origin["datasetId"]))
            name = dataset.name if dataset is not None else card.get("name") or "a removed dataset"
        else:
            name = card.get("name") or f"{ORIGIN_LABELS[origin['kind']]} card"
        cards[str(card["id"])] = Card(str(card["id"]), str(name), origin, tuple(card["steps"]))
    for dataset in datasets.values():
        if dataset.id not in cards:
            cards[dataset.id] = Card(
                dataset.id, dataset.name, {"kind": "dataset", "datasetId": dataset.id}, ()
            )

    formulas: dict[str, Formula] = {}
    broken: dict[str, str] = {}
    for card in cards.values():
        for position, step in enumerate(card.steps, start=1):
            text = None
            if step["tool"] == "formula":
                text = str(step["expression"])
            elif step["tool"] == "keep" and step["rule"]["kind"] == "where":
                text = str(step["rule"]["expression"])
            if text is not None and text not in formulas and text not in broken:
                try:
                    formulas[text] = parse_formula(text)
                except PlanError as error:
                    if not defer_formulas:
                        raise PlanError(f"{card.label(position)}: {error}") from None
                    broken[text] = str(error)

    plan = Plan(
        cards=cards,
        links={str(link["id"]): link for link in raw["links"]},
        outputs=tuple(raw["outputs"]),
        raw=raw,
        formulas=formulas,
        broken=broken,
    )
    problems = [] if proposed else _static_problems(plan, datasets)
    if problems:
        raise PlanError(*problems)
    return plan


# The kinds of match that can ask a second pair of columns to agree too, as
# `takesSecondPair` in cards.ts says.
SECOND_PAIR_KINDS = ("exact", "normalized_id")


def rule_problems(rule: Raw, label: str) -> list[str]:
    """What is wrong with a match rule by itself, as `ruleProblems` in cards.ts says it."""
    problems: list[str] = []
    kind = rule["kind"]
    if kind == "exact" and rule.get("normalize") is not None:
        problems.append(f"{label} is exact, so it cannot clean keys.")
    if kind == "normalized_id" and rule.get("normalize") is None:
        problems.append(f"{label} needs to say how its keys are cleaned.")
    if kind not in SECOND_PAIR_KINDS and rule.get("confirmWith") is not None:
        problems.append(
            f"{label} checks a second pair of columns, "
            "which only an exact match or a cleaned ID does."
        )
    name_match = rule.get("nameMatch")
    if kind == "name_match" and name_match is None:
        problems.append(f"{label} needs its name match settings.")
    if (
        kind == "name_match"
        and name_match is not None
        and name_match["identifierMode"] == "identifiers_only"
        and not name_match["identifiers"]
    ):
        problems.append(f"{label} pairs by identifiers only, so it needs at least one identifier.")
    depth = None if kind != "name_match" or name_match is None else name_match.get("depth")
    fuzzy = None if depth is None else depth.get("fuzzy")
    if fuzzy is not None and name_match is not None:
        if name_match["identifierMode"] == "identifiers_only":
            problems.append(
                f"{label} pairs by identifiers only, so it cannot compare names for close ones."
            )
        if fuzzy.get("matchAt") is None and depth.get("ai") is None:
            problems.append(
                f"{label} finds close names for an AI step it does not have, "
                "so it needs the similarity to match at."
            )
        lexical = fuzzy.get("lexical")
        if lexical is not None and lexical.get("version") != LEXICAL_VERSION:
            problems.append(
                f"{label} scores close names in a way this version of Crosswalk does not know. "
                "Choose close names again."
            )
    ai = None if depth is None else depth.get("ai")
    if ai is not None and name_match is not None:
        if fuzzy is None:
            problems.append(
                f"{label} has an AI step, which chooses among close names, so it needs fuzzy "
                "matching to find them."
            )
        if fuzzy is not None and fuzzy.get("matchAt") is not None:
            problems.append(
                f"{label} has an AI step, which decides every row the rules left, so its fuzzy "
                "step only finds close names and takes no similarity to match at."
            )
        if ai.get("promptVersion") != AI_MATCH_PROMPT_VERSION:
            problems.append(
                f"{label} asks the AI with a prompt this version of Crosswalk does not know. "
                "Choose the AI step again."
            )
    if kind == "time_aware" and rule.get("window") is None:
        problems.append(f"{label} needs the two dates and the window between them.")
    return problems


def written_problems(link: Raw, label: str) -> list[str]:
    """What is wrong with the instructions written from a link's note, as `writtenProblems` says."""
    name_match = link["rule"].get("nameMatch")
    depth = None if name_match is None else name_match.get("depth")
    ai = None if depth is None else depth.get("ai")
    written = [] if ai is None else list((ai.get("written") or {}).values())
    problems: list[str] = []
    if any(item["note"] != link["note"] for item in written):
        problems.append(
            f"{label} has matcher instructions that were written from an earlier note. "
            "Write them again, or put the note back."
        )
    if any(item["writerVersion"] != MATCH_WRITER_VERSION for item in written):
        problems.append(
            f"{label} has matcher instructions written in a way this version of Crosswalk "
            "does not know. Write them again."
        )
    return problems


def _same_columns(a: Raw, b: Raw) -> bool:
    def side(ref: Raw) -> tuple[str, str]:
        return (str(ref["cardId"]), str(ref["columnId"]))

    return (side(a["left"]), side(a["right"])) in (
        (side(b["left"]), side(b["right"])),
        (side(b["right"]), side(b["left"])),
    )


def _static_problems(plan: Plan, datasets: Mapping[str, Dataset]) -> list[str]:
    """What is wrong with the plan before any file is read, in the words planProblems uses."""
    problems: list[str] = []

    def say(problem: str) -> None:
        if problem not in problems:
            problems.append(problem)

    links = list(plan.links.values())
    numbers = [link["number"] for link in links]
    if len(set(numbers)) != len(numbers):
        say("Two links have the same number.")
    for index, link in enumerate(links):
        first = next((earlier for earlier in links[:index] if _same_columns(earlier, link)), None)
        if first is not None:
            say(f"Link {first['number']} and link {link['number']} join the same two columns.")
        label = f"Link {link['number']}"
        if link["left"]["cardId"] == link["right"]["cardId"]:
            say(f"{label} joins a card to itself.")
        for problem in rule_problems(link["rule"], label):
            say(problem)
        for problem in written_problems(link, label):
            say(problem)
        name_match = link["rule"].get("nameMatch")
        reviewed = None if name_match is None else name_match.get("reviewed")
        if (
            link["rule"]["kind"] == "name_match"
            and reviewed is not None
            and str(reviewed["cardId"]) not in plan.cards
        ):
            say(f"{label} takes reviewed pairs from a card that is no longer on the canvas.")
    for card in plan.cards.values():
        if card.kind == "dataset" and str(card.origin["datasetId"]) not in datasets:
            say(f"The card {card.name} is made from a dataset that is no longer on the canvas.")
    if not plan.outputs:
        say("Make an output file: nothing would be written.")
    names: set[str] = set()
    for file in plan.outputs:
        label = f"The file {file['fileName']}"
        name = str(file["fileName"])
        if not _FILE_NAME.fullmatch(name) or len(name) > 120:
            say('A file name cannot contain / \\ : * ? " < > |')
        if file["format"] not in FORMATS:
            say(f"{label} cannot be written as {file['format']}.")
        if name.strip().lower() in names:
            say(f"Two files are called {name}.")
        names.add(name.strip().lower())
        if file["cardId"] is None or not file["columns"]:
            say(f"{label} has no columns yet.")
        elif file["cardId"] not in plan.cards:
            say(f"{label} is made from a card that is no longer on the canvas.")
    return problems
