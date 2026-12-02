"""The AI client: run-time models, the keys a run is handed, and the answers kept.

- `registry` reads the model registry the contract writes.
- `AiKeys` holds the keys a run is handed, in memory, and never shows one.
- `AnthropicClient` and `OpenRouterClient` decide one question about what the
  outbound gate approved, trying again when the provider is busy.
- `decide_all` asks many questions with bounded concurrency, in order, and
  `AnswerCache` keeps the answers in checkpoints in the canvas's folder.
- The AI steps ask through them: Classify and Extract in
  templates/ai_rows.py, and the AI matcher in templates/ai_match.py.
"""

from typing import TYPE_CHECKING, Any

from crosswalk_runtime.ai.base import AiClient, AiError, Answer, KeyRefused, Prompt
from crosswalk_runtime.ai.cache import CACHE_SCHEMA_VERSION, AnswerCache
from crosswalk_runtime.ai.decide import decide_all, make_client
from crosswalk_runtime.ai.keys import AiKeys, ProviderKey, providers_needed
from crosswalk_runtime.ai.registry import registry

if TYPE_CHECKING:
    from crosswalk_runtime.ai.claude import AnthropicClient
    from crosswalk_runtime.ai.openrouter import OpenRouterClient

# The two clients load their provider's library, so they are read from their modules the first
# time a plan with an AI step asks for one. Importing this package, as every run does, loads
# neither, and an offline session never loads them.
_LAZY = {
    "AnthropicClient": "crosswalk_runtime.ai.claude",
    "OpenRouterClient": "crosswalk_runtime.ai.openrouter",
}


def __getattr__(name: str) -> Any:
    if name in _LAZY:
        import importlib

        return getattr(importlib.import_module(_LAZY[name]), name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


__all__ = [
    "CACHE_SCHEMA_VERSION",
    "AiClient",
    "AiError",
    "AiKeys",
    "Answer",
    "AnswerCache",
    "AnthropicClient",
    "KeyRefused",
    "OpenRouterClient",
    "Prompt",
    "ProviderKey",
    "decide_all",
    "make_client",
    "providers_needed",
    "registry",
]
