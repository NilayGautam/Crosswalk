"""Classify and Extract: an AI step that asks about each row of one card.

Classify puts each row into one of the person's fixed categories, with
"Unsure" and "Other" when they allow them; Extract finds a field they
describe and writes it as text, a number, or a date. Both read the columns
the person chose, and each adds one column under the step's name, and, when
the step keeps its decisions in the output, each row's confidence and reason.

- The prompt is fixed and versioned (CLASSIFY_PROMPT_VERSION and
  EXTRACT_PROMPT_VERSION in plan.ts). Its only part the person writes is the
  note, which ends the instructions. `classifyPrompt` and `extractPrompt` in
  ai-steps.ts build the same text, which the step's panel shows, and
  fixtures/ai-steps.json holds the two to it.
- Each row goes alone through the outbound gate, and every row is gated
  before anything is sent. Rows that would send exactly the same thing are
  asked once, and every answer is kept in the canvas's AI cache, so a run
  asked again or resumed never pays twice.
- An answer outside the categories, a number or a date that does not read,
  or an answer that does not read at all, leaves the row blank, with the
  reason recorded: the step never invents a category or a value.
- A row whose columns are all blank is not asked, and stays blank.
- An estimate asks nothing: it counts the distinct rows a run would ask
  about and prices them from the model registry.
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

import polars as pl

from crosswalk_runtime.ai.base import Answer, Prompt, payload_text
from crosswalk_runtime.ai.cache import AnswerCache
from crosswalk_runtime.ai.decide import Counted, decide_all
from crosswalk_runtime.ai.registry import estimate_rows, registry
from crosswalk_runtime.errors import PlanError
from crosswalk_runtime.outbound import AiStep, CardRows, StepChoice, gate
from crosswalk_runtime.plan import CLASSIFY_PROMPT_VERSION, EXTRACT_PROMPT_VERSION, Raw
from crosswalk_runtime.table import State, free_name
from crosswalk_runtime.templates.ai_match import AiRun, who_chose
from crosswalk_runtime.values import ISO_DATE, decimal_text, is_number_text, number_text, read_date

# Bumped when how a row's question is put together changes, though the prompt does not
# (AI_ROW_TEMPLATE_VERSION in ai-steps.ts).
TEMPLATE_VERSION = "1"
UNSURE = "Unsure"
OTHER = "Other"
NOTE_INTRO = "The person who set up this step noted:"
_READS = "The row holds the columns this step reads, each under its name on the card."
VALUE_RULES = {
    "text": "as text, with no words of your own around it",
    "number": (
        "as a number in digits only, such as 1234.5, with no thousands separators, units, or "
        "currency signs"
    ),
    "date": "as a date written YYYY-MM-DD, such as 2019-03-01",
}

# How a row ended, in its decision.
ANSWERED = "answered"
BLANK = "blank"
NOTHING = "nothing"
# What an answer that does not read is taken as; no category or value can be it.
UNREADABLE = "\x00unreadable"

# Why a row was left blank, as its reason says.
NOTHING_TO_READ = "Every column this step reads is blank in this row, so it was not asked."
NOT_A_CATEGORY = (
    "The model answered with something that is not one of the categories, so the row is left blank."
)
NOT_READ = "The model's answer could not be read, so the row is left blank."
NOT_A_NUMBER = "The model's answer is not a number, so the row is left blank."
NOT_A_DATE = "The model's answer is not a date written YYYY-MM-DD, so the row is left blank."
NO_VALUE = "The model found no value for it in the row."
ESTIMATED = "An estimate asks nothing."

# The decisions of a Classify or Extract step, one row each, in the card's order. They
# stay on this machine: in the step cache and in decisions/<stepId>.parquet of a run.
ROW_SCHEMA: dict[str, Any] = {
    # The row on the card as the step reads it, counting from 0.
    "row": pl.Int64,
    "decision": pl.String,
    # The cells the row sends, as one text, which tells rows that send the same apart.
    "inputKey": pl.String,
    # The same cells as the person reads them: one "column: value" a line.
    "inputs": pl.String,
    # What the model answered, as it answered it.
    "answer": pl.String,
    # What the step's column holds.
    "value": pl.String,
    "confidence": pl.Float64,
    "reason": pl.String,
    "model": pl.String,
}


def _with_note(instructions: str, note: object) -> str:
    written = str(note or "").strip()
    return instructions if written == "" else f"{instructions}\n\n{NOTE_INTRO} {written}"


def choices_of(step: Raw) -> list[str]:
    """The categories a Classify step may answer: the person's, then Unsure and Other if allowed."""
    return [
        *(str(category) for category in step["categories"]),
        *([UNSURE] if step["allowUnsure"] else []),
        *([OTHER] if step["allowOther"] else []),
    ]


def classify_prompt(step: Raw) -> Prompt:
    """The fixed prompt of a Classify step, as `classifyPrompt` in ai-steps.ts builds it."""
    parts = [
        _READS,
        "Choose the one category, of those listed, that fits the row best, reading every column "
        "it holds.",
    ]
    if step["allowUnsure"]:
        parts.append(f"Answer {UNSURE} when the row does not show enough to tell.")
    if step["allowOther"]:
        parts.append(f"Answer {OTHER} when the row fits none of the categories.")
    if not step["allowUnsure"] and not step["allowOther"]:
        parts.append(
            "Choose the closest category even when none fits well, and say so in your reason."
        )
    parts.append("Never answer with a category that is not listed.")
    choices = {
        str(category): f'The row belongs in the category "{category}".'
        for category in step["categories"]
    }
    if step["allowUnsure"]:
        choices[UNSURE] = "The row does not show enough to tell."
    if step["allowOther"]:
        choices[OTHER] = "The row fits none of the categories."
    return Prompt(
        question="category",
        task="Put the row into the one category that fits it best.",
        instructions=_with_note(" ".join(parts), step.get("note")),
        choices=choices,
        prompt_version=CLASSIFY_PROMPT_VERSION,
        template_version=TEMPLATE_VERSION,
    )


def extract_prompt(step: Raw) -> Prompt:
    """The fixed prompt of an Extract step, as `extractPrompt` in ai-steps.ts builds it."""
    field = str(step["field"]).strip()
    ends = "" if re.search(r"[.!?]$", field) else "."
    instructions = " ".join(
        [
            _READS,
            f"Write the field as the row gives it, {VALUE_RULES[str(step['valueType'])]}.",
            "Leave the answer empty when the row does not hold the field, and never guess a value "
            "the row does not show.",
        ]
    )
    return Prompt(
        question="value",
        task=f"Find one field in the row: {field}{ends}",
        instructions=_with_note(instructions, step.get("note")),
        choices={},
        prompt_version=EXTRACT_PROMPT_VERSION,
        template_version=TEMPLATE_VERSION,
        answer="text",
    )


def step_prompt(step: Raw) -> Prompt:
    return classify_prompt(step) if step["tool"] == "classify" else extract_prompt(step)


def made_columns(step: Raw) -> list[tuple[str, str, str]]:
    """The columns the step makes, as (id suffix, name asked for, type), as `madeColumns` does."""
    name = str(step["name"])
    main = (
        ("category", name, "text")
        if step["tool"] == "classify"
        else ("value", name, str(step["valueType"]))
    )
    if step.get("keepDecisions") != "output":
        return [main]
    return [
        main,
        ("confidence", f"{name} confidence", "number"),
        ("reason", f"{name} reason", "text"),
    ]


def step_problems(step: Raw, label: str, live_names: Sequence[str]) -> list[str]:
    """What is wrong with a Classify or Extract step itself, as `askRows` in cards.ts says it."""
    problems: list[str] = []
    known = CLASSIFY_PROMPT_VERSION if step["tool"] == "classify" else EXTRACT_PROMPT_VERSION
    if step.get("promptVersion") != known:
        problems.append(
            f"{label} asks the AI with a prompt this version of Crosswalk does not know. "
            "Make the step again."
        )
    if step["tool"] == "classify":
        seen: set[str] = set()
        for category in choices_of(step):
            if category.strip().lower() in seen:
                problems.append(f'{label} offers the category "{category}" twice.')
            seen.add(category.strip().lower())
        if any(str(category).strip() == "" for category in step["categories"]):
            problems.append(f"{label} has a category with no name.")
    elif str(step["field"]).strip() == "":
        problems.append(f"{label} needs to say what field it finds in each row.")
    name = str(step["name"])
    if any(item.strip().lower() == name.strip().lower() for item in live_names):
        problems.append(f'{label} makes a column called "{name}", which the card already has.')
    return problems


_GROUPED = re.compile(r"[+-]?[0-9]{1,3}(?:,[0-9]{3})+(?:\.[0-9]+)?")


def read_number_answer(text: str) -> str | None:
    """A number the model wrote, in plain digits, as the output writes numbers, or None.

    Thousands separators in their usual places are taken, and nothing else
    but a plain decimal: no units, no currency signs, no words.
    """
    found = text.strip()
    if _GROUPED.fullmatch(found):
        found = found.replace(",", "")
    if not is_number_text(found):
        return None
    return decimal_text(Decimal(found))


def read_date_answer(text: str) -> str | None:
    """A date the model wrote as YYYY-MM-DD, written back the same way, or None."""
    found = read_date(text.strip(), ISO_DATE)
    return None if found is None else found.isoformat()


@dataclass(frozen=True)
class Settled:
    """What one row's answer gives the step's column, and why."""

    decision: str
    value: str | None
    confidence: float | None
    reason: str


def settle(step: Raw, answer: Answer, who: str) -> Settled:
    """The column's value for one answer, or a blank with the reason, never an invented one."""
    reason = " ".join((answer.reason or "").split()) or None
    if answer.choice == UNREADABLE:
        return Settled(BLANK, None, None, NOT_READ)
    if step["tool"] == "classify":
        offered = choices_of(step)
        found = next((category for category in offered if category == answer.choice), None)
        if found is None:
            # A model may change the case or the spaces of a category; it is still that one.
            wanted = " ".join(answer.choice.split()).lower()
            found = next(
                (category for category in offered if " ".join(category.split()).lower() == wanted),
                None,
            )
        if found is None:
            return Settled(BLANK, None, None, NOT_A_CATEGORY)
        return Settled(ANSWERED, found, answer.confidence, reason or f"{who} chose {found}.")
    written = answer.choice.strip()
    if written == "":
        return Settled(BLANK, None, answer.confidence, reason or NO_VALUE)
    kind = str(step["valueType"])
    if kind == "number":
        number = read_number_answer(written)
        if number is None:
            return Settled(BLANK, None, None, NOT_A_NUMBER)
        return Settled(ANSWERED, number, answer.confidence, reason or f"{who} found {number}.")
    if kind == "date":
        date = read_date_answer(written)
        if date is None:
            return Settled(BLANK, None, None, NOT_A_DATE)
        return Settled(ANSWERED, date, answer.confidence, reason or f"{who} found {date}.")
    return Settled(ANSWERED, written, answer.confidence, reason or f"{who} found it.")


def _report(
    step: Raw, card_id: str, choice: StepChoice | None, questions: int, rows: int, nothing: int
) -> dict[str, Any]:
    """aiStepReportSchema in folder.ts: counts and money only, never a value."""
    return {
        "stepId": str(step["id"]),
        "cardId": card_id,
        "tool": str(step["tool"]),
        "provider": None if choice is None else choice.provider,
        "model": None if choice is None else choice.model,
        "questions": questions,
        "asked": 0,
        "cached": 0,
        "inputTokens": 0,
        "outputTokens": 0,
        "cost": None,
        "estimated": True,
        "rows": rows,
        "answered": 0,
        "blank": 0,
        "nothing": nothing,
    }


def _frame(rows: Sequence[Mapping[str, Any]]) -> pl.DataFrame:
    return pl.DataFrame(
        {name: [row[name] for row in rows] for name in ROW_SCHEMA}, schema=ROW_SCHEMA
    )


@dataclass(frozen=True)
class RowColumns:
    """Where a Classify or Extract step reads: its card, and the ids of the columns it sends."""

    card: CardRows
    columns: tuple[str, ...]


def decide_rows(
    step: Raw,
    ai_step: AiStep,
    card_id: str,
    read: RowColumns,
    choices: Mapping[str, StepChoice],
    ai: AiRun | None,
) -> tuple[pl.DataFrame, dict[str, Any]]:
    """Each row's decision, and the step's report; with no `ai`, an estimate that asks nothing.

    Every row with something to read is gated before anything is sent, and
    rows that send the same thing are asked once.
    """
    state = read.card.state
    cells = [state.values(column) for column in read.columns]
    names = [state.names[column] for column in read.columns]
    inputs = [tuple(column[row] for column in cells) for row in range(state.height)]
    empty = [all(cell is None or cell.strip() == "" for cell in found) for found in inputs]
    asked_rows = [row for row in range(state.height) if not empty[row]]
    keys = [json.dumps(list(found), ensure_ascii=False) for found in inputs]
    shown = [
        "\n".join(
            f"{name}: {'' if cell is None else cell}"
            for name, cell in zip(names, found, strict=True)
        )
        for found in inputs
    ]
    choice = choices.get(ai_step.step_id)
    categories = len(choices_of(step)) if step["tool"] == "classify" else 0

    def decided(row: int, settled: Settled | None, answer: Answer | None) -> dict[str, Any]:
        if settled is None:
            settled = Settled(
                NOTHING if empty[row] else BLANK,
                None,
                None,
                NOTHING_TO_READ if empty[row] else ESTIMATED,
            )
        return {
            "row": row,
            "decision": settled.decision,
            "inputKey": keys[row],
            "inputs": shown[row],
            "answer": None if answer is None or answer.choice == UNREADABLE else answer.choice,
            "value": settled.value,
            "confidence": settled.confidence,
            "reason": settled.reason,
            "model": None if answer is None else answer.model,
        }

    nothing = state.height - len(asked_rows)
    if ai is None:
        distinct = len({keys[row] for row in asked_rows})
        report = _report(step, card_id, choice, distinct, len(asked_rows), nothing)
        found = (
            None
            if choice is None or choice.provider is None or choice.model is None
            else registry().find(choice.provider, choice.model)
        )
        if found is not None:
            priced = estimate_rows(found, distinct, len(read.columns), categories)
            report.update(
                inputTokens=priced.input_tokens, outputTokens=priced.output_tokens, cost=priced.cost
            )
        return _frame([decided(row, None, None) for row in range(state.height)]), report

    token_key = ai.token_key()
    # The whole set is gated first, so nothing is sent unless every row may be.
    gate(ai_step, read.columns, read.card, asked_rows, choices, token_key)
    assert choice is not None and choice.provider is not None and choice.model is not None
    model = registry().find(choice.provider, choice.model)
    if ai_step.reads_text and model is not None and not model.writes_text:
        raise PlanError(
            f"{ai_step.label} finds a field in each row, which {model.name} cannot do: it only "
            "chooses among answers it is offered. Choose a model that writes its answer."
        )
    prompt = step_prompt(step)
    payloads = [
        gate(ai_step, read.columns, read.card, [row], choices, token_key) for row in asked_rows
    ]
    texts = [payload_text(prompt, payload) for payload in payloads]
    first: dict[str, int] = {}
    for at, text in enumerate(texts):
        first.setdefault(text, at)
    counted = Counted(ai.clients(choice.provider, choice.model, ai.keys), UNREADABLE)
    cache = AnswerCache(ai.work, choice.provider, choice.model)
    try:
        answers = list(decide_all(counted, prompt, [payloads[at] for at in first.values()], cache))
    finally:
        counted.close()
    by_text = dict(zip(first, answers, strict=True))
    who = who_chose(choice.provider, choice.model)
    rows: list[dict[str, Any]] = []
    asked_at = {row: at for at, row in enumerate(asked_rows)}
    for row in range(state.height):
        if row not in asked_at:
            rows.append(decided(row, None, None))
            continue
        answer = by_text[texts[asked_at[row]]]
        rows.append(decided(row, settle(step, answer, who), answer))
    report = _report(step, card_id, choice, len(first), len(asked_rows), nothing)
    report.update(
        estimated=False,
        asked=counted.asked,
        cached=len(first) - counted.asked,
        inputTokens=counted.input_tokens,
        outputTokens=counted.output_tokens,
        cost=None
        if model is None
        else model.cost(counted.input_tokens, counted.output_tokens, counted.asked),
        answered=sum(1 for item in rows if item["decision"] == ANSWERED),
        blank=sum(1 for item in rows if item["decision"] == BLANK),
    )
    return _frame(rows), report


def add_columns(state: State, step: Raw, decisions: pl.DataFrame) -> State:
    """The card with the step's columns added last: the value, then its confidence and reason."""
    values = {
        "category": decisions.get_column("value").to_list(),
        "value": decisions.get_column("value").to_list(),
        "confidence": [
            None if confidence is None else number_text(round(float(confidence), 4))
            for confidence in decisions.get_column("confidence").to_list()
        ],
        "reason": decisions.get_column("reason").to_list(),
    }
    frame = state.frame
    names = dict(state.names)
    taken = list(state.live_names)
    for at, (suffix, name, _kind) in enumerate(made_columns(step)):
        column = f"{step['id']}:{suffix}"
        written = name if at == 0 else free_name(taken, name)
        taken.append(written)
        names[column] = written
        frame = frame.with_columns(pl.Series(column, values[suffix], pl.String))
    return State(frame, names, state.redirects, state.pairs)
