"""What every AI client shares: the prompt, the answer, the errors, and retrying.

A client decides one question about what the outbound gate approved: it
takes a `Prompt`, the fixed parts of a template's question, and an
`Outbound`, and gives an `Answer`, one of the prompt's choices with the
AI's confidence and reason. It accepts nothing but an `Outbound`, so every
value it sends has passed the gate.

Errors are `AiError`, whose sentences are written here and never hold a
key, a value, or the provider's own text, so they are safe in run.json,
log.txt, and the terminal. A key the provider refuses is `KeyRefused`,
which says to add the key again.
"""

from __future__ import annotations

import json
import random
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any, Protocol

from crosswalk_runtime.errors import PlanError
from crosswalk_runtime.outbound import SEND_TOKENS, Outbound

PROVIDER_NAMES = {"anthropic": "Anthropic", "openrouter": "OpenRouter"}

# How many times a call is tried when the provider is busy or fails on its side.
ATTEMPTS = 8
# The longest wait between two tries, in seconds.
MOST_WAIT = 30.0
# HTTP statuses worth trying again: timeouts, conflicts, rate limits, the provider's own failures.
RETRY_STATUSES = frozenset({408, 409, 429, 500, 502, 503, 504, 529})
# How a prompt is answered: one of its choices, or text the AI writes.
CHOICE = "choice"
TEXT = "text"


class AiError(PlanError):
    """A call to an AI provider failed. Its sentences never hold a key or a value."""


class KeyRefused(AiError):
    """The provider did not accept the key, so the run needs it added again."""


class Unreadable(AiError):
    """The provider answered, but not with one of the prompt's choices in a form that reads.

    A step that can treat such an answer as no decision, as the AI matcher
    does, catches this one; any other step fails on it as on any AiError.
    """


def key_refused(provider: str) -> KeyRefused:
    name = PROVIDER_NAMES.get(provider, provider)
    return KeyRefused(
        f"{name} did not accept your key. Add it again on the AI keys page, then press Run again."
    )


@dataclass(frozen=True)
class Prompt:
    """The fixed parts of one template's question, the same for every row it asks about.

    `choices` maps each answer the AI may give to what it means. A prompt
    whose `answer` is "text" offers no choices: the AI writes its answer, as
    Extract asks it to. The versions are part of every cache key, so a new
    prompt or template is asked again rather than answered from the cache.
    """

    question: str
    task: str
    instructions: str
    choices: Mapping[str, str]
    prompt_version: str
    template_version: str
    # Asks for a one-line reason, even from a model that explains its decisions in full.
    brief: bool = False
    # "choice" for one of `choices`, or "text" for an answer the AI writes.
    answer: str = CHOICE
    # The version of the writer whose instructions this prompt holds, when it holds any.
    writer_version: str | None = None

    @property
    def writes(self) -> bool:
        """Whether the AI writes its own answer rather than choosing one offered."""
        return self.answer == TEXT

    def parts(self) -> dict[str, Any]:
        parts = {
            "question": self.question,
            "task": self.task,
            "instructions": self.instructions,
            "choices": dict(self.choices),
            "prompt_version": self.prompt_version,
            "template_version": self.template_version,
        }
        # Only a brief prompt says so, so the cache keys of every other prompt stay as they were.
        if self.brief:
            parts["brief"] = True
        if self.writes:
            parts["answer"] = TEXT
        # Written instructions are in the text already; the version tells which writer made them.
        if self.writer_version is not None:
            parts["writer_version"] = self.writer_version
        return parts


@dataclass(frozen=True)
class Answer:
    """One decision: a choice the prompt offered, how sure the AI was, and why."""

    choice: str
    confidence: float | None
    reason: str | None
    # The model that answered, as the provider named it.
    model: str
    input_tokens: int = 0
    output_tokens: int = 0
    # Every probability the provider gave, by choice, when it gave them.
    probabilities: Mapping[str, float] = field(default_factory=dict)
    # What the provider said this answer cost, in dollars, when it says. It is not kept in
    # the cache: an answer read from there costs nothing again.
    cost: float | None = None

    def to_json(self) -> dict[str, Any]:
        return {
            "choice": self.choice,
            "confidence": self.confidence,
            "reason": self.reason,
            "model": self.model,
            "inputTokens": self.input_tokens,
            "outputTokens": self.output_tokens,
            "probabilities": dict(self.probabilities),
        }

    @classmethod
    def from_json(cls, raw: Mapping[str, Any]) -> Answer:
        return cls(
            choice=str(raw["choice"]),
            confidence=None if raw.get("confidence") is None else float(raw["confidence"]),
            reason=None if raw.get("reason") is None else str(raw["reason"]),
            model=str(raw["model"]),
            input_tokens=int(raw.get("inputTokens") or 0),
            output_tokens=int(raw.get("outputTokens") or 0),
            probabilities={str(k): float(v) for k, v in (raw.get("probabilities") or {}).items()},
        )


class AiClient(Protocol):
    """One provider's model, behind the one way every AI step calls it."""

    provider: str
    model: str

    def decide(self, prompt: Prompt, payload: Outbound) -> Answer: ...


def checked(payload: object, provider: str, model: str) -> Outbound:
    """The payload, when it is what the gate approved for this provider and model."""
    if type(payload) is not Outbound:
        raise TypeError("An AI client sends only what the outbound gate approved.")
    if payload.provider != provider or payload.model != model:
        raise AiError(
            f"The step chose {payload.provider} {payload.model}, which this client does not call."
        )
    return payload


def rows_of(payload: Outbound) -> list[dict[str, str | None]]:
    """The approved rows, each as its columns' names and values or tokens."""
    return [dict(zip(payload.columns, row, strict=True)) for row in payload.rows]


def tokens_of(payload: Outbound) -> list[str]:
    """The names of the columns sent as tokens, which the AI can only compare for being equal."""
    sent = zip(payload.columns, payload.sent_as, strict=True)
    return [name for name, how in sent if how == SEND_TOKENS]


def payload_text(prompt: Prompt, payload: Outbound) -> str:
    """The exact data part of a request, in a canonical form, which the cache key hashes."""
    return json.dumps(
        {
            "prompt": prompt.parts(),
            "columns": list(payload.columns),
            "sentAs": list(payload.sent_as),
            "rows": [list(row) for row in payload.rows],
        },
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
    )


def confidence_of(value: object) -> float | None:
    try:
        number = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    return number if 0.0 <= number <= 1.0 else None


Sleep = Callable[[float], None]


def wait_before(attempt: int, retry_after: float | None) -> float:
    """How long to wait before try `attempt + 1`: what the provider asked, or a growing wait."""
    if retry_after is not None and retry_after >= 0:
        return min(retry_after, MOST_WAIT)
    grown = min(2.0 ** (attempt + 1), MOST_WAIT)
    # A little spread, so calls that failed together do not all come back together.
    return grown * (0.75 + random.random() * 0.25)


def retry_after_of(headers: Mapping[str, str] | None) -> float | None:
    if headers is None:
        return None
    value = headers.get("retry-after")
    try:
        return None if value is None else float(value)
    except ValueError:
        return None


class Retry(Exception):
    """A failed try worth another, with how long the provider asked to wait."""

    def __init__(self, reason: str, retry_after: float | None = None) -> None:
        super().__init__(reason)
        self.reason = reason
        self.retry_after = retry_after


def with_retries(
    call: Callable[[], Answer],
    *,
    provider: str,
    attempts: int = ATTEMPTS,
    sleep: Sleep = time.sleep,
) -> Answer:
    """Tries `call` until it answers, waiting longer each time it raises Retry.

    Anything else it raises ends the tries at once. The last Retry becomes
    an AiError in plain words.
    """
    name = PROVIDER_NAMES.get(provider, provider)
    last = "it did not answer"
    for attempt in range(attempts):
        try:
            return call()
        except Retry as retry:
            last = retry.reason
            if attempt == attempts - 1:
                break
            sleep(wait_before(attempt, retry.retry_after))
    raise AiError(f"{name} could not be reached after {attempts} tries: {last}. Try again later.")
