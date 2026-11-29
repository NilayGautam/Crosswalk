"""Many questions to one model: concurrent, bounded, answered in order, and cached.

`decide_all` asks a client about each payload, with at most `workers` calls
going at once and no more than twice that many waiting, and gives the
answers back in the order the payloads came, as `_iter_jev_responses` does
in the research pipeline. A payload whose answer is in the cache is not
asked again. A failure stops the work at that payload, after every earlier
answer has been kept, and the cache is written whenever the work stops.

`ask_rows` is the one way in from an AI step: the gate, then the client,
then the answers, for a step that reads one card, as Classify will. The AI
matcher reads two cards and asks through templates/ai_match.py, which uses
`decide_all` the same way.
"""

from __future__ import annotations

import threading
from collections import deque
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from concurrent.futures import Future, ThreadPoolExecutor
from pathlib import Path

from crosswalk_runtime.ai.base import (
    PROVIDER_NAMES,
    AiClient,
    AiError,
    Answer,
    Prompt,
    Unreadable,
)
from crosswalk_runtime.ai.cache import AnswerCache
from crosswalk_runtime.ai.claude import AnthropicClient
from crosswalk_runtime.ai.keys import AiKeys
from crosswalk_runtime.ai.typesafe import TypeSafeClient
from crosswalk_runtime.outbound import AiStep, CardRows, Outbound, StepChoice, TokenKey, gate

WORKERS = 4


class Counted:
    """A client that counts the questions it was really asked, and the tokens they took.

    An answer that is not one of the prompt's choices in a form that reads is
    given back as an answer whose choice is `unreadable`, which each step
    reads in its own way, rather than failing the run: the AI matcher as no
    candidate, the judge as unsure, and Classify and Extract as a blank.
    """

    def __init__(self, client: AiClient, unreadable: str = "") -> None:
        self.provider = client.provider
        self.model = client.model
        self._client = client
        self._unreadable = unreadable
        self._lock = threading.Lock()
        self.asked = 0
        self.input_tokens = 0
        self.output_tokens = 0

    def decide(self, prompt: Prompt, payload: Outbound) -> Answer:
        try:
            answer = self._client.decide(prompt, payload)
        except Unreadable:
            answer = Answer(choice=self._unreadable, confidence=None, reason=None, model=self.model)
        with self._lock:
            self.asked += 1
            self.input_tokens += answer.input_tokens
            self.output_tokens += answer.output_tokens
        return answer

    def close(self) -> None:
        close = getattr(self._client, "close", None)
        if close is not None:
            close()


def decide_all(
    client: AiClient,
    prompt: Prompt,
    payloads: Iterable[Outbound],
    cache: AnswerCache,
    *,
    workers: int = WORKERS,
) -> Iterator[Answer]:
    """Each payload's answer, in the payloads' order, asking only those the cache lacks."""
    workers = max(1, int(workers))
    limit = workers * 2
    items = iter(payloads)
    window: deque[tuple[str, Future[Answer] | Answer]] = deque()
    pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="crosswalk-ai")

    def fill() -> None:
        while len(window) < limit:
            payload = next(items, None)
            if payload is None:
                return
            key = cache.key(prompt, payload)
            kept = cache.get(key)
            if kept is None:
                window.append((key, pool.submit(client.decide, prompt, payload)))
            else:
                window.append((key, kept))

    try:
        fill()
        while window:
            key, item = window.popleft()
            if isinstance(item, Future):
                answer = item.result()
                cache.put(key, answer)
            else:
                answer = item
            fill()
            yield answer
    finally:
        pool.shutdown(wait=True, cancel_futures=True)
        cache.save()


ClientFactory = Callable[[str, str, AiKeys], AiClient]


def make_client(provider: str, model: str, keys: AiKeys) -> AiClient:
    """The client for a step's provider and model, with the key the run was handed."""
    key = keys.get(provider)
    if key is None:
        name = PROVIDER_NAMES.get(provider, provider)
        raise AiError(
            f"This run was not handed your {name} key. Add one on the AI keys page, then press "
            "Run again."
        )
    if provider == "anthropic":
        return AnthropicClient(key, model)
    if provider == "typesafe":
        return TypeSafeClient(key, model)
    raise AiError("The step chose a provider Crosswalk does not call.")


def ask_rows(
    step: AiStep,
    requested: Sequence[str],
    card: CardRows,
    rows: Sequence[int] | None,
    choices: Mapping[str, StepChoice],
    token_key: TokenKey,
    prompt: Prompt,
    keys: AiKeys,
    work: Path,
    *,
    workers: int = WORKERS,
    client_factory: ClientFactory = make_client,
) -> list[Answer]:
    """One answer per row, each row sent alone through the gate."""
    choice = choices.get(step.step_id)
    picked = range(card.state.height) if rows is None else rows
    # The whole set is gated first, so nothing is sent unless every row may be.
    gate(step, requested, card, picked, choices, token_key)
    assert choice is not None and choice.provider is not None and choice.model is not None
    client = client_factory(choice.provider, choice.model, keys)
    cache = AnswerCache(work, choice.provider, choice.model)
    payloads = (gate(step, requested, card, [row], choices, token_key) for row in picked)
    try:
        return list(decide_all(client, prompt, payloads, cache, workers=workers))
    finally:
        close = getattr(client, "close", None)
        if close is not None:
            close()
