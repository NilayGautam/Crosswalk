"""Claude models through the official Anthropic SDK and its Messages API.

Each question is one request whose answer is held to a JSON schema with
structured output: the choice, from the prompt's choices only, a confidence
between 0 and 1, and the reason, a short sentence or, for a model that
explains its decisions, a full description. The SDK's own retries are off,
so every provider is tried again in the same way, by `with_retries`.
"""

from __future__ import annotations

import json
import os
import time
from typing import Any

import anthropic
import httpx2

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
from crosswalk_runtime.ai.registry import registry
from crosswalk_runtime.outbound import Outbound

PROVIDER = "anthropic"
# The header Anthropic reads the workspace from, for a key that belongs to the whole organization.
WORKSPACE_HEADER = "anthropic-workspace-id"
# Room for the model's thinking and its answer; a reply never needs more.
MAX_TOKENS = 16000
TIMEOUT_SECONDS = 120.0
# A stand-in for the Messages API on this machine, for tests that run the real command.
URL_FOR_TESTS = "CROSSWALK_ANTHROPIC_URL"
_LOCAL_HOSTS = frozenset({"127.0.0.1", "localhost"})


def base_url() -> str | None:
    """Where Claude is asked: Anthropic's own address (None), or a stand-in on this machine.

    The stand-in is read from CROSSWALK_ANTHROPIC_URL and taken only when it
    is on this machine, so a key is never sent anywhere else by mistake.
    """
    wanted = os.environ.get(URL_FOR_TESTS)
    if not wanted:
        return None
    if httpx2.URL(wanted).host not in _LOCAL_HOSTS:
        raise AiError(f"{URL_FOR_TESTS} must be an address on this machine.")
    return wanted


def answer_schema(prompt: Prompt) -> dict[str, Any]:
    # A prompt the AI answers in its own words takes any text, empty for none.
    choice: dict[str, Any] = (
        {"type": "string"} if prompt.writes else {"type": "string", "enum": list(prompt.choices)}
    )
    return {
        "type": "object",
        "properties": {
            "choice": choice,
            "confidence": {"type": "number"},
            "reason": {"type": "string"},
        },
        "required": ["choice", "confidence", "reason"],
        "additionalProperties": False,
    }


def system_text(prompt: Prompt, explains: bool) -> str:
    reason = (
        "a full description of how you decided, naming the evidence for and against"
        if explains and not prompt.brief
        else "one short sentence saying why"
    )
    if prompt.writes:
        offered = "Write the answer as the choice, or leave the choice empty when there is none."
    else:
        choices = "\n".join(f"- {name}: {meaning}" for name, meaning in prompt.choices.items())
        offered = f"Choose exactly one of these:\n{choices}"
    return (
        f"{prompt.task}\n\n{prompt.instructions}\n\n{offered}\n\n"
        "Answer with the choice, your confidence in it as a number from 0 to 1, and as the "
        f"reason, {reason}. Values that start with tok_ are tokens that stand for a value you "
        "are not shown: two equal tokens stand for equal values, and nothing more can be read "
        "from them."
    )


def user_text(payload: Outbound) -> str:
    data: dict[str, Any] = {"rows": rows_of(payload)}
    tokens = tokens_of(payload)
    if tokens:
        data["columns_sent_as_tokens"] = tokens
    return json.dumps(data, ensure_ascii=False)


class AnthropicClient:
    """One Claude model with the run's key, which it never shows."""

    provider = PROVIDER

    def __init__(
        self,
        key: ProviderKey,
        model: str,
        *,
        http_client: httpx2.Client | None = None,
        sleep: Sleep = time.sleep,
        timeout: float = TIMEOUT_SECONDS,
    ) -> None:
        found = registry().find(PROVIDER, model)
        if found is None:
            raise AiError("The step chose a Claude model Crosswalk does not offer.")
        self.model = model
        self._explains = found.explains
        self._sleep = sleep
        workspace = key.workspace_id
        stand_in = base_url()
        self._client = anthropic.Anthropic(
            api_key=key.reveal(),
            **({} if stand_in is None else {"base_url": stand_in}),
            max_retries=0,
            timeout=timeout,
            default_headers=None if workspace is None else {WORKSPACE_HEADER: workspace},
            **({} if http_client is None else {"http_client": http_client}),
        )

    def __repr__(self) -> str:
        return f"AnthropicClient(model={self.model!r})"

    def close(self) -> None:
        self._client.close()

    def decide(self, prompt: Prompt, payload: Outbound) -> Answer:
        approved = checked(payload, self.provider, self.model)
        system = system_text(prompt, self._explains)
        content = user_text(approved)
        return with_retries(
            lambda: self._once(prompt, system, content), provider=PROVIDER, sleep=self._sleep
        )

    def _once(self, prompt: Prompt, system: str, content: str) -> Answer:
        try:
            response = self._client.messages.create(
                model=self.model,
                max_tokens=MAX_TOKENS,
                system=system,
                messages=[{"role": "user", "content": content}],
                output_config={"format": {"type": "json_schema", "schema": answer_schema(prompt)}},
            )
        except anthropic.APIStatusError as error:
            status = error.status_code
            if status in (401, 403):
                raise key_refused(PROVIDER) from None
            if status in RETRY_STATUSES:
                wait = retry_after_of(error.response.headers)
                raise Retry(f"it answered {status}", wait) from None
            raise AiError(f"Anthropic refused the request (HTTP {status}).") from None
        except anthropic.APITimeoutError:
            raise Retry("it timed out") from None
        except anthropic.APIConnectionError:
            raise Retry("the connection failed") from None
        except anthropic.APIError:
            raise AiError("Anthropic's answer could not be read.") from None
        if response.stop_reason == "refusal":
            raise AiError(f"{self.model} declined to answer one of the step's questions.")
        if response.stop_reason == "max_tokens":
            raise AiError(f"{self.model} ran out of room before it answered.")
        text = next((block.text for block in response.content if block.type == "text"), None)
        try:
            parsed = json.loads(text or "")
            choice = str(parsed["choice"])
        except (ValueError, KeyError, TypeError):
            raise Unreadable("Anthropic answered in a form the step cannot read.") from None
        if not prompt.writes and choice not in prompt.choices:
            raise Unreadable("Anthropic answered with a choice the step did not offer.")
        reason = parsed.get("reason")
        return Answer(
            choice=choice,
            confidence=confidence_of(parsed.get("confidence")),
            reason=None if reason is None else str(reason),
            model=str(response.model or self.model),
            input_tokens=int(response.usage.input_tokens or 0),
            output_tokens=int(response.usage.output_tokens or 0),
        )
