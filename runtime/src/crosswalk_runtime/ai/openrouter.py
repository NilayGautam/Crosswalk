"""Decision models through OpenRouter, such as Perplexity's Decider V1.3.

The contract, as OpenRouter's API reference describes POST /api/alpha/decisions:

- POST https://openrouter.ai/api/alpha/decisions with a JSON body and the
  key sent as `Authorization: Bearer <key>`.
- The body is `{"model": ..., "state": {...}, "questions": {...}}`. `state`
  holds the task, the data to judge, and the prompt version. `questions`
  maps each answer's name to `{"type": "choice", "instructions": ...,
  "criteria": {choice: what it means}}`.
- The reply is `{"answers": {name: answer}, "model": ..., "usage":
  {"input_tokens": ..., "output_tokens": ..., "cost": ...}}`, the cost in
  dollars, which the run reports in place of the registry's price. A choice answer is
  `{"type": "choice", "choice": ..., "confidence": ..., "probabilities":
  {choice: p}}`, where the confidence may be missing and is then the
  probability of the choice. A question the model would not answer comes
  back as `{"type": "refusal"}`, and counts as no decision.
- 401 and 403 mean the key was refused, and 402 that the account's credits
  ran out. 408, 409, 429, and 5xx are tried again with a growing wait, up
  to 30 seconds, as are a dropped connection, a timeout, and a reply that is
  not JSON, except a 429 for a free model's daily limit, which no wait
  within the run would clear.
- Once a key meets the daily limit, no request with that key is sent again
  in the run: the questions still waiting, the ones waiting to be tried
  again, and every later step or audit of the run stop at once.

A decision model gives a choice and its probabilities but no reason, so an
answer from it has none. It only chooses, so it cannot answer a prompt that
asks for text, as Extract's does.
"""

from __future__ import annotations

import json
import os
import time
from collections.abc import Mapping
from typing import Any

import httpx

from crosswalk_runtime.ai.base import (
    RETRY_STATUSES,
    AiError,
    Answer,
    Prompt,
    Retry,
    Sleep,
    Unreadable,
    checked,
    confidence_of,
    key_refused,
    retry_after_of,
    rows_of,
    tokens_of,
    with_retries,
)
from crosswalk_runtime.ai.keys import ProviderKey
from crosswalk_runtime.outbound import Outbound
from crosswalk_runtime.version import VERSION

# OpenRouter marks this address alpha, so it may move; it is kept in this one place.
URL = "https://openrouter.ai/api/alpha/decisions"
# A stand-in for OpenRouter on this machine, for tests that run the real command.
URL_FOR_TESTS = "CROSSWALK_OPENROUTER_URL"
_LOCAL_HOSTS = frozenset({"127.0.0.1", "localhost"})
PROVIDER = "openrouter"
DEFAULT_MODEL = "perplexity/pplx-decider-v1.3:free"
TIMEOUT_SECONDS = 60.0
# A free model's per-minute limit resets within a minute; a reset further off is the daily one.
_DAILY_RESET_SECONDS = 600

# The button on a stopped run reads "Try again".
DAILY_LIMIT = (
    "OpenRouter's free limit for today is used up. Try again tomorrow; questions already "
    "answered are not asked again."
)


class DailyLimit(AiError):
    """OpenRouter's daily limit for free models is used up, so the run stops until tomorrow."""


def endpoint() -> str:
    """Where decisions are asked: OpenRouter's own address, or a stand-in on this machine.

    The stand-in is read from CROSSWALK_OPENROUTER_URL and taken only when it
    is on this machine, so a key is never sent anywhere else by mistake.
    """
    wanted = os.environ.get(URL_FOR_TESTS)
    if not wanted:
        return URL
    if httpx.URL(wanted).host not in _LOCAL_HOSTS:
        raise AiError(f"{URL_FOR_TESTS} must be an address on this machine.")
    return wanted


def request_body(prompt: Prompt, payload: Outbound, model: str) -> dict[str, Any]:
    """The JSON body a decision model is sent for one question about the approved rows."""
    state: dict[str, Any] = {
        "task": prompt.task,
        "rows": rows_of(payload),
        "prompt_version": prompt.prompt_version,
    }
    tokens = tokens_of(payload)
    if tokens:
        state["columns_sent_as_tokens"] = tokens
    return {
        "model": model,
        "state": state,
        "questions": {
            prompt.question: {
                "type": "choice",
                "instructions": prompt.instructions,
                "criteria": dict(prompt.choices),
            }
        },
    }


def _count(usage: object, name: str) -> int:
    value = usage.get(name) if isinstance(usage, dict) else None
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else 0


def answer_of(response: object, prompt: Prompt, model: str) -> Answer:
    """The decision in OpenRouter's reply, or Unreadable when it is not one the prompt offered."""
    try:
        found = response["answers"][prompt.question]  # type: ignore[index]
    except (KeyError, TypeError):
        raise Unreadable("OpenRouter answered without a decision.") from None
    if not isinstance(found, dict) or found.get("type", "choice") != "choice":
        raise Unreadable("The model did not decide this question.")
    if "choice" not in found:
        raise Unreadable("OpenRouter answered without a choice.")
    choice = str(found["choice"])
    if choice not in prompt.choices:
        raise Unreadable("OpenRouter answered with a choice the step did not offer.")
    raw = found.get("probabilities")
    probabilities = {
        str(name): float(value)
        for name, value in (raw.items() if isinstance(raw, dict) else [])
        if confidence_of(value) is not None
    }
    confidence = confidence_of(found.get("confidence", probabilities.get(choice)))
    answered = response.get("model") if isinstance(response, dict) else None
    usage = response.get("usage") if isinstance(response, dict) else None
    return Answer(
        choice=choice,
        confidence=confidence,
        reason=None,
        model=str(answered or model),
        input_tokens=_count(usage, "input_tokens"),
        output_tokens=_count(usage, "output_tokens"),
        probabilities=probabilities,
        cost=_spent_dollars(usage),
    )


def _spent_dollars(usage: object) -> float | None:
    value = usage.get("cost") if isinstance(usage, dict) else None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value < 0:
        return None
    return float(value)


def is_daily_limit(response: httpx.Response, now: float | None = None) -> bool:
    """Whether a 429 is OpenRouter's daily limit for free models, not its per-minute one.

    OpenRouter names the limit in its error message ("free-models-per-day"),
    and its X-RateLimit-Reset header gives when the limit clears, in
    milliseconds since 1970. Either one marks the daily limit; a 429 with
    neither is taken as the per-minute limit and tried again.
    """
    try:
        message = str(response.json()["error"]["message"])
    except (ValueError, KeyError, TypeError):
        message = ""
    if "per-day" in message.lower():
        return True
    reset = _reset_seconds(response.headers)
    clock = time.time() if now is None else now
    return reset is not None and reset - clock > _DAILY_RESET_SECONDS


def _reset_seconds(headers: Mapping[str, str]) -> float | None:
    value = headers.get("x-ratelimit-reset")
    try:
        number = float(value) if value is not None else None
    except ValueError:
        return None
    if number is None:
        return None
    # Milliseconds since 1970 are above 1e12 for any date after 2001; seconds are far below.
    return number / 1000 if number > 1e12 else number


class OpenRouterClient:
    """A decision model through OpenRouter with the run's key, which it never shows."""

    provider = PROVIDER

    def __init__(
        self,
        key: ProviderKey,
        model: str = DEFAULT_MODEL,
        *,
        transport: httpx.BaseTransport | None = None,
        sleep: Sleep = time.sleep,
        timeout: float = TIMEOUT_SECONDS,
    ) -> None:
        self.model = model
        self._key = key
        self._sleep = sleep
        self._url = endpoint()
        self._http = httpx.Client(
            transport=transport,
            timeout=timeout,
            headers={"User-Agent": f"crosswalk-runtime/{VERSION}"},
        )

    def __repr__(self) -> str:
        return f"OpenRouterClient(model={self.model!r})"

    def close(self) -> None:
        self._http.close()

    def decide(self, prompt: Prompt, payload: Outbound) -> Answer:
        if prompt.writes:
            raise AiError(
                "A decision model only chooses among the answers a step offers, so it cannot "
                "write the value Extract asks for. Choose a model that writes its answer."
            )
        approved = checked(payload, self.provider, self.model)
        body = json.dumps(request_body(prompt, approved, self.model), ensure_ascii=False)
        return with_retries(lambda: self._once(prompt, body), provider=PROVIDER, sleep=self._sleep)

    def _once(self, prompt: Prompt, body: str) -> Answer:
        # The matcher, Classify, and each audit make their own client with the run's key.
        if self._key.spent.is_set():
            raise DailyLimit(DAILY_LIMIT)
        try:
            response = self._http.post(
                self._url,
                content=body.encode("utf-8"),
                headers={
                    "Authorization": f"Bearer {self._key.reveal()}",
                    "Content-Type": "application/json",
                },
            )
        except httpx.TimeoutException:
            raise Retry("it timed out") from None
        except httpx.TransportError:
            raise Retry("the connection failed") from None
        status = response.status_code
        if status in (401, 403):
            raise key_refused(PROVIDER)
        if status == 402:
            raise AiError(
                "OpenRouter says your account has no credits left for this model. Add credits on "
                "OpenRouter, or choose a free model, then press Run again."
            )
        if status == 429 and is_daily_limit(response):
            self._key.spent.set()
            raise DailyLimit(DAILY_LIMIT)
        if status in RETRY_STATUSES or status >= 500:
            raise Retry(f"it answered {status}", retry_after_of(response.headers))
        if status >= 400:
            raise AiError(f"OpenRouter refused the request (HTTP {status}).")
        try:
            parsed = response.json()
        except ValueError:
            raise Retry("its answer was not JSON") from None
        return answer_of(parsed, prompt, self.model)
