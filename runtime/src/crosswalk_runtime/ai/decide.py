"""Many questions to one model: concurrent, bounded, answered in order, and cached.

`decide_all` asks a client about each payload, with at most `workers` calls
going at once and no more than twice that many waiting, and gives the
answers back in the order the payloads came, as the research pipeline this
grew from does. A payload whose answer is in the cache is not asked again.
A failure stops the work at that payload, after every earlier answer has
been kept, and the cache is written whenever the work stops, with any later
answer that had already come back, so a run stopped at a provider's daily
limit asks none of them again.

The AI steps ask through it: Classify and Extract, which read one card, in
templates/ai_rows.py, and the AI matcher, which reads two, in
templates/ai_match.py. Each gates every row first, then asks `decide_all`
about the distinct ones.
"""

from __future__ import annotations

import threading
from collections import deque
from collections.abc import Callable, Iterable, Iterator
from concurrent.futures import Future, ThreadPoolExecutor

from crosswalk_runtime.ai.base import (
    PROVIDER_NAMES,
    AiClient,
    AiError,
    Answer,
    Prompt,
    Unreadable,
)
from crosswalk_runtime.ai.cache import AnswerCache
from crosswalk_runtime.ai.keys import AiKeys
from crosswalk_runtime.ai.registry import RunModel
from crosswalk_runtime.outbound import Outbound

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
        # Answers whose provider said what they cost, and the tokens of the rest, which the
        # registry prices.
        self._reported = 0.0
        self._unpriced = [0, 0, 0]

    def decide(self, prompt: Prompt, payload: Outbound) -> Answer:
        try:
            answer = self._client.decide(prompt, payload)
        except Unreadable:
            answer = Answer(choice=self._unreadable, confidence=None, reason=None, model=self.model)
        with self._lock:
            self.asked += 1
            self.input_tokens += answer.input_tokens
            self.output_tokens += answer.output_tokens
            if answer.cost is None:
                self._unpriced[0] += 1
                self._unpriced[1] += answer.input_tokens
                self._unpriced[2] += answer.output_tokens
            else:
                self._reported += answer.cost
        return answer

    def cost(self, model: RunModel | None) -> float | None:
        """What the questions really asked cost: the provider's own figure where it gave one,
        and the registry's price for the rest. None when some answer has no price."""
        asked, input_tokens, output_tokens = self._unpriced
        if asked == 0:
            return self._reported
        rest = None if model is None else model.cost(input_tokens, output_tokens, asked)
        return None if rest is None else self._reported + rest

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
        for key, item in window:
            if isinstance(item, Future) and not item.cancelled() and item.exception() is None:
                cache.put(key, item.result())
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
    # Imported here: each loads its provider's library, which a run with no AI step never needs.
    if provider == "anthropic":
        from crosswalk_runtime.ai.claude import AnthropicClient

        return AnthropicClient(key, model)
    if provider == "openrouter":
        from crosswalk_runtime.ai.openrouter import OpenRouterClient

        return OpenRouterClient(key, model)
    raise AiError("The step chose a provider Crosswalk does not call.")
