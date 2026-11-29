"""The AI client, the keys a run is handed, and the answers kept, with fake providers only.

No test reaches a real provider: TypeSafe is answered by an httpx mock
transport and Anthropic by an httpx2 one under the real SDK, so the SDK's own
errors are what the client sees. Every key and value here is made up, and
the leak tests check that none reaches an error, the cache, or a repr.
"""

from __future__ import annotations

import copy
import json
import pickle
import threading
import time
import traceback
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import httpx2
import polars as pl
import pytest

import crosswalk_runtime.ai.cache as ai_cache
from crosswalk_runtime import PlanError
from crosswalk_runtime.ai import (
    AiError,
    AiKeys,
    Answer,
    AnswerCache,
    AnthropicClient,
    KeyRefused,
    Prompt,
    ProviderKey,
    TypeSafeClient,
    ask_rows,
    decide_all,
    make_client,
    providers_needed,
    registry,
)
from crosswalk_runtime.ai.base import with_retries
from crosswalk_runtime.outbound import AiStep, CardRows, Outbound, StepChoice, TokenKey, gate
from crosswalk_runtime.table import State

TYPESAFE_KEY = "ts-made-up-key-9f3c2a7d1e5b4c8a"
ANTHROPIC_KEY = "sk-ant-made-up-key-4b7e1d9c2f6a8e3b"
SECRET = "Quillfeather Zantovic"
TOKEN_KEY = TokenKey(bytes(range(32)))
STEP = AiStep("ai1", "Step 1 on firms.csv (Classify)")

PROMPT = Prompt(
    question="kind",
    task="Classify this firm by what kind of entity it is.",
    instructions="Choose one kind.",
    choices={"bank": "A bank or other lender.", "other": "Anything else."},
    prompt_version="1.0.0",
    template_version="1",
)


def card(*names: str) -> CardRows:
    frame = pl.DataFrame({"firm": list(names), "sector": ["finance"] * len(names)})
    return CardRows(State(frame, {"firm": "firm", "sector": "sector"}), frozenset())


def choices(provider: str, model: str, **columns: str) -> dict[str, StepChoice]:
    return {"ai1": StepChoice(provider, model, columns or {"firm": "value"})}


def outbound(provider: str = "typesafe", model: str = "jev-latest", name: str = SECRET) -> Outbound:
    return gate(STEP, ["firm"], card(name), None, choices(provider, model), TOKEN_KEY)


def no_sleep(waits: list[float]) -> Callable[[float], None]:
    return waits.append


def told(error: BaseException) -> str:
    """Everything a traceback of the error would print, causes and context included."""
    return "".join(traceback.format_exception(error))


def assert_hidden(text: str) -> None:
    assert TYPESAFE_KEY not in text
    assert ANTHROPIC_KEY not in text
    assert SECRET not in text


# The registry


def test_the_registry_is_the_one_the_contract_writes() -> None:
    models = registry()
    assert models.version >= 1
    assert models.find("typesafe", "jev-latest").tier == "system1"
    assert models.find("anthropic", "claude-haiku-5-5").tier == "cheaper"
    opus = models.find("anthropic", "claude-opus-5-5")
    assert opus.tier == "expensive" and opus.explains
    assert opus.cost(1_000_000, 1_000_000, 1) == pytest.approx(
        opus.input_per_million + opus.output_per_million
    )
    # TypeSafe's price is not confirmed, so its cost is unknown rather than guessed.
    assert models.find("typesafe", "jev-latest").cost(0, 0, 10) is None
    assert models.find("openai", "claude-opus-5-5") is None


# The keys a run is handed


def run_command(**extra: Any) -> dict[str, Any]:
    return {"type": "run", "runId": "r1", "plan": {}, "datasets": [], "resume": None, **extra}


def test_keys_are_taken_off_the_run_command_and_never_shown() -> None:
    command = run_command(
        aiKeys={
            "anthropic": {"apiKey": ANTHROPIC_KEY, "workspaceId": "wrkspc_abc"},
            "typesafe": {"apiKey": TYPESAFE_KEY},
        }
    )
    keys = AiKeys.take(command)
    assert "aiKeys" not in command
    assert keys.providers == {"anthropic", "typesafe"}
    assert keys.get("anthropic").reveal() == ANTHROPIC_KEY
    assert keys.get("anthropic").workspace_id == "wrkspc_abc"
    for shown in (repr(keys), str(keys), repr(keys.get("typesafe")), f"{keys.get('anthropic')}"):
        assert_hidden(shown)
    for attempt in (pickle.dumps, copy.copy, copy.deepcopy):
        with pytest.raises(TypeError):
            attempt(keys)
        with pytest.raises(TypeError):
            attempt(keys.get("typesafe"))
    with pytest.raises(TypeError):
        keys.get("typesafe")._secret = "changed"  # type: ignore[misc]
    keys.forget()
    assert not keys
    assert keys.get("anthropic") is None


def test_a_run_command_without_keys_has_none_and_a_damaged_one_is_refused_plainly() -> None:
    assert not AiKeys.take(run_command())
    for damaged in (
        {"openai": {"apiKey": TYPESAFE_KEY}},
        {"typesafe": TYPESAFE_KEY},
        {"typesafe": {"apiKey": ""}},
        {"anthropic": {"apiKey": ANTHROPIC_KEY, "workspaceId": 3}},
    ):
        command = run_command(aiKeys=damaged)
        with pytest.raises(ValueError) as error:
            AiKeys.take(command)
        assert "aiKeys" not in command
        assert_hidden(told(error.value))


def test_the_providers_a_plan_needs_are_those_of_its_ai_steps() -> None:
    plan = {
        "cards": [{"steps": [{"id": "c1", "tool": "classify"}, {"id": "k1", "tool": "keep"}]}],
        "runChoices": {
            "aiSteps": {
                "c1": {"provider": "typesafe", "model": "jev-latest", "columns": []},
                "gone": {"provider": "anthropic", "model": "claude-opus-5-5", "columns": []},
                "k1": {"provider": None, "model": None, "columns": []},
            }
        },
    }
    assert providers_needed(plan) == {"typesafe"}
    assert providers_needed({"cards": []}) == frozenset()


def test_a_client_is_made_only_with_the_key_the_run_was_handed() -> None:
    keys = AiKeys({"typesafe": ProviderKey(TYPESAFE_KEY)})
    assert isinstance(make_client("typesafe", "jev-latest", keys), TypeSafeClient)
    with pytest.raises(AiError, match="not handed your Anthropic key"):
        make_client("anthropic", "claude-opus-5-5", keys)
    with pytest.raises(AiError, match="does not offer"):
        AnthropicClient(ProviderKey(ANTHROPIC_KEY), "claude-made-up")


# TypeSafe's System One


def typesafe_reply(choice: str = "bank", **answer: Any) -> httpx.Response:
    body = {
        "model": "jev-2026-11",
        "answers": {
            "kind": {"choice": choice, "probabilities": {"bank": 0.9, "other": 0.1}, **answer}
        },
    }
    return httpx.Response(200, json=body)


class Recorder:
    """A fake provider: answers each request in turn and keeps what it was sent."""

    def __init__(self, *answers: Callable[[], Any]) -> None:
        self.answers = list(answers)
        self.requests: list[Any] = []

    def __call__(self, request: Any) -> Any:
        self.requests.append(request)
        return self.answers.pop(0)()


def typesafe(recorder: Recorder, waits: list[float] | None = None) -> TypeSafeClient:
    return TypeSafeClient(
        ProviderKey(TYPESAFE_KEY),
        transport=httpx.MockTransport(recorder),
        sleep=no_sleep([] if waits is None else waits),
    )


def test_typesafe_is_sent_the_system_one_request_with_the_key_as_a_bearer_token() -> None:
    recorder = Recorder(typesafe_reply)
    answer = typesafe(recorder).decide(PROMPT, outbound())
    [request] = recorder.requests
    assert request.method == "POST"
    assert str(request.url) == "https://api.typesafe.ai/v1/systemone"
    assert request.headers["authorization"] == f"Bearer {TYPESAFE_KEY}"
    assert request.headers["content-type"] == "application/json"
    assert json.loads(request.content) == {
        "model": "jev-latest",
        "state": {
            "task": PROMPT.task,
            "rows": [{"firm": SECRET}],
            "prompt_version": "1.0.0",
        },
        "questions": {
            "kind": {
                "type": "choice",
                "instructions": "Choose one kind.",
                "criteria": dict(PROMPT.choices),
            }
        },
    }
    # The confidence is the choice's probability when the answer gives none.
    assert answer == Answer(
        choice="bank",
        confidence=0.9,
        reason=None,
        model="jev-2026-11",
        probabilities={"bank": 0.9, "other": 0.1},
    )


def test_typesafe_is_told_which_columns_are_tokens() -> None:
    recorder = Recorder(typesafe_reply)
    payload = gate(
        STEP,
        ["firm"],
        card(SECRET),
        None,
        choices("typesafe", "jev-latest", firm="tokens"),
        TOKEN_KEY,
    )
    typesafe(recorder).decide(PROMPT, payload)
    state = json.loads(recorder.requests[0].content)["state"]
    assert state["columns_sent_as_tokens"] == ["firm"]
    assert state["rows"] == [{"firm": TOKEN_KEY.token(SECRET)}]
    assert SECRET not in recorder.requests[0].content.decode()


@pytest.mark.parametrize("status", [429, 500, 502, 503, 529])
def test_typesafe_is_tried_again_when_busy_or_failing_on_its_side(status: int) -> None:
    waits: list[float] = []
    recorder = Recorder(lambda: httpx.Response(status, text="busy"), typesafe_reply)
    assert typesafe(recorder, waits).decide(PROMPT, outbound()).choice == "bank"
    assert len(recorder.requests) == 2
    assert len(waits) == 1 and 0 < waits[0] <= 30


def test_typesafe_waits_as_long_as_it_asks_and_retries_a_dropped_connection() -> None:
    waits: list[float] = []

    def dropped() -> httpx.Response:
        raise httpx.ConnectError("dropped")

    recorder = Recorder(
        lambda: httpx.Response(429, headers={"retry-after": "7"}),
        dropped,
        lambda: httpx.Response(200, text="not json"),
        typesafe_reply,
    )
    assert typesafe(recorder, waits).decide(PROMPT, outbound()).choice == "bank"
    assert len(recorder.requests) == 4
    assert waits[0] == 7


@pytest.mark.parametrize("status", [401, 403])
def test_typesafe_refusing_the_key_is_not_tried_again_and_says_to_add_it(status: int) -> None:
    waits: list[float] = []
    recorder = Recorder(lambda: httpx.Response(status, text=f"bad key {TYPESAFE_KEY} for {SECRET}"))
    with pytest.raises(KeyRefused) as error:
        typesafe(recorder, waits).decide(PROMPT, outbound())
    assert str(error.value) == (
        "TypeSafe did not accept your key. Add it again on the AI keys page, then press Run again."
    )
    assert len(recorder.requests) == 1 and waits == []
    assert_hidden(told(error.value))


def test_typesafe_failing_never_shows_the_key_or_a_value() -> None:
    echo = f"Unprocessable: {SECRET} with key {TYPESAFE_KEY}"
    cases: list[Callable[[], Any]] = [
        lambda: httpx.Response(422, text=echo),
        lambda: httpx.Response(200, json={"answers": {"kind": {"choice": SECRET}}}),
        lambda: httpx.Response(200, json={"nothing": echo}),
    ]
    for case in cases:
        with pytest.raises(AiError) as error:
            typesafe(Recorder(case)).decide(PROMPT, outbound())
        assert_hidden(told(error.value))
        assert_hidden(told(error.value))
    always_busy = Recorder(*[lambda: httpx.Response(503, text=echo)] * 8)
    with pytest.raises(AiError, match="could not be reached after 8 tries") as error:
        typesafe(always_busy).decide(PROMPT, outbound())
    assert_hidden(told(error.value))
    assert len(always_busy.requests) == 8
    assert_hidden(repr(typesafe(Recorder())))


def test_a_client_sends_only_what_the_gate_approved_for_its_model() -> None:
    client = typesafe(Recorder())
    with pytest.raises(TypeError, match="only what the outbound gate approved"):
        client.decide(PROMPT, {"firm": SECRET})  # type: ignore[arg-type]
    with pytest.raises(AiError, match="does not call"):
        client.decide(PROMPT, outbound("anthropic", "claude-haiku-5-5"))


# Anthropic, under the real SDK


def message(text: str, *, stop: str = "end_turn") -> httpx2.Response:
    return httpx2.Response(
        200,
        json={
            "id": "msg_1",
            "type": "message",
            "role": "assistant",
            "model": "claude-haiku-5-5",
            "content": [{"type": "text", "text": text}],
            "stop_reason": stop,
            "stop_sequence": None,
            "usage": {"input_tokens": 120, "output_tokens": 30},
        },
    )


def decided(choice: str = "other") -> httpx2.Response:
    return message(json.dumps({"choice": choice, "confidence": 0.75, "reason": "Not a lender."}))


def anthropic_error(status: int, kind: str, text: str = "nope") -> Callable[[], httpx2.Response]:
    body = {"type": "error", "error": {"type": kind, "message": text}}
    return lambda: httpx2.Response(status, json=body)


def claude(
    recorder: Recorder,
    model: str = "claude-haiku-5-5",
    waits: list[float] | None = None,
    workspace: str | None = None,
) -> AnthropicClient:
    return AnthropicClient(
        ProviderKey(ANTHROPIC_KEY, workspace),
        model,
        http_client=httpx2.Client(transport=httpx2.MockTransport(recorder)),
        sleep=no_sleep([] if waits is None else waits),
    )


def test_anthropic_is_asked_through_the_messages_api_with_an_answer_schema() -> None:
    recorder = Recorder(decided)
    payload = outbound("anthropic", "claude-haiku-5-5")
    answer = claude(recorder, workspace="wrkspc_abc").decide(PROMPT, payload)
    [request] = recorder.requests
    assert request.url.path == "/v1/messages"
    # The SDK sends the key in one of its two headers; this version uses a bearer token.
    sent = request.headers.get("x-api-key") or request.headers["authorization"]
    assert sent.removeprefix("Bearer ") == ANTHROPIC_KEY
    assert request.headers["anthropic-workspace-id"] == "wrkspc_abc"
    body = json.loads(request.content)
    assert body["model"] == "claude-haiku-5-5"
    assert json.loads(body["messages"][0]["content"]) == {"rows": [{"firm": SECRET}]}
    schema = body["output_config"]["format"]["schema"]
    assert schema["properties"]["choice"]["enum"] == ["bank", "other"]
    assert PROMPT.task in body["system"]
    assert "one short sentence" in body["system"]
    assert answer == Answer(
        choice="other",
        confidence=0.75,
        reason="Not a lender.",
        model="claude-haiku-5-5",
        input_tokens=120,
        output_tokens=30,
    )


def test_anthropic_writes_its_own_answer_for_a_prompt_that_asks_for_text() -> None:
    written = Prompt(
        question="value",
        task="Find one field in the row: the city.",
        instructions="Write it as text.",
        choices={},
        prompt_version="1",
        template_version="1",
        answer="text",
    )
    recorder = Recorder(lambda: decided("Springfield"))
    answer = claude(recorder).decide(written, outbound("anthropic", "claude-haiku-5-5"))
    body = json.loads(recorder.requests[0].content)
    assert body["output_config"]["format"]["schema"]["properties"]["choice"] == {"type": "string"}
    assert "leave the choice empty when there is none" in body["system"]
    assert "Choose exactly one" not in body["system"]
    assert answer.choice == "Springfield"
    assert written.parts()["answer"] == "text" and "answer" not in PROMPT.parts()


def test_the_expensive_model_is_asked_for_a_full_description() -> None:
    recorder = Recorder(decided)
    claude(recorder, "claude-opus-5-5").decide(PROMPT, outbound("anthropic", "claude-opus-5-5"))
    assert "a full description" in json.loads(recorder.requests[0].content)["system"]


@pytest.mark.parametrize(
    ("status", "kind"),
    [(429, "rate_limit_error"), (500, "api_error"), (529, "overloaded_error")],
)
def test_anthropic_is_tried_again_on_rate_limits_and_its_own_failures(
    status: int, kind: str
) -> None:
    waits: list[float] = []
    recorder = Recorder(anthropic_error(status, kind), decided)
    payload = outbound("anthropic", "claude-haiku-5-5")
    assert claude(recorder, waits=waits).decide(PROMPT, payload).choice == "other"
    assert len(recorder.requests) == 2 and len(waits) == 1


@pytest.mark.parametrize(
    ("status", "kind"), [(401, "authentication_error"), (403, "permission_error")]
)
def test_anthropic_refusing_the_key_is_not_tried_again_and_says_to_add_it(
    status: int, kind: str
) -> None:
    waits: list[float] = []
    recorder = Recorder(anthropic_error(status, kind, f"invalid x-api-key {ANTHROPIC_KEY}"))
    with pytest.raises(KeyRefused, match=r"Anthropic did not accept your key\. Add it again"):
        claude(recorder, waits=waits).decide(PROMPT, outbound("anthropic", "claude-haiku-5-5"))
    assert len(recorder.requests) == 1 and waits == []


def test_anthropic_failing_never_shows_the_key_or_a_value() -> None:
    payload = outbound("anthropic", "claude-haiku-5-5")
    echo = f"{SECRET} {ANTHROPIC_KEY}"
    cases: list[Callable[[], httpx2.Response]] = [
        anthropic_error(400, "invalid_request_error", echo),
        lambda: message(echo),
        lambda: message(json.dumps({"choice": SECRET, "confidence": 1, "reason": echo})),
        lambda: message("", stop="refusal"),
        lambda: message("{", stop="max_tokens"),
    ]
    for case in cases:
        with pytest.raises(AiError) as error:
            claude(Recorder(case)).decide(PROMPT, payload)
        assert_hidden(told(error.value))
        assert_hidden(told(error.value))

    def dropped(_request: Any) -> httpx2.Response:
        raise httpx2.ConnectError(f"dropped while sending {SECRET}")

    waits: list[float] = []
    client = AnthropicClient(
        ProviderKey(ANTHROPIC_KEY),
        "claude-haiku-5-5",
        http_client=httpx2.Client(transport=httpx2.MockTransport(dropped)),
        sleep=no_sleep(waits),
    )
    with pytest.raises(AiError, match="could not be reached") as error:
        client.decide(PROMPT, payload)
    assert_hidden(told(error.value))
    assert len(waits) == 7
    assert_hidden(repr(client))


def test_retries_stop_at_once_on_anything_but_a_retry() -> None:
    calls: list[int] = []

    def refuse() -> Answer:
        calls.append(1)
        raise KeyRefused("refused")

    with pytest.raises(KeyRefused):
        with_retries(refuse, provider="typesafe", sleep=no_sleep([]))
    assert calls == [1]


# Many questions at once


class FakeClient:
    """A provider that answers by the firm's name, after a wait, counting calls at once."""

    provider = "typesafe"
    model = "jev-latest"

    def __init__(
        self, wait: Callable[[str], float] = lambda _name: 0.0, fail_on: str | None = None
    ):
        self.wait = wait
        self.fail_on = fail_on
        self.calls: list[str] = []
        self.going = 0
        self.most = 0
        self._lock = threading.Lock()

    def decide(self, prompt: Prompt, payload: Outbound) -> Answer:
        name = str(payload.rows[0][0])
        with self._lock:
            self.calls.append(name)
            self.going += 1
            self.most = max(self.most, self.going)
        try:
            time.sleep(self.wait(name))
            if name == self.fail_on:
                raise AiError("The fake provider failed.")
            return Answer(choice="bank", confidence=1.0, reason=f"about {name}", model=self.model)
        finally:
            with self._lock:
                self.going -= 1


NAMES = [f"Firm {number:02d}" for number in range(20)]


def payloads(names: list[str] = NAMES) -> list[Outbound]:
    return [outbound(name=name) for name in names]


def test_many_questions_go_at_most_workers_at_once_and_come_back_in_order(tmp_path: Path) -> None:
    # Earlier firms take longer, so answers finish out of order.
    client = FakeClient(wait=lambda name: (20 - int(name[-2:])) * 0.002)
    cache = AnswerCache(tmp_path, "typesafe", "jev-latest")
    answers = list(decide_all(client, PROMPT, payloads(), cache, workers=3))
    assert [answer.reason for answer in answers] == [f"about {name}" for name in NAMES]
    assert 1 < client.most <= 3
    assert sorted(client.calls) == NAMES


def test_one_worker_asks_one_question_at_a_time(tmp_path: Path) -> None:
    client = FakeClient(wait=lambda _name: 0.001)
    cache = AnswerCache(tmp_path, "typesafe", "jev-latest")
    assert len(list(decide_all(client, PROMPT, payloads(NAMES[:6]), cache, workers=1))) == 6
    assert client.most == 1


# The cache


def test_an_interrupted_run_resumes_from_its_checkpoint_without_asking_again(
    tmp_path: Path,
) -> None:
    first = FakeClient(fail_on="Firm 12")
    cache = AnswerCache(tmp_path, "typesafe", "jev-latest", every=5)
    got: list[Answer] = []
    with pytest.raises(AiError):
        for answer in decide_all(first, PROMPT, payloads(), cache, workers=2):
            got.append(answer)
            if len(got) == 10:
                # A checkpoint is on disk while the work is still going.
                saved = json.loads(cache.path.read_text(encoding="utf-8"))
                assert len(saved["entries"]) == 10
    assert len(got) == 12
    # Every answer before the failure was kept when the work stopped.
    assert len(json.loads(cache.path.read_text(encoding="utf-8"))["entries"]) >= 12

    again = FakeClient()
    resumed = list(
        decide_all(again, PROMPT, payloads(), AnswerCache(tmp_path, "typesafe", "jev-latest"))
    )
    assert [answer.reason for answer in resumed] == [f"about {name}" for name in NAMES]
    assert "Firm 11" not in again.calls
    assert "Firm 12" in again.calls
    assert len(again.calls) <= 8

    third = FakeClient()
    list(decide_all(third, PROMPT, payloads(), AnswerCache(tmp_path, "typesafe", "jev-latest")))
    assert third.calls == []


def test_a_new_cache_version_or_prompt_version_asks_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    list(
        decide_all(
            FakeClient(),
            PROMPT,
            payloads(NAMES[:4]),
            AnswerCache(tmp_path, "typesafe", "jev-latest"),
        )
    )

    bumped_prompt = Prompt(**{**PROMPT.__dict__, "prompt_version": "1.0.1"})
    asked = FakeClient()
    cache = AnswerCache(tmp_path, "typesafe", "jev-latest")
    list(decide_all(asked, bumped_prompt, payloads(NAMES[:4]), cache))
    assert len(asked.calls) == 4

    bumped_template = Prompt(**{**PROMPT.__dict__, "template_version": "2"})
    asked = FakeClient()
    list(
        decide_all(
            asked,
            bumped_template,
            payloads(NAMES[:4]),
            AnswerCache(tmp_path, "typesafe", "jev-latest"),
        )
    )
    assert len(asked.calls) == 4

    monkeypatch.setattr(ai_cache, "CACHE_SCHEMA_VERSION", ai_cache.CACHE_SCHEMA_VERSION + 1)
    bumped = AnswerCache(tmp_path, "typesafe", "jev-latest")
    assert len(bumped) == 0
    asked = FakeClient()
    list(decide_all(asked, PROMPT, payloads(NAMES[:4]), bumped))
    assert len(asked.calls) == 4


def test_a_damaged_cache_file_is_read_as_empty(tmp_path: Path) -> None:
    cache = AnswerCache(tmp_path, "typesafe", "jev-latest")
    cache.path.parent.mkdir(parents=True)
    cache.path.write_text("{not json", encoding="utf-8")
    assert len(AnswerCache(tmp_path, "typesafe", "jev-latest")) == 0


# From an AI step's rows to its answers


def test_rows_go_through_the_gate_to_the_client_and_the_cache_never_holds_a_key(
    tmp_path: Path,
) -> None:
    replies = Recorder(*[typesafe_reply] * 3)
    keys = AiKeys({"typesafe": ProviderKey(TYPESAFE_KEY)})

    def factory(provider: str, model: str, handed: AiKeys) -> TypeSafeClient:
        key = handed.get(provider)
        assert key is not None
        return TypeSafeClient(
            key, model, transport=httpx.MockTransport(replies), sleep=no_sleep([])
        )

    rows = card("First Bank", SECRET, "Third Co")
    step_choices = choices("typesafe", "jev-latest")
    answers = ask_rows(
        STEP,
        ["firm"],
        rows,
        None,
        step_choices,
        TOKEN_KEY,
        PROMPT,
        keys,
        tmp_path,
        client_factory=factory,
    )
    assert [answer.choice for answer in answers] == ["bank"] * 3
    sent = sorted(json.loads(r.content)["state"]["rows"][0]["firm"] for r in replies.requests)
    assert sent == sorted(["First Bank", SECRET, "Third Co"])
    for written in (tmp_path / "ai-cache").iterdir():
        text = written.read_text(encoding="utf-8")
        assert TYPESAFE_KEY not in text
        assert ANTHROPIC_KEY not in text

    # A second ask is answered from the cache, with no request at all.
    again = ask_rows(
        STEP,
        ["firm"],
        rows,
        None,
        step_choices,
        TOKEN_KEY,
        PROMPT,
        keys,
        tmp_path,
        client_factory=factory,
    )
    assert again == answers
    assert len(replies.requests) == 3


def test_a_step_the_gate_refuses_sends_nothing(tmp_path: Path) -> None:
    made: list[str] = []

    def factory(provider: str, model: str, handed: AiKeys) -> FakeClient:
        made.append(provider)
        return FakeClient()

    confidential = CardRows(card(SECRET).state, frozenset({"firm"}))
    with pytest.raises(PlanError) as error:
        ask_rows(
            STEP,
            ["firm"],
            confidential,
            None,
            choices("typesafe", "jev-latest"),
            TOKEN_KEY,
            PROMPT,
            AiKeys(),
            tmp_path,
            client_factory=factory,
        )
    assert "confidential" in str(error.value)
    assert_hidden(told(error.value))
    assert made == []
    assert not (tmp_path / "ai-cache").exists()
