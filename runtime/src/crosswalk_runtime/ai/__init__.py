"""The AI client: run-time models, the keys a run is handed, and the answers kept.

- `registry` reads the model registry the contract writes.
- `AiKeys` holds the keys a run is handed, in memory, and never shows one.
- `AnthropicClient` and `TypeSafeClient` decide one question about what the
  outbound gate approved, trying again when the provider is busy.
- `decide_all` asks many questions with bounded concurrency, in order, and
  `AnswerCache` keeps the answers in checkpoints in the canvas's folder.
- `ask_rows` goes from a one-card AI step's rows to its answers, as Classify
  will; the AI matcher, which reads two cards, asks through
  templates/ai_match.py.
"""

from crosswalk_runtime.ai.base import AiClient, AiError, Answer, KeyRefused, Prompt
from crosswalk_runtime.ai.cache import CACHE_SCHEMA_VERSION, AnswerCache
from crosswalk_runtime.ai.claude import AnthropicClient
from crosswalk_runtime.ai.decide import ask_rows, decide_all, make_client
from crosswalk_runtime.ai.keys import AiKeys, ProviderKey, providers_needed
from crosswalk_runtime.ai.registry import registry
from crosswalk_runtime.ai.typesafe import TypeSafeClient

__all__ = [
    "CACHE_SCHEMA_VERSION",
    "AiClient",
    "AiError",
    "AiKeys",
    "Answer",
    "AnswerCache",
    "AnthropicClient",
    "KeyRefused",
    "Prompt",
    "ProviderKey",
    "TypeSafeClient",
    "ask_rows",
    "decide_all",
    "make_client",
    "providers_needed",
    "registry",
]
