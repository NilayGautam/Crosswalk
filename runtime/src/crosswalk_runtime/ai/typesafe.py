"""TypeSafe's System One, called the way the research pipeline this grew from calls it.

The contract, as `call_jev` in lex_machina_entity_groups/pipeline.py uses it:

- POST https://api.typesafe.ai/v1/systemone with a JSON body and the key
  sent as `Authorization: Bearer <key>`.
- The body is `{"model": "jev-latest", "state": {...}, "questions": {...}}`.
  `state` holds the task, the data to judge, and the prompt version.
  `questions` maps each answer's name to `{"type": "choice", "instructions":
  ..., "criteria": {choice: what it means}}`.
- The reply is `{"answers": {name: {"choice": ..., "confidence": ...,
  "probabilities": {choice: p}}}, "model": ...}`, where the confidence may be
  missing and is then the probability of the choice.
- 429, 500, 502, 503, and 529 are tried again with a growing wait, up to 30
  seconds, as are a dropped connection, a timeout, and a reply that is not
  JSON; any other error ends the call.
- The host is reached over IPv4 only, since IPv6 connections to it were seen
  to stall for the whole timeout.

System One gives a choice and its probabilities but no reason, so an answer
from it has none. It only chooses, so it cannot answer a prompt that asks
for text, as Extract's does.
"""

from __future__ import annotations

import json
import os
import time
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

URL = "https://api.typesafe.ai/v1/systemone"
# A stand-in for System One on this machine, for tests that run the real command.
URL_FOR_TESTS = "CROSSWALK_TYPESAFE_URL"
_LOCAL_HOSTS = frozenset({"127.0.0.1", "localhost"})
PROVIDER = "typesafe"
TIMEOUT_SECONDS = 60.0


def endpoint() -> str:
    """Where System One is asked: TypeSafe's own address, or a stand-in on this machine.

    The stand-in is read from CROSSWALK_TYPESAFE_URL and taken only when it is
    on this machine, so a key is never sent anywhere else by mistake.
    """
    wanted = os.environ.get(URL_FOR_TESTS)
    if not wanted:
        return URL
    if httpx.URL(wanted).host not in _LOCAL_HOSTS:
        raise AiError(f"{URL_FOR_TESTS} must be an address on this machine.")
    return wanted


def request_body(prompt: Prompt, payload: Outbound, model: str) -> dict[str, Any]:
    """The JSON body System One is sent for one question about the approved rows."""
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


def answer_of(response: object, prompt: Prompt, model: str) -> Answer:
    """The decision in System One's reply, or AiError when it is not one the prompt offered."""
    try:
        found = response["answers"][prompt.question]  # type: ignore[index]
        choice = str(found["choice"])
    except (KeyError, TypeError):
        raise Unreadable("TypeSafe answered without a choice.") from None
    if choice not in prompt.choices:
        raise Unreadable("TypeSafe answered with a choice the step did not offer.")
    raw = found.get("probabilities") if isinstance(found, dict) else None
    probabilities = {
        str(name): float(value)
        for name, value in (raw.items() if isinstance(raw, dict) else [])
        if confidence_of(value) is not None
    }
    confidence = confidence_of(found.get("confidence", probabilities.get(choice)))
    answered = response.get("model") if isinstance(response, dict) else None
    return Answer(
        choice=choice,
        confidence=confidence,
        reason=None,
        model=str(answered or model),
        probabilities=probabilities,
    )


class TypeSafeClient:
    """TypeSafe's System One with the run's key, which it never shows."""

    provider = PROVIDER

    def __init__(
        self,
        key: ProviderKey,
        model: str = "jev-latest",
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
            # Binding to 0.0.0.0 reaches the host over IPv4 only.
            transport=transport or httpx.HTTPTransport(local_address="0.0.0.0"),
            timeout=timeout,
            headers={"User-Agent": f"crosswalk-runtime/{VERSION}"},
        )

    def __repr__(self) -> str:
        return f"TypeSafeClient(model={self.model!r})"

    def close(self) -> None:
        self._http.close()

    def decide(self, prompt: Prompt, payload: Outbound) -> Answer:
        if prompt.writes:
            raise AiError(
                "System One only chooses among the answers a step offers, so it cannot write the "
                "value Extract asks for. Choose a model that writes its answer."
            )
        approved = checked(payload, self.provider, self.model)
        body = json.dumps(request_body(prompt, approved, self.model), ensure_ascii=False)
        return with_retries(lambda: self._once(prompt, body), provider=PROVIDER, sleep=self._sleep)

    def _once(self, prompt: Prompt, body: str) -> Answer:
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
        if status in RETRY_STATUSES:
            raise Retry(f"it answered {status}", retry_after_of(response.headers))
        if status >= 400:
            raise AiError(f"TypeSafe refused the request (HTTP {status}).")
        try:
            parsed = response.json()
        except ValueError:
            raise Retry("its answer was not JSON") from None
        return answer_of(parsed, prompt, self.model)
