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

from crosswalk_runtime.ai.base import AiClient, AiError, Answer, KeyRefused, Prompt
from crosswalk_runtime.ai.cache import CACHE_SCHEMA_VERSION, AnswerCache
from crosswalk_runtime.ai.claude import AnthropicClient
from crosswalk_runtime.ai.decide import decide_all, make_client
from crosswalk_runtime.ai.keys import AiKeys, ProviderKey, providers_needed
from crosswalk_runtime.ai.openrouter import OpenRouterClient
from crosswalk_runtime.ai.registry import registry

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
