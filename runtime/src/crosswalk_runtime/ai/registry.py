"""The model registry, as the runtime reads it.

models.json is a copy of MODEL_REGISTRY in packages/contract/src/models.ts,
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
class Registry:
    version: int
    models: tuple[RunModel, ...]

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
        price_per=price["per"],
        input_per_million=price.get("inputPerMillion"),
        output_per_million=price.get("outputPerMillion"),
        per_request=price.get("perRequest"),
        requests_per_1000_rows=int(raw["requestsPer1000Rows"]),
    )


@cache
def registry() -> Registry:
    raw = json.loads(_FILE.read_text(encoding="utf-8"))
    return Registry(version=int(raw["version"]), models=tuple(_model(m) for m in raw["models"]))
