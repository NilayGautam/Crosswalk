"""The model registry, as the runtime reads it.

models.json is a copy of MODEL_REGISTRY in packages/contract/src/model-registry.ts,
written by `pnpm --filter @crosswalk/contract schema`; a contract test checks
it is the same. Prices and figures are changed there, never here.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from functools import cache
from pathlib import Path

_FILE = Path(__file__).with_name("models.json")


@dataclass(frozen=True)
class RunModel:
    provider: str
    id: str
    name: str
    tier: str
    explains: bool
    # Whether it can write an answer of its own, as Extract needs, not only choose one.
    writes_text: bool
    # "tokens" or "request".
    price_per: str
    input_per_million: float | None
    output_per_million: float | None
    # None when Crosswalk has not confirmed the price.
    per_request: float | None
    requests_per_1000_rows: int

    def cost(self, input_tokens: int, output_tokens: int, requests: int) -> float | None:
        """What these calls cost in US dollars, or None when the price is not known."""
        if self.price_per == "request":
            return None if self.per_request is None else self.per_request * requests
        if self.input_per_million is None or self.output_per_million is None:
            return None
        return (
            input_tokens * self.input_per_million + output_tokens * self.output_per_million
        ) / 1_000_000


@dataclass(frozen=True)
class MatchPrompt:
    """What one AI match question holds, in tokens (MatchPromptFigures in models.ts)."""

    base_tokens: int
    tokens_per_candidate: int
    tokens_per_value: int
    output_explains: int
    output_short: int


@dataclass(frozen=True)
class RowPrompt:
    """What one Classify or Extract question holds, in tokens (RowPromptFigures in models.ts)."""

    base_tokens: int
    tokens_per_category: int
    tokens_per_value: int
    output_explains: int
    output_short: int


@dataclass(frozen=True)
class MatchEstimate:
    requests: int
    input_tokens: int
    output_tokens: int
    # In US dollars, or None when the price is not confirmed.
    cost: float | None


@dataclass(frozen=True)
class Registry:
    version: int
    models: tuple[RunModel, ...]
    match_prompt: MatchPrompt
    row_prompt: RowPrompt

    def find(self, provider: str, model_id: str) -> RunModel | None:
        return next(
            (model for model in self.models if model.provider == provider and model.id == model_id),
            None,
        )


def _model(raw: dict) -> RunModel:
    price = raw["price"]
    return RunModel(
        provider=raw["provider"],
        id=raw["id"],
        name=raw["name"],
        tier=raw["tier"],
        explains=bool(raw["explains"]),
        writes_text=bool(raw["writesText"]),
        price_per=price["per"],
        input_per_million=price.get("inputPerMillion"),
        output_per_million=price.get("outputPerMillion"),
        per_request=price.get("perRequest"),
        requests_per_1000_rows=int(raw["requestsPer1000Rows"]),
    )


@cache
def registry() -> Registry:
    raw = json.loads(_FILE.read_text(encoding="utf-8"))
    figures = raw["matchPrompt"]
    rows = raw["rowPrompt"]
    return Registry(
        version=int(raw["version"]),
        models=tuple(_model(m) for m in raw["models"]),
        match_prompt=MatchPrompt(
            base_tokens=int(figures["baseTokens"]),
            tokens_per_candidate=int(figures["tokensPerCandidate"]),
            tokens_per_value=int(figures["tokensPerValue"]),
            output_explains=int(figures["outputTokens"]["explains"]),
            output_short=int(figures["outputTokens"]["short"]),
        ),
        row_prompt=RowPrompt(
            base_tokens=int(rows["baseTokens"]),
            tokens_per_category=int(rows["tokensPerCategory"]),
            tokens_per_value=int(rows["tokensPerValue"]),
            output_explains=int(rows["outputTokens"]["explains"]),
            output_short=int(rows["outputTokens"]["short"]),
        ),
    )


def estimate_match(
    model: RunModel, questions: int, candidates: int, identifiers: int
) -> MatchEstimate:
    """The tokens and cost of asking `model` this many AI match questions.

    The same arithmetic as `estimateMatch` in models.ts, with the questions
    counted rather than estimated from rows, so one request a question.
    """
    figures = registry().match_prompt
    requests = max(0, questions)
    per_input = (
        figures.base_tokens
        + candidates * figures.tokens_per_candidate
        + (1 + candidates) * (1 + identifiers) * figures.tokens_per_value
    )
    per_output = figures.output_explains if model.explains else figures.output_short
    input_tokens = requests * per_input
    output_tokens = requests * per_output
    cost = model.cost(input_tokens, output_tokens, requests)
    return MatchEstimate(requests, input_tokens, output_tokens, cost)


def estimate_rows(model: RunModel, questions: int, columns: int, categories: int) -> MatchEstimate:
    """The tokens and cost of asking `model` this many Classify or Extract questions.

    The same arithmetic as `estimateRows` in models.ts: one request a
    distinct row, each holding the prompt, its categories, and its columns.
    """
    figures = registry().row_prompt
    requests = max(0, questions)
    per_input = (
        figures.base_tokens
        + categories * figures.tokens_per_category
        + columns * figures.tokens_per_value
    )
    per_output = figures.output_explains if model.explains else figures.output_short
    input_tokens = requests * per_input
    output_tokens = requests * per_output
    return MatchEstimate(
        requests, input_tokens, output_tokens, model.cost(input_tokens, output_tokens, requests)
    )
