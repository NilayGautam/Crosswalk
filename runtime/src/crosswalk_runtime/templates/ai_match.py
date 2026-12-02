"""The AI matcher: a model chooses among a name's close candidates, or says none is the same.

After reviewed pairs, the rules, and the fuzzy step, a name match with an AI
step asks the model about every row still with no match that the fuzzy step
found candidates for. Each question goes through the outbound gate
(`gate_match`), so only the columns the person agreed to leave the machine:
the near name, each candidate's far name, and the confirming identifiers of
both, as evidence. Rows that would send exactly the same thing are asked
once, and every answer is kept in the canvas's AI cache, so a run asked again
or resumed never pays twice.

The prompt is fixed and versioned (PROMPT_VERSION, AI_MATCH_PROMPT_VERSION in
plan.ts). Its only part the person writes is the note on the link, which is
sent as they wrote it. The answer is a candidate's number or "none", with a
confidence, and from a model that explains its decisions, a reason; the
matcher (`_ai_step` in match.py) turns anything else into no match.

An estimate asks nothing: it counts the questions a run would ask and
prices them from the model registry.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from crosswalk_runtime.ai.base import Answer, Prompt, payload_text
from crosswalk_runtime.ai.cache import AnswerCache
from crosswalk_runtime.ai.decide import ClientFactory, Counted, decide_all, make_client
from crosswalk_runtime.ai.keys import AiKeys
from crosswalk_runtime.ai.registry import estimate_match, registry
from crosswalk_runtime.outbound import (
    AiStep,
    CardRows,
    StepChoice,
    TokenKey,
    gate_match,
)
from crosswalk_runtime.plan import AI_MATCH_PROMPT_VERSION
from crosswalk_runtime.templates.match import NO_CANDIDATE, AiPick, AiQuestion, Ask

# The prompt as plan.ts names it (AI_MATCH_PROMPT_VERSION). A new prompt is a new version.
PROMPT_VERSION = AI_MATCH_PROMPT_VERSION
# Bumped when how a question is put together changes, though the prompt does not.
TEMPLATE_VERSION = "1"
QUESTION = "same_entity"
TASK = "Decide which of the numbered candidate names, if any, is the same entity as the near name."
# The layout of a question and how identifiers count as evidence, which no note changes.
LAYOUT = (
    'The row holds one name from the near file, in the columns whose names start with "near:", '
    "and the close names found for it in the far file, in the columns that start with "
    '"candidate 1:", "candidate 2:", and so on, the closest first. Beside each name are its '
    "identifiers, such as a state, a ticker, or a CUSIP, as evidence: an identifier that agrees "
    "makes the two more likely the same entity, one that disagrees makes them less likely, and a "
    "blank one says nothing."
)
# What "the same" means when nobody has written a definition from the person's note.
DEFINITION = (
    "A candidate is the same entity only when both names refer to the "
    "same organization or person, not to a related one such as a parent, a subsidiary, or another "
    "with a similar name."
)
# How the answer is given, and the rule that keeps it among the candidates.
ANSWER = (
    "Choose the number of the one candidate that is the same entity, or none "
    "when no candidate is. Never choose a number that has no candidate in the row."
)
INSTRUCTIONS = f"{LAYOUT} {DEFINITION} {ANSWER}"
NOTE_INTRO = "The person who set up this match noted:"
# How a reason names a System 1 model, which gives none of its own.
SYSTEM_ONE = "System 1"


def written_for(ai: Mapping[str, Any], choice: StepChoice) -> Mapping[str, Any] | None:
    """The instructions written for this matcher, or None when there are none for it."""
    kept = ai.get("written") or {}
    return kept.get(f"{choice.provider}/{choice.model}")


def written_definition(written: Mapping[str, Any]) -> str:
    """The definition of "the same" a writing model made from the person's note, as prose."""
    lines = [str(written["sameWhen"]).strip()]
    not_same = [str(item).strip() for item in written.get("notSame", [])]
    if not_same:
        lines.append("Not the same entity: " + "; ".join(not_same) + ".")
    identifiers = str(written.get("identifiers", "")).strip()
    if identifiers:
        lines.append(identifiers)
    unsure = str(written.get("unsure", "")).strip()
    if unsure:
        lines.append(unsure)
    return " ".join(lines)


def match_prompt(
    candidates: int, note: str | None = None, written: Mapping[str, Any] | None = None
) -> Prompt:
    """The matcher's prompt for a fuzzy step that finds up to `candidates` close names.

    The choices are the candidates' numbers and "none". With instructions
    written from the person's note for this matcher, they replace the fixed
    definition of "the same" and the raw note is left out; the layout and the
    rule that an answer is one of the candidates stay. Otherwise the person's
    note on the link, when there is one, ends the instructions as they wrote it.
    """
    text = (note or "").strip()
    if written is not None:
        instructions = f"{LAYOUT} {written_definition(written)} {ANSWER}"
    else:
        instructions = INSTRUCTIONS if text == "" else f"{INSTRUCTIONS}\n\n{NOTE_INTRO} {text}"
    choices = {
        str(number): f"Candidate {number} is the same entity as the near name."
        for number in range(1, max(1, candidates) + 1)
    }
    choices[NO_CANDIDATE] = "No candidate is the same entity as the near name."
    return Prompt(
        question=QUESTION,
        task=TASK,
        instructions=instructions,
        choices=choices,
        prompt_version=PROMPT_VERSION,
        template_version=TEMPLATE_VERSION,
        writer_version=None if written is None else str(written["writerVersion"]),
    )


@dataclass(frozen=True)
class MatchColumns:
    """Where an AI match reads: each card, and the columns it sends from each, names first."""

    near: CardRows
    near_columns: tuple[str, ...]
    far: CardRows
    far_columns: tuple[str, ...]
    # How many confirming identifiers it sends, for the estimate.
    identifiers: int


@dataclass
class AiRun:
    """What a run needs to ask an AI: the keys it was handed and the folders it works in.

    `folder` is the data folder, which holds the key for tokens, and `work`
    the canvas's folder, which holds the AI cache. An estimate, a measure,
    and the check on made-up rows have none, so they never ask.
    """

    keys: AiKeys
    folder: Path
    work: Path
    clients: ClientFactory = make_client
    _token_key: TokenKey | None = field(default=None, repr=False)

    def token_key(self) -> TokenKey:
        if self._token_key is None:
            self._token_key = TokenKey.of_folder(self.folder)
        return self._token_key


def who_chose(provider: str, model: str) -> str:
    """Who chose, as a reason names them when the model gave none."""
    found = registry().find(provider, model)
    if found is not None and found.tier == "system1":
        return SYSTEM_ONE
    return "the model" if found is None else found.name


def _report(
    step: AiStep,
    card_id: str,
    choice: StepChoice | None,
    questions: int,
    written: Mapping[str, Any] | None = None,
    prompt: Prompt | None = None,
) -> dict[str, Any]:
    """aiMatchReportSchema in folder.ts: counts and money only, never a value.

    Written instructions are the person's own words, not a value, so a report
    that has them keeps what the matcher was sent, who wrote it, and the version.
    """
    kept = (
        {}
        if written is None or prompt is None
        else {
            "instructions": prompt.instructions,
            "writerModel": str(written["model"]),
            "writerVersion": str(written["writerVersion"]),
        }
    )
    return {
        **kept,
        "stepId": step.step_id,
        "cardId": card_id,
        "provider": None if choice is None else choice.provider,
        "model": None if choice is None else choice.model,
        "questions": questions,
        "asked": 0,
        "cached": 0,
        "inputTokens": 0,
        "outputTokens": 0,
        "cost": None,
        "estimated": True,
    }


def counting(
    step: AiStep,
    card_id: str,
    columns: MatchColumns,
    choice: StepChoice | None,
    candidates: int,
    report: dict[str, Any],
    written: Mapping[str, Any] | None = None,
) -> Ask:
    """An ask that sends nothing: it counts the distinct questions and prices them.

    Questions are told apart by the cells they would send, as a run tells
    them apart, so rows that would send the same thing are counted once.
    """

    def ask(questions: Sequence[AiQuestion]) -> None:
        near_cells = [columns.near.state.values(column) for column in columns.near_columns]
        far_cells = [columns.far.state.values(column) for column in columns.far_columns]
        distinct = {
            (
                tuple(cells[question.nearRow] for cells in near_cells),
                tuple(cells[row] for row in question.farRows for cells in far_cells),
            )
            for question in questions
        }
        report.update(
            _report(
                step,
                card_id,
                choice,
                len(distinct),
                written,
                match_prompt(candidates, None, written),
            )
        )
        found = (
            None
            if choice is None or choice.provider is None or choice.model is None
            else registry().find(choice.provider, choice.model)
        )
        if found is not None:
            priced = estimate_match(found, len(distinct), candidates, columns.identifiers)
            report.update(
                inputTokens=priced.input_tokens,
                outputTokens=priced.output_tokens,
                cost=priced.cost,
            )
        return None

    return ask


def asking(
    step: AiStep,
    card_id: str,
    columns: MatchColumns,
    choices: Mapping[str, StepChoice],
    prompt: Prompt,
    ai: AiRun,
    report: dict[str, Any],
    written: Mapping[str, Any] | None = None,
) -> Ask:
    """An ask that sends each distinct question through the gate to the step's model.

    Every question is gated before anything is sent, so a column that may
    not go stops the step with nothing sent. Answers come from the AI cache
    when it has them.
    """

    def ask(questions: Sequence[AiQuestion]) -> list[AiPick]:
        token_key = ai.token_key()
        payloads = [
            gate_match(
                step,
                columns.near,
                columns.near_columns,
                question.nearRow,
                columns.far,
                columns.far_columns,
                question.farRows,
                choices,
                token_key,
            )
            for question in questions
        ]
        choice = choices[step.step_id]
        assert choice.provider is not None and choice.model is not None
        texts = [payload_text(prompt, payload) for payload in payloads]
        first: dict[str, int] = {}
        for at, text in enumerate(texts):
            first.setdefault(text, at)
        report.update(_report(step, card_id, choice, len(first), written, prompt), estimated=False)
        counted = Counted(ai.clients(choice.provider, choice.model, ai.keys))
        cache = AnswerCache(ai.work, choice.provider, choice.model)
        try:
            answers = list(
                decide_all(counted, prompt, [payloads[at] for at in first.values()], cache)
            )
        finally:
            counted.close()
        by_text = dict(zip(first, answers, strict=True))
        found = registry().find(choice.provider, choice.model)
        report.update(
            asked=counted.asked,
            cached=len(first) - counted.asked,
            inputTokens=counted.input_tokens,
            outputTokens=counted.output_tokens,
            cost=counted.cost(found),
        )
        who = who_chose(choice.provider, choice.model)
        return [_pick(by_text[text], who) for text in texts]

    return ask


def _pick(answer: Answer, who: str) -> AiPick:
    reason = (answer.reason or "").strip() or None
    return AiPick(
        choice=answer.choice,
        confidence=answer.confidence,
        reason=reason,
        model=answer.model,
        by=who,
    )
