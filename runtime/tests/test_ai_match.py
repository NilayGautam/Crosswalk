"""The AI matcher: a model chooses among a name's close candidates, with fake providers only.

No test reaches a provider. The matcher is asked through `name_decisions`
with a made-up ask, and through a whole run with a fake client made by the
run's client factory, so every question still goes through the outbound
gate and the AI cache as it would on a real run.
"""

from __future__ import annotations

import datetime as dt
import json
import threading
import traceback
from pathlib import Path
from typing import Any

import polars as pl
import pytest

from conftest import (
    bring,
    card,
    columns_pairing,
    dataset,
    link,
    name_match,
    output,
    plan,
    rule,
    through,
    write_csv,
)
from crosswalk_runtime import PlanError, estimate, incomplete_run, run, synthetic_check
from crosswalk_runtime.ai import AiError, AiKeys, Answer, Prompt, ProviderKey, providers_needed
from crosswalk_runtime.ai.base import Unreadable
from crosswalk_runtime.ai.claude import system_text
from crosswalk_runtime.ai.registry import estimate_match, registry
from crosswalk_runtime.outbound import Outbound
from crosswalk_runtime.plan import rule_problems
from crosswalk_runtime.templates.ai_match import (
    ANSWER,
    INSTRUCTIONS,
    LAYOUT,
    NOTE_INTRO,
    match_prompt,
)
from crosswalk_runtime.templates.match import (
    NOT_A_CANDIDATE,
    AiPick,
    AiQuestion,
    decisions_frame,
    decisions_from_frame,
    name_decisions,
)

NOW = dt.datetime(2026, 11, 29, 18, 0, 0)
KEY = "sk-or-v1-made-up-key-for-the-matcher-7d1e5b4c"
SECRET_NAME = "Quillfeather Zantovic Holdingss"


def cells(columns: dict[str, list[str | None]]):
    return lambda column: columns[column]


def depth(match_at: float | None = None, candidates: int = 3) -> dict[str, Any]:
    return {
        "fuzzy": {"on": "cleaned", "candidates": candidates, "matchAt": match_at},
        "ai": {"promptVersion": "1"},
    }


class Asked:
    """A made-up ask: answers each question with what `answer` gives, and keeps every question."""

    def __init__(
        self,
        answer=lambda question: AiPick(
            "1", 0.9, None, "perplexity/pplx-decider-v1.3:free", "System 1"
        ),
    ):
        self.answer = answer
        self.questions: list[AiQuestion] = []

    def __call__(self, questions):
        self.questions.extend(questions)
        return [self.answer(question) for question in questions]


def decide(near, far, ask, *, reviewed=(), fuzzy=None, columns=None, **options):
    settings = {**name_match(**options), "depth": fuzzy or depth()}
    near_columns, far_columns = columns or ({}, {})
    return name_decisions(
        settings,
        cells({"name": near, **near_columns}),
        cells({"name": far, **far_columns}),
        "name",
        "name",
        len(near),
        reviewed=reviewed,
        ask=ask,
    )


# The matcher's choices, on made-up names.


def test_every_row_ends_as_a_match_or_no_match_with_its_source_and_reason() -> None:
    near = ["Orbital Holdings", "Orbital Holdingss", "Nothing Alike", None, "Globex Corp"]
    far = ["ORBITAL HOLDINGS", "GLOBEX CORPORATION", "GLOBEX"]
    found = decide(near, far, Asked())
    assert len(found) == len(near)
    assert all(decided.decision in ("match", "no_match") for decided in found)
    assert all(decided.source and decided.reason for decided in found)
    assert [decided.source for decided in found] == ["cleaned", "ai", "none", "none", "cleaned"]


def test_rules_and_reviewed_decide_first_and_the_ai_sees_only_what_is_left() -> None:
    asked = Asked(lambda question: AiPick("2", 0.7, "the second fits", "m", "the model"))
    found = decide(
        ["Acme", "Orbital Holdingss", "Umbrella Corp"],
        ["ACME", "ORBITAL HOLDING", "ORBITAL GROUP HOLDING", "UMBRELLA"],
        asked,
        reviewed=[("Umbrella Corp", "UMBRELLA", True)],
    )
    assert [decided.source for decided in found] == ["cleaned", "ai", "reviewed"]
    # Only the row nothing before it decided is asked about, with its candidates in order.
    [question] = asked.questions
    assert question.nearRow == 1 and question.farRows[0] == 1
    assert found[1].partnerRows == (question.farRows[1],)
    assert (found[1].confidence, found[1].model, found[1].reason) == (0.7, "m", "the second fits")
    assert found[1].aiAnswer == "2"
    assert found[1].score is not None


def test_with_an_ai_step_even_a_very_close_name_is_asked_about_and_never_a_fuzzy_match() -> None:
    asked = Asked()
    found = decide(["Initech Systemz", "Orbitall"], ["INITECH SYSTEMS", "ORBITAL"], asked)
    assert [question.nearRow for question in asked.questions] == [0, 1]
    assert [decided.source for decided in found] == ["ai", "ai"]


def test_an_invented_or_malformed_answer_is_no_match_and_never_a_partner() -> None:
    for answer in ["7", "0", "candidate 1", "", "-1", "Orbital Holdings"]:
        found = decide(
            ["Orbital Holdingss"],
            ["ORBITAL HOLDINGS", "ORBITAL HOLDING"],
            Asked(lambda question, answer=answer: AiPick(answer, 0.99, "sure", "m", "the model")),
        )
        assert (found[0].decision, found[0].source) == ("no_match", "ai"), answer
        assert found[0].reason == NOT_A_CANDIDATE
        assert found[0].partnerRows == () and found[0].confidence is None


def test_none_is_no_match_and_a_reason_is_written_when_the_model_gives_none() -> None:
    found = decide(
        ["Orbital Holdingss", "Orbital Holdingz"],
        ["ORBITAL HOLDINGS", "ORBITAL HOLDING"],
        Asked(
            lambda question: AiPick(
                "none" if question.nearRow == 0 else "2",
                0.8,
                None,
                "perplexity/pplx-decider-v1.3:free",
                "System 1",
            )
        ),
    )
    assert (found[0].decision, found[0].source) == ("no_match", "ai")
    assert found[0].reason == "System 1 chose none of the candidates"
    assert found[1].reason == "System 1 chose candidate 2"
    assert found[1].partnerRows == (found[1].candidates[1][0],)


def test_a_reviewed_never_pair_blocks_an_ai_pick_too() -> None:
    asked = Asked()
    found = decide(
        ["Orbital Holdingss"],
        ["ORBITAL HOLDINGS", "ORBITAL HOLDING"],
        asked,
        reviewed=[("Orbital Holdingss", "ORBITAL HOLDINGS", False)],
    )
    # The far name the pair rules out is not a candidate, so candidate 1 is the other one.
    assert asked.questions == [AiQuestion(0, (1,))]
    assert found[0].partnerRows == (1,)
    ruled_out = decide(
        ["Orbital Holdingss"],
        ["ORBITAL HOLDINGS"],
        Asked(),
        reviewed=[("Orbital Holdingss", "ORBITAL HOLDINGS", False)],
    )
    assert ruled_out[0].decision == "no_match" and ruled_out[0].source != "ai"


def test_identifiers_that_disagree_keep_a_name_from_the_candidates() -> None:
    asked = Asked()
    decide(
        ["Orbital Holdingss"],
        ["ORBITAL HOLDINGS", "ORBITAL HOLDING"],
        asked,
        columns=({"state": ["IA"]}, {"state": ["NY", "IA"]}),
        identifiers=[("state", "state")],
    )
    assert asked.questions == [AiQuestion(0, (1,))]


def test_without_an_ask_the_rows_keep_their_candidates_for_the_ai_step() -> None:
    found = decide(["Orbital Holdingss"], ["ORBITAL HOLDINGS"], None)
    assert (found[0].source, found[0].reason) == ("none", "1 candidate found for the AI step")


def test_ai_decisions_survive_the_decisions_table() -> None:
    found = decide(["Orbital Holdingss", "Nothing"], ["ORBITAL HOLDINGS"], Asked())
    assert decisions_from_frame(decisions_frame(found)) == found
    older = decisions_frame(found).drop("aiAnswer")
    assert [item.aiAnswer for item in decisions_from_frame(older)] == [None, None]


def test_the_settings_need_fuzzy_matching_and_a_known_prompt() -> None:
    without = {**name_match(), "depth": {"fuzzy": None, "ai": {"promptVersion": "1"}}}
    assert rule_problems(rule("name_match", names=without), "Link 1") == [
        "Link 1 has an AI step, which chooses among close names, so it needs fuzzy matching to "
        "find them."
    ]
    newer = {**name_match(), "depth": {**depth(), "ai": {"promptVersion": "99"}}}
    assert rule_problems(rule("name_match", names=newer), "Link 1") == [
        "Link 1 asks the AI with a prompt this version of Crosswalk does not know. Choose the AI "
        "step again."
    ]
    assert rule_problems(rule("name_match", names={**name_match(), "depth": depth()}), "L") == []
    fuzzy_first = {**name_match(), "depth": depth(match_at=0.95)}
    assert rule_problems(rule("name_match", names=fuzzy_first), "Link 1") == [
        "Link 1 has an AI step, which decides every row the rules left, so its fuzzy step only "
        "finds close names and takes no similarity to match at."
    ]


# The prompt and its estimate.


def test_the_prompt_is_fixed_offers_each_candidate_and_none_and_ends_with_the_note() -> None:
    prompt = match_prompt(3)
    assert list(prompt.choices) == ["1", "2", "3", "none"]
    assert prompt.instructions == INSTRUCTIONS
    noted = match_prompt(3, "  Subsidiaries are not the same firm.  ")
    assert (
        noted.instructions == f"{INSTRUCTIONS}\n\n{NOTE_INTRO} Subsidiaries are not the same firm."
    )
    assert noted.prompt_version == prompt.prompt_version == "1"


def test_the_registry_figures_fit_the_prompt_as_it_is_sent() -> None:
    figures = registry().match_prompt
    for candidates in (1, 5, 10):
        prompt = match_prompt(candidates)
        for explains in (True, False):
            tokens = len(system_text(prompt, explains)) / 4
            expected = figures.base_tokens + candidates * figures.tokens_per_candidate
            assert 0.6 * expected <= tokens <= expected * 1.25, (candidates, explains, tokens)


def test_an_estimate_of_the_matcher_is_priced_from_the_registry() -> None:
    haiku = registry().find("anthropic", "claude-haiku-5-5")
    priced = estimate_match(haiku, 10, 5, 1)
    figures = registry().match_prompt
    per_input = (
        figures.base_tokens + 5 * figures.tokens_per_candidate + 6 * 2 * figures.tokens_per_value
    )
    assert priced.requests == 10
    assert priced.input_tokens == 10 * per_input
    assert priced.output_tokens == 10 * figures.output_short
    assert priced.cost == pytest.approx(
        (priced.input_tokens * 0.1 + priced.output_tokens * 0.5) / 1_000_000
    )
    decider = registry().find("openrouter", "perplexity/pplx-decider-v1.3:free")
    assert estimate_match(decider, 10, 5, 1).cost == 0


# Carried out on files, as the person runs it, with a fake provider.

DATASETS = [dataset("people"), dataset("firms")]
PEOPLE = [
    ["p1", "Orbital Holdings", "IA"],
    ["p2", "Orbital Holdingss", "IA"],
    ["p3", "Orbital Holdingss", "IA"],
    ["p4", "Initech Systemz", "NY"],
    ["p5", "Nothing Alike", "CA"],
]
FIRMS = [
    ["ORBITAL HOLDINGS", "F1", "IA"],
    ["ORBITAL HOLDING", "F2", "IA"],
    ["INITECH SYSTEMS", "F3", "NY"],
]


def folder_of(tmp_path: Path, people=PEOPLE, firms=FIRMS) -> Path:
    folder = tmp_path / "linked"
    (folder / "crosswalk").mkdir(parents=True, exist_ok=True)
    (folder / "crosswalk" / "token-key").write_text(bytes(range(32)).hex(), encoding="ascii")
    write_csv(folder, "people.csv", ["id", "firm", "state"], people)
    write_csv(folder, "firms.csv", ["name", "code", "state"], firms)
    return folder


def ai_plan(
    *,
    model: tuple[str, str] | None = ("openrouter", "perplexity/pplx-decider-v1.3:free"),
    send: dict[str, str] | None = None,
    marks: list[dict[str, Any]] | None = None,
    note: str = "",
    by_link: bool = False,
    audit: dict[str, Any] | None = None,
    written: dict[str, Any] | None = None,
) -> dict[str, Any]:
    ai_depth = depth()
    if written is not None:
        ai_depth["ai"] = {"promptVersion": "1", "written": written}
    settings = {**name_match(identifiers=[("state", "state")]), "depth": ai_depth}
    match_rule = rule("name_match", names=settings)
    links = []
    if by_link:
        drawn = link(1, ("people", "firm"), ("firms", "name"), match_rule)
        drawn["note"] = note
        links.append(drawn)
    pairing = through("l1") if by_link else columns_pairing("firm", "name", match_rule)
    made = plan(
        output("people-file", "people", ["id", "b1:0"], file_name="people"),
        cards=[card("people", bring("b1", "firms", ["code"], pairing))],
        links=links,
        marks=marks or [],
    )
    chosen = send or {
        "near:firm": "value",
        "far:name": "value",
        "near:state": "value",
        "far:state": "value",
    }
    made["runChoices"] = {
        "aiSteps": {
            "b1": {
                "provider": None if model is None else model[0],
                "model": None if model is None else model[1],
                "columns": [{"columnId": column, "send": how} for column, how in chosen.items()],
            }
        },
        "audits": {"b1": audit or {"kind": "none", "judge": None, "seed": 1}},
    }
    return made


class FakeMatcher:
    """A provider that picks the candidate whose name is longest, unless told otherwise."""

    def __init__(self, provider: str, model: str, *, answer=None, fail_after: int | None = None):
        self.provider = provider
        self.model = model
        self.answer = answer
        self.fail_after = fail_after
        self.payloads: list[dict[str, Any]] = []
        self.prompts: list[Prompt] = []
        self._lock = threading.Lock()

    def decide(self, prompt: Prompt, payload: Outbound) -> Answer:
        assert type(payload) is Outbound
        row = dict(zip(payload.columns, payload.rows[0], strict=True))
        with self._lock:
            if self.fail_after is not None and len(self.payloads) >= self.fail_after:
                raise AiError("The fake provider failed.")
            self.payloads.append(row)
            self.prompts.append(prompt)
        if self.answer is not None:
            return self.answer(row)
        names = [(key, value) for key, value in row.items() if key.endswith(": name")]
        longest = max(range(len(names)), key=lambda at: len(names[at][1] or ""))
        return Answer(
            choice=str(longest + 1),
            confidence=0.8,
            reason=None,
            model=self.model,
            input_tokens=100,
            output_tokens=5,
        )


class Clients:
    """The run's client factory, handing out one fake for every step, and the key it was given."""

    def __init__(self, **options: Any) -> None:
        self.options = options
        self.made: list[FakeMatcher] = []
        self.keys: list[str | None] = []

    def __call__(self, provider: str, model: str, keys: AiKeys) -> FakeMatcher:
        key = keys.get(provider)
        self.keys.append(None if key is None else key.reveal())
        made = FakeMatcher(provider, model, **self.options)
        self.made.append(made)
        return made

    @property
    def payloads(self) -> list[dict[str, Any]]:
        return [payload for made in self.made for payload in made.payloads]


def keys() -> AiKeys:
    return AiKeys({"openrouter": ProviderKey(KEY)})


def written(folder: Path, done: dict[str, Any]) -> list[str]:
    return (folder / str(done["folder"]) / "people.csv").read_text(encoding="utf-8").splitlines()


def test_a_run_asks_the_ai_about_each_distinct_question_once_through_the_gate(
    tmp_path: Path,
) -> None:
    folder = folder_of(tmp_path)
    work = folder / "crosswalk" / "panel"
    clients = Clients()
    done = run(ai_plan(), DATASETS, folder, work, NOW, ai_keys=keys(), ai_clients=clients)
    # p2 and p3 send the same name and state, so they are asked about once.
    assert len(clients.payloads) == 2
    assert clients.keys == [KEY]
    first = clients.payloads[0]
    assert first == {
        "near: firm": "Orbital Holdingss",
        "near: state": "IA",
        "candidate 1: name": "ORBITAL HOLDINGS",
        "candidate 1: state": "IA",
        "candidate 2: name": "ORBITAL HOLDING",
        "candidate 2: state": "IA",
    }
    assert written(folder, done) == ["id,code", "p1,F1", "p2,F1", "p3,F1", "p4,F3", "p5,"]
    decided = done["decisions"][0]["bySource"]
    assert decided["ai"] == 3 and decided["cleaned"] == 1 and decided["none"] == 1
    [asked] = done["aiMatches"]
    assert asked == {
        "stepId": "b1",
        "cardId": "people",
        "provider": "openrouter",
        "model": "perplexity/pplx-decider-v1.3:free",
        "questions": 2,
        "asked": 2,
        "cached": 0,
        "inputTokens": 200,
        "outputTokens": 10,
        "cost": 0,
        "estimated": False,
    }
    kept = pl.read_parquet(folder / str(done["folder"]) / "decisions" / "b1.parquet")
    ai_rows = kept.filter(pl.col("source") == "ai")
    assert ai_rows.get_column("reason").to_list() == ["System 1 chose candidate 1"] * 3
    assert ai_rows.get_column("model").to_list() == ["perplexity/pplx-decider-v1.3:free"] * 3
    assert ai_rows.get_column("confidence").to_list() == [0.8] * 3


def test_a_run_asked_again_or_resumed_takes_its_answers_from_the_cache(tmp_path: Path) -> None:
    folder = folder_of(tmp_path)
    work = folder / "crosswalk" / "panel"
    failing = Clients(fail_after=1)
    with pytest.raises(AiError):
        run(ai_plan(), DATASETS, folder, work, NOW, ai_keys=keys(), ai_clients=failing)
    # The answer before the failure was kept, so resuming the run asks only the rest.
    stopped = incomplete_run(work)
    assert stopped is not None
    again = Clients()
    done = run(
        ai_plan(), DATASETS, folder, work, NOW, resume=stopped, ai_keys=keys(), ai_clients=again
    )
    assert Path(str(done["folder"])).name == stopped
    assert len(again.payloads) == 1
    assert (done["aiMatches"][0]["asked"], done["aiMatches"][0]["cached"]) == (1, 1)
    third = Clients()
    run(ai_plan(), DATASETS, folder, work, NOW, ai_keys=keys(), ai_clients=third)
    assert third.payloads == []


def test_an_estimate_counts_the_questions_and_prices_them_without_asking(tmp_path: Path) -> None:
    folder = folder_of(tmp_path)
    work = folder / "crosswalk" / "panel"
    haiku = ai_plan(model=("anthropic", "claude-haiku-5-5"))
    clients = Clients()
    done = estimate(haiku, DATASETS, folder, work)
    assert clients.made == []
    [counted] = done["aiMatches"]
    assert counted["questions"] == 2 and counted["asked"] == 0 and counted["estimated"]
    expected = estimate_match(registry().find("anthropic", "claude-haiku-5-5"), 2, 3, 1)
    assert counted["cost"] == pytest.approx(expected.cost)
    # Rows left for the AI keep their candidates and say so.
    assert done["decisions"][0]["bySource"]["ai"] == 0
    # Without a model chosen yet, it still counts, and prices nothing.
    unchosen = estimate(ai_plan(model=None), DATASETS, folder, work)
    assert unchosen["aiMatches"][0]["questions"] == 2
    assert unchosen["aiMatches"][0]["cost"] is None
    # A run after the estimate does not reuse the estimate's unasked decisions.
    ran = Clients()
    anthropic = AiKeys({"anthropic": ProviderKey("sk-ant-made-up")})
    done = run(haiku, DATASETS, folder, work, NOW, ai_keys=anthropic, ai_clients=ran)
    assert len(ran.payloads) == 2
    # Nor the estimate's Bring over, so the AI's matches reach the file.
    assert written(folder, done) == ["id,code", "p1,F1", "p2,F1", "p3,F1", "p4,F3", "p5,"]


PROFILE = {"type": "text", "nullRate": 0, "shape": "text, 4 to 12 characters"}


def test_the_check_on_made_up_rows_asks_nothing() -> None:
    cards = [
        {
            **dataset("people"),
            "id": "people",
            "columns": [PROFILE | {"name": name} for name in ("id", "firm", "state")],
        },
        {
            **dataset("firms"),
            "id": "firms",
            "columns": [PROFILE | {"name": name} for name in ("name", "code", "state")],
        },
    ]
    assert synthetic_check(ai_plan(), cards) == []


def test_the_note_on_the_link_ends_the_prompt(tmp_path: Path) -> None:
    folder = folder_of(tmp_path)
    clients = Clients()
    note = "A parent company is not the same firm."
    run(
        ai_plan(by_link=True, note=note),
        DATASETS,
        folder,
        folder / "crosswalk" / "panel",
        NOW,
        ai_keys=keys(),
        ai_clients=clients,
    )
    assert clients.made[0].prompts[0].instructions.endswith(f"{NOTE_INTRO} {note}")


def test_a_confidential_name_goes_only_as_tokens_or_the_step_is_refused(tmp_path: Path) -> None:
    people = [*PEOPLE[:1], ["p2", SECRET_NAME, "IA"]]
    folder = folder_of(tmp_path, people, [*FIRMS, ["QUILLFEATHER ZANTOVIC HOLDINGS", "F9", "IA"]])
    work = folder / "crosswalk" / "panel"
    marks = [
        {
            "id": "m1",
            "status": "confirmed",
            "createdBy": "user",
            "cardId": "people",
            "columnId": "firm",
        }
    ]
    as_values = ai_plan(marks=marks)
    with pytest.raises(PlanError) as refused:
        run(as_values, DATASETS, folder, work, NOW, ai_keys=keys(), ai_clients=Clients())
    told = "".join(traceback.format_exception(refused.value))
    assert "would send the values of firm, which is confidential" in told
    assert SECRET_NAME not in told and KEY not in told
    runs = list((work / "runs").iterdir())
    for path in [*runs[0].glob("*.json"), *runs[0].glob("*.txt")]:
        assert SECRET_NAME.lower() not in path.read_text(encoding="utf-8").lower()

    clients = Clients(
        answer=lambda row: Answer("none", 0.9, None, "perplexity/pplx-decider-v1.3:free")
    )
    as_tokens = ai_plan(
        marks=marks,
        send={
            "near:firm": "tokens",
            "far:name": "value",
            "near:state": "value",
            "far:state": "value",
        },
    )
    run(as_tokens, DATASETS, folder, work, NOW, ai_keys=keys(), ai_clients=clients)
    sent = clients.payloads
    assert sent and all(str(row["near: firm"]).startswith("tok_") for row in sent)
    assert SECRET_NAME not in json.dumps(sent)
    cache = next((work / "ai-cache").iterdir()).read_text(encoding="utf-8")
    assert SECRET_NAME not in cache and KEY not in cache


def test_an_unreadable_answer_from_the_provider_is_no_match_not_a_failure(tmp_path: Path) -> None:
    folder = folder_of(tmp_path)

    def unreadable(row: dict[str, Any]) -> Answer:
        raise Unreadable("OpenRouter answered with a choice the step did not offer.")

    done = run(
        ai_plan(),
        DATASETS,
        folder,
        folder / "crosswalk" / "panel",
        NOW,
        ai_keys=keys(),
        ai_clients=Clients(answer=unreadable),
    )
    kept = pl.read_parquet(folder / str(done["folder"]) / "decisions" / "b1.parquet")
    ai_rows = kept.filter(pl.col("source") == "ai")
    assert ai_rows.get_column("decision").to_list() == ["no_match"] * 3
    assert ai_rows.get_column("reason").to_list() == [NOT_A_CANDIDATE] * 3


def test_a_run_without_the_key_it_needs_asks_for_it_and_never_shows_one(tmp_path: Path) -> None:
    folder = folder_of(tmp_path)
    with pytest.raises(AiError) as missing:
        run(ai_plan(), DATASETS, folder, folder / "crosswalk" / "panel", NOW, ai_keys=AiKeys())
    assert "was not handed your OpenRouter key" in str(missing.value)


def test_the_providers_a_plan_needs_include_its_ai_name_matches() -> None:
    assert providers_needed(ai_plan()) == {"openrouter"}
    assert providers_needed(ai_plan(by_link=True)) == {"openrouter"}
    plain = ai_plan()
    plain["cards"][0]["steps"][0]["pairing"]["rule"]["nameMatch"]["depth"]["ai"] = None
    assert providers_needed(plain) == frozenset()


# Instructions written from the note by Claude, for the matcher that reads them.

DECIDER = "openrouter/perplexity/pplx-decider-v1.3:free"
NOTE = "A parent company is not the same firm."
WRITTEN = {
    "writerVersion": "1",
    "model": "claude-opus-5-5",
    "audience": "system1",
    "note": NOTE,
    "sameWhen": "Two names are the same entity when they name the same operating company.",
    "notSame": ["A parent holding company", "A subsidiary"],
    "identifiers": "",
    "unsure": "Choose none when the names do not show which company it is.",
}


def test_without_written_instructions_the_prompt_is_the_one_the_spec_quotes() -> None:
    # The text spec/Tech.md quotes, word for word, so saved AI caches still answer.
    quoted = (
        'The row holds one name from the near file, in the columns whose names start with "near:", '
        "and the close names found for it in the far file, in the columns that start with "
        '"candidate 1:", "candidate 2:", and so on, the closest first. Beside each name are its '
        "identifiers, such as a state, a ticker, or a CUSIP, as evidence: an identifier that "
        "agrees makes the two more likely the same entity, one that disagrees makes them less "
        "likely, and a blank one says nothing. A candidate is the same entity only when both "
        "names refer to the same organization or person, not to a related one such as a parent, "
        "a subsidiary, or another with a similar name. Choose the number of the one candidate "
        "that is the same entity, or none when no candidate is. Never choose a number that has "
        "no candidate in the row."
    )
    prompt = match_prompt(3, NOTE)
    assert quoted == INSTRUCTIONS
    assert prompt.instructions == f"{quoted}\n\n{NOTE_INTRO} {NOTE}"
    assert "writer_version" not in prompt.parts()


def test_written_instructions_replace_the_definition_and_the_raw_note_and_join_the_key() -> None:
    prompt = match_prompt(3, NOTE, WRITTEN)
    assert prompt.instructions == (
        f"{LAYOUT} Two names are the same entity when they name the same operating company. "
        "Not the same entity: A parent holding company; A subsidiary. "
        "Choose none when the names do not show which company it is. "
        f"{ANSWER}"
    )
    assert NOTE not in prompt.instructions
    assert "same organization or person" not in prompt.instructions
    assert prompt.parts()["writer_version"] == "1"
    assert prompt.parts() != match_prompt(3, NOTE).parts()


def test_a_run_sends_the_written_instructions_not_the_note_and_asks_nothing_when_run_again(
    tmp_path: Path,
) -> None:
    folder = folder_of(tmp_path)
    work = folder / "crosswalk" / "panel"
    clients = Clients()
    plan = ai_plan(by_link=True, note=NOTE, written={DECIDER: WRITTEN})
    done = run(plan, DATASETS, folder, work, NOW, ai_keys=keys(), ai_clients=clients)
    sent = clients.made[0].prompts[0].instructions
    assert "Two names are the same entity when they name the same operating company." in sent
    assert NOTE not in sent
    [asked] = done["aiMatches"]
    assert asked["instructions"] == sent
    assert (asked["writerModel"], asked["writerVersion"]) == ("claude-opus-5-5", "1")

    again = Clients()
    run(plan, DATASETS, folder, work, NOW, ai_keys=keys(), ai_clients=again)
    assert again.payloads == []

    # A matcher with no instructions of its own is sent the note as written, as before.
    other = ai_plan(by_link=True, note=NOTE, written={"anthropic/claude-haiku-5-5": WRITTEN})
    raw = Clients()
    done = run(other, DATASETS, folder, work, NOW, ai_keys=keys(), ai_clients=raw)
    assert raw.made[0].prompts[0].instructions.endswith(f"{NOTE_INTRO} {NOTE}")
    assert "instructions" not in done["aiMatches"][0]


def test_instructions_written_from_an_earlier_note_stop_the_run(tmp_path: Path) -> None:
    folder = folder_of(tmp_path)
    drawn = ai_plan(by_link=True, note="Another note.", written={DECIDER: WRITTEN})
    clients = Clients()
    with pytest.raises(PlanError) as refused:
        run(
            drawn,
            DATASETS,
            folder,
            folder / "crosswalk" / "panel",
            NOW,
            ai_keys=keys(),
            ai_clients=clients,
        )
    assert (
        "Link 1 has matcher instructions that were written from an earlier note. "
        "Write them again, or put the note back."
    ) in str(refused.value)
    assert clients.payloads == []
