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

import threading
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from crosswalk_runtime.ai.base import AiClient, Answer, Prompt, Unreadable, payload_text
from crosswalk_runtime.ai.cache import AnswerCache
from crosswalk_runtime.ai.decide import ClientFactory, decide_all, make_client
from crosswalk_runtime.ai.keys import AiKeys
from crosswalk_runtime.ai.registry import estimate_match, registry
from crosswalk_runtime.outbound import (
    AiStep,
    CardRows,
    Outbound,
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
INSTRUCTIONS = (
    'The row holds one name from the near file, in the columns whose names start with "near:", '
    "and the close names found for it in the far file, in the columns that start with "
    '"candidate 1:", "candidate 2:", and so on, the closest first. Beside each name are its '
    "identifiers, such as a state, a ticker, or a CUSIP, as evidence: an identifier that agrees "
    "makes the two more likely the same entity, one that disagrees makes them less likely, and a "
    "blank one says nothing. A candidate is the same entity only when both names refer to the "
    "same organization or person, not to a related one such as a parent, a subsidiary, or another "
    "with a similar name. Choose the number of the one candidate that is the same entity, or none "
    "when no candidate is. Never choose a number that has no candidate in the row."
)
NOTE_INTRO = "The person who set up this match noted:"
# How a reason names System One when it gives none of its own.
SYSTEM_ONE = "System 1"


def match_prompt(candidates: int, note: str | None = None) -> Prompt:
    """The matcher's prompt for a fuzzy step that finds up to `candidates` close names.

    The choices are the candidates' numbers and "none". The person's note on
    the link, when there is one, ends the instructions.
    """
    written = (note or "").strip()
    instructions = INSTRUCTIONS if written == "" else f"{INSTRUCTIONS}\n\n{NOTE_INTRO} {written}"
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


class _Counted:
    """A client that counts the questions it was really asked, and the tokens they took.

    An answer that is not one of the prompt's choices in a form that reads is
    given back as an answer with no choice, which the matcher reads as no
    candidate, rather than failing the run.
    """

    def __init__(self, client: AiClient) -> None:
        self.provider = client.provider
        self.model = client.model
        self._client = client
        self._lock = threading.Lock()
        self.asked = 0
        self.input_tokens = 0
        self.output_tokens = 0

    def decide(self, prompt: Prompt, payload: Outbound) -> Answer:
        try:
            answer = self._client.decide(prompt, payload)
        except Unreadable:
            answer = Answer(choice="", confidence=None, reason=None, model=self.model)
        with self._lock:
            self.asked += 1
            self.input_tokens += answer.input_tokens
            self.output_tokens += answer.output_tokens
        return answer

    def close(self) -> None:
        close = getattr(self._client, "close", None)
        if close is not None:
            close()


def _who(provider: str, model: str) -> str:
    """Who chose, as a reason names them when the model gave none."""
    if provider == "typesafe":
        return SYSTEM_ONE
    found = registry().find(provider, model)
    return "the model" if found is None else found.name


def _report(
    step: AiStep, card_id: str, choice: StepChoice | None, questions: int
) -> dict[str, Any]:
    """aiMatchReportSchema in folder.ts: counts and money only, never a value."""
    return {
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
        report.update(_report(step, card_id, choice, len(distinct)))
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
        report.update(_report(step, card_id, choice, len(first)), estimated=False)
        counted = _Counted(ai.clients(choice.provider, choice.model, ai.keys))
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
            cost=None
            if found is None
            else found.cost(counted.input_tokens, counted.output_tokens, counted.asked),
        )
        who = _who(choice.provider, choice.model)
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
