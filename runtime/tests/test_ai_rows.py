"""Classify and Extract: an AI step that asks about each row of a card, with fake providers only.

No test reaches a provider. Each run makes its client with the run's client
factory, so every row still goes through the outbound gate and the AI cache
as it would on a real run.
"""

from __future__ import annotations

import datetime as dt
import json
import threading
from pathlib import Path
from typing import Any

import polars as pl
import pytest

from conftest import card, dataset, frame, output, plan, write_csv
from crosswalk_runtime import PlanError, estimate, run
from crosswalk_runtime.ai import AiError, AiKeys, Answer, Prompt, ProviderKey, providers_needed
from crosswalk_runtime.ai.base import Unreadable
from crosswalk_runtime.ai.openrouter import OpenRouterClient
from crosswalk_runtime.ai.registry import estimate_rows, registry
from crosswalk_runtime.audit import score_sheet
from crosswalk_runtime.engine import Engine, carry_out, prepare
from crosswalk_runtime.outbound import Outbound
from crosswalk_runtime.plan import load_datasets, load_plan
from crosswalk_runtime.table import RunLog
from crosswalk_runtime.templates.ai_match import AiRun
from crosswalk_runtime.templates.ai_rows import (
    NOT_A_CATEGORY,
    NOT_A_DATE,
    NOT_A_NUMBER,
    NOT_READ,
    made_columns,
    read_date_answer,
    read_number_answer,
    settle,
    step_prompt,
)
from crosswalk_runtime.work import Work

REPO = Path(__file__).resolve().parents[2]
SHARED = json.loads((REPO / "packages" / "contract" / "fixtures" / "ai-steps.json").read_text())
NOW = dt.datetime(2026, 11, 29, 18, 0, 0)
ANTHROPIC_KEY = "sk-ant-made-up-key-for-classify-3f9a1c"
OPENROUTER_KEY = "sk-or-v1-made-up-key-for-classify-7d1e5b4c"
HAIKU = {"provider": "anthropic", "model": "claude-haiku-5-5"}
OPUS = {"provider": "anthropic", "model": "claude-opus-5-5"}
SECRET = "Quillfeather Zantovic"


def keys() -> AiKeys:
    return AiKeys(
        {"anthropic": ProviderKey(ANTHROPIC_KEY), "openrouter": ProviderKey(OPENROUTER_KEY)}
    )


class FakeModel:
    """A provider that answers from a table of rows, or with what `answer` gives."""

    def __init__(self, provider: str, model: str, answer, *, fail_on: str | None = None):
        self.provider = provider
        self.model = model
        self.answer = answer
        self.fail_on = fail_on
        self.rows: list[dict[str, Any]] = []
        self.prompts: list[Prompt] = []
        self._lock = threading.Lock()

    def decide(self, prompt: Prompt, payload: Outbound) -> Answer:
        assert type(payload) is Outbound
        row = dict(zip(payload.columns, payload.rows[0], strict=True))
        with self._lock:
            if self.fail_on is not None and self.fail_on in row.values():
                raise AiError("The fake provider failed.")
            self.rows.append(row)
            self.prompts.append(prompt)
        return self.answer(row)


class Clients:
    """The run's client factory: one fake model each time a step or a judge asks for one."""

    def __init__(self, answer, *, judge=None, fail_on: str | None = None) -> None:
        self.answer = answer
        self.judge = judge
        self.fail_on = fail_on
        self.made: list[FakeModel] = []

    def __call__(self, provider: str, model: str, keys: AiKeys) -> FakeModel:
        assert keys.get(provider) is not None
        judging = self.judge is not None and model == OPUS["model"]
        made = FakeModel(
            provider,
            model,
            self.judge if judging else self.answer,
            fail_on=None if judging else self.fail_on,
        )
        self.made.append(made)
        return made

    @property
    def rows(self) -> list[dict[str, Any]]:
        return [row for made in self.made for row in made.rows]


def from_table(answers: list[dict[str, Any]]):
    def answer(row: dict[str, Any]) -> Answer:
        found = next(item for item in answers if item["row"] == row)
        return Answer(found["choice"], found["confidence"], found["reason"], "claude-haiku-5-5")

    return answer


def token_folder(tmp_path: Path) -> Path:
    folder = tmp_path / "linked"
    (folder / "crosswalk").mkdir(parents=True, exist_ok=True)
    (folder / "crosswalk" / "token-key").write_text(bytes(range(32)).hex(), encoding="ascii")
    return folder


# The prompts and cases shared with the contract.


@pytest.mark.parametrize("item", SHARED["prompts"], ids=lambda item: item["name"])
def test_the_prompt_is_the_one_the_steps_panel_shows(item: dict[str, Any]) -> None:
    prompt = step_prompt(item["step"])
    assert {
        "question": prompt.question,
        "task": prompt.task,
        "instructions": prompt.instructions,
        "choices": dict(prompt.choices),
        "answer": prompt.answer,
        "promptVersion": prompt.prompt_version,
        "templateVersion": prompt.template_version,
    } == item["prompt"]


def carry(case: dict[str, Any], tmp_path: Path, clients: Clients):
    datasets = load_datasets(
        [
            {
                "datasetId": item["id"],
                "name": item["name"],
                "path": item["name"],
                "sheet": None,
                "format": "csv",
            }
            for item in case["datasets"]
        ]
    )
    frames = {item["id"]: frame(item["columns"], item["rows"]) for item in case["datasets"]}
    prepared = prepare(load_plan(case["plan"], datasets), datasets)
    folder = token_folder(tmp_path)
    ai = AiRun(keys(), folder, folder / "crosswalk" / "canvas", clients)
    return carry_out(prepared, lambda found: frames[found.id], RunLog(), ai=ai)


def written_as(kind: str | None, value: str | None) -> bool:
    if value is None or kind in (None, "text"):
        return True
    if kind == "number":
        return read_number_answer(value) == value
    return read_date_answer(value) == value


@pytest.mark.parametrize("case", SHARED["cases"], ids=lambda case: case["name"])
def test_a_shared_case(case: dict[str, Any], tmp_path: Path) -> None:
    clients = Clients(from_table(case["answers"]))
    outcome = carry(case, tmp_path, clients)
    made = [
        {
            "fileName": file["fileName"],
            "columns": list(table.columns),
            "rows": [list(row) for row in table.rows()],
        }
        for file, table in outcome.files
    ]
    assert made == [
        {
            "fileName": item["fileName"],
            "columns": [column["name"] for column in item["columns"]],
            "rows": item["rows"],
        }
        for item in case["outputs"]
    ]
    assert len(clients.rows) == case["asked"]
    # Each new column's type is the one the contract gives it, and every value reads as it.
    steps = [step for item in case["plan"]["cards"] for step in item["steps"]]
    types = {
        name: kind
        for step in steps
        for _suffix, name, kind in made_columns(step)
        if name in made[0]["columns"]
    }
    for item, table in zip(case["outputs"], made, strict=True):
        for at, column in enumerate(item["columns"]):
            assert types.get(column["name"]) == column["type"]
            assert all(written_as(column["type"], row[at]) for row in table["rows"])


# Each row's answer.

CLASSIFY = SHARED["prompts"][0]["step"]
EXTRACT = {**SHARED["prompts"][3]["step"]}


def answer(choice: str, reason: str | None = "why") -> Answer:
    return Answer(choice, 0.8, reason, "claude-haiku-5-5")


def test_a_label_outside_the_categories_becomes_blank_with_the_reason() -> None:
    for choice in ["government", "", "Other", "company or person"]:
        settled = settle(CLASSIFY, answer(choice), "Claude Haiku 5.5")
        assert (settled.decision, settled.value, settled.reason) == ("blank", None, NOT_A_CATEGORY)
    # A category written in another case or with other spaces is still that category.
    assert settle(CLASSIFY, answer("  COMPANY "), "x").value == "company"
    assert settle(CLASSIFY, answer("Unsure"), "x").value == "Unsure"
    assert settle(CLASSIFY, answer("\x00unreadable"), "x").reason == NOT_READ
    assert settle(CLASSIFY, answer("person", None), "System 1").reason == "System 1 chose person."


def test_numbers_and_dates_are_read_and_written_in_one_form_or_left_blank() -> None:
    assert [read_number_answer(text) for text in ["1,234", "1234.50", "-7", "+3.0", " 42 "]] == [
        "1234",
        "1234.5",
        "-7",
        "3",
        "42",
    ]
    for text in ["$5", "1,23", "12e3", "ten", "5 dollars", "1.2.3", ""]:
        assert read_number_answer(text) is None, text
    assert read_date_answer("2019-3-1") == "2019-03-01"
    for text in ["03/01/2019", "2019-02-30", "2019", "March 1, 2019"]:
        assert read_date_answer(text) is None, text
    assert settle(EXTRACT, answer("about ten"), "x").reason == NOT_A_NUMBER
    dated = {**EXTRACT, "valueType": "date"}
    assert settle(dated, answer("1/2/2003"), "x").reason == NOT_A_DATE
    assert settle(dated, answer("\x00unreadable"), "x").reason == NOT_READ
    absent = settle(EXTRACT, answer("", "No amount in the row."), "x")
    assert (absent.decision, absent.value, absent.reason) == (
        "blank",
        None,
        "No amount in the row.",
    )


# Carried out on files, as the person runs it.

PARTIES = [
    ["r1", "Acme Corp", "defendant"],
    ["r2", "Jane Roe", "plaintiff"],
    ["r3", "Acme Corp", "defendant"],
    ["r4", SECRET, "defendant"],
    ["r5", "Zed LLC", "defendant"],
]
DATASETS = [dataset("parties")]


def parties_folder(tmp_path: Path) -> Path:
    folder = token_folder(tmp_path)
    write_csv(folder, "parties.csv", ["id", "party", "role"], PARTIES)
    return folder


def classify_step(**changes: Any) -> dict[str, Any]:
    return {
        "id": "c1",
        "status": "confirmed",
        "createdBy": "user",
        "tool": "classify",
        "name": "kind",
        "columns": ["party"],
        "note": "",
        "keepDecisions": "output",
        "promptVersion": "1",
        "categories": ["company", "person"],
        "allowUnsure": True,
        "allowOther": False,
        **changes,
    }


def extract_step(**changes: Any) -> dict[str, Any]:
    return {
        "id": "c1",
        "status": "confirmed",
        "createdBy": "user",
        "tool": "extract",
        "name": "city",
        "columns": ["party"],
        "note": "",
        "keepDecisions": "run_folder",
        "promptVersion": "1",
        "field": "the city",
        "valueType": "text",
        **changes,
    }


def ai_plan(
    step: dict[str, Any] | None = None,
    *,
    model: dict[str, str] | None = HAIKU,
    send: str = "value",
    audit: dict[str, Any] | None = None,
    marks: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    made = plan(
        output("parties-file", "parties", ["id", "c1:category"], file_name="parties"),
        cards=[card("parties", step or classify_step())],
        marks=marks or [],
    )
    if made["cards"][0]["steps"][0]["tool"] == "extract":
        made["outputs"][0]["columns"][1]["columnId"] = "c1:value"
    made["runChoices"] = {
        "aiSteps": {
            "c1": {
                "provider": None if model is None else model["provider"],
                "model": None if model is None else model["model"],
                "columns": [{"columnId": "party", "send": send}],
            }
        },
        "audits": {"c1": audit or {"kind": "none", "judge": None, "seed": 1}},
    }
    return made


def by_party(row: dict[str, Any]) -> Answer:
    party = row["party"] or ""
    choice = "person" if party == "Jane Roe" else "company"
    return Answer(choice, 0.9, f"{choice} by its name", "claude-haiku-5-5", 120, 8)


def written(folder: Path, done: dict[str, Any]) -> list[str]:
    return (folder / str(done["folder"]) / "parties.csv").read_text(encoding="utf-8").splitlines()


def test_a_run_asks_each_distinct_row_once_and_writes_the_new_column(tmp_path: Path) -> None:
    folder = parties_folder(tmp_path)
    clients = Clients(by_party)
    done = run(
        ai_plan(),
        DATASETS,
        folder,
        folder / "crosswalk" / "panel",
        NOW,
        ai_keys=keys(),
        ai_clients=clients,
    )
    # Acme Corp is sent twice, so it is asked about once.
    assert sorted(row["party"] for row in clients.rows) == sorted(
        ["Acme Corp", "Jane Roe", SECRET, "Zed LLC"]
    )
    assert written(folder, done) == [
        "id,kind",
        "r1,company",
        "r2,person",
        "r3,company",
        "r4,company",
        "r5,company",
    ]
    [report] = done["aiSteps"]
    assert report == {
        "stepId": "c1",
        "cardId": "parties",
        "tool": "classify",
        "provider": "anthropic",
        "model": "claude-haiku-5-5",
        "questions": 4,
        "asked": 4,
        "cached": 0,
        "inputTokens": 480,
        "outputTokens": 32,
        "cost": pytest.approx((480 * 0.1 + 32 * 0.5) / 1_000_000),
        "estimated": False,
        "rows": 5,
        "answered": 5,
        "blank": 0,
        "nothing": 0,
    }
    # The decisions stay in the run's folder, and the result holds counts only.
    # The answers kept in the AI cache never hold a key.
    for kept in (folder / "crosswalk" / "panel" / "ai-cache").iterdir():
        assert ANTHROPIC_KEY not in kept.read_text(encoding="utf-8")
    decided = pl.read_parquet(folder / str(done["folder"]) / "decisions" / "c1.parquet")
    assert decided.get_column("value").to_list()[:2] == ["company", "person"]
    assert SECRET not in json.dumps(done)
    assert done["decisions"] == []


def test_a_second_run_asks_nothing_and_an_interrupted_one_resumes(tmp_path: Path) -> None:
    folder = parties_folder(tmp_path)
    work = folder / "crosswalk" / "panel"
    # The third distinct row fails, after the two before it were answered and kept.
    failing = Clients(by_party, fail_on=SECRET)
    with pytest.raises(AiError):
        run(ai_plan(), DATASETS, folder, work, NOW, ai_keys=keys(), ai_clients=failing, cache=False)
    assert {"Acme Corp", "Jane Roe"} <= {row["party"] for row in failing.rows}
    again = Clients(by_party)
    done = run(
        ai_plan(), DATASETS, folder, work, NOW, ai_keys=keys(), ai_clients=again, cache=False
    )
    # Every answer that came back is kept, the one after the failure too, so only the failed
    # row is asked again, as pressing Run after OpenRouter's daily limit must.
    assert [row["party"] for row in again.rows] == [SECRET]
    assert (done["aiSteps"][0]["asked"], done["aiSteps"][0]["cached"]) == (1, 3)
    third = Clients(by_party)
    run(ai_plan(), DATASETS, folder, work, NOW, ai_keys=keys(), ai_clients=third, cache=False)
    assert third.rows == []


def test_an_estimate_asks_nothing_and_prices_each_distinct_row(tmp_path: Path) -> None:
    folder = parties_folder(tmp_path)

    found = estimate(ai_plan(), DATASETS, folder, folder / "crosswalk" / "panel")
    [report] = found["aiSteps"]
    haiku = registry().find("anthropic", "claude-haiku-5-5")
    priced = estimate_rows(haiku, 4, 1, 3)
    assert report["estimated"] is True and report["questions"] == 4 and report["rows"] == 5
    assert (report["inputTokens"], report["outputTokens"], report["cost"]) == (
        priced.input_tokens,
        priced.output_tokens,
        priced.cost,
    )
    figures = registry().row_prompt
    assert priced.input_tokens == 4 * (
        figures.base_tokens + 3 * figures.tokens_per_category + figures.tokens_per_value
    )
    assert not (folder / "crosswalk" / "panel" / "ai-cache").exists()


def test_the_row_prompt_fits_the_figures_the_estimate_uses() -> None:
    figures = registry().row_prompt
    for item in SHARED["prompts"]:
        prompt = step_prompt(item["step"])
        fixed = len(prompt.task) + len(prompt.instructions) + 400
        per_category = max(
            (len(name) + len(meaning) for name, meaning in prompt.choices.items()), default=0
        )
        assert fixed / 4 <= figures.base_tokens, item["name"]
        assert per_category / 4 <= figures.tokens_per_category, item["name"]


def test_extract_refuses_a_column_sent_as_tokens_and_a_confidential_one(tmp_path: Path) -> None:
    folder = parties_folder(tmp_path)
    work = folder / "crosswalk" / "panel"
    clients = Clients(lambda row: answer("Springfield"))
    with pytest.raises(PlanError) as tokens:
        run(
            ai_plan(extract_step(), send="tokens"),
            DATASETS,
            folder,
            work,
            NOW,
            ai_keys=keys(),
            ai_clients=clients,
        )
    assert "reads the text of party, which a token would hide" in str(tokens.value)
    marked = [
        {
            "id": "m1",
            "status": "confirmed",
            "createdBy": "user",
            "cardId": "parties",
            "columnId": "party",
        }
    ]
    with pytest.raises(PlanError) as secret:
        run(
            ai_plan(extract_step(), marks=marked),
            DATASETS,
            folder,
            work,
            NOW,
            ai_keys=keys(),
            ai_clients=clients,
        )
    assert "reads the text of party, which is confidential" in str(secret.value)
    assert clients.rows == []


def test_extract_cannot_use_a_decision_model_which_only_chooses(tmp_path: Path) -> None:
    folder = parties_folder(tmp_path)
    with pytest.raises(PlanError) as refused:
        run(
            ai_plan(
                extract_step(),
                model={"provider": "openrouter", "model": "perplexity/pplx-decider-v1.3:free"},
            ),
            DATASETS,
            folder,
            folder / "crosswalk" / "panel",
            NOW,
            ai_keys=keys(),
            ai_clients=Clients(lambda row: answer("x")),
        )
    assert "only chooses among answers it is offered" in str(refused.value)
    client = OpenRouterClient(ProviderKey(OPENROUTER_KEY))
    with pytest.raises(AiError):
        client.decide(step_prompt(extract_step()), object())  # type: ignore[arg-type]
    client.close()


def test_a_confidential_column_goes_only_as_tokens_and_its_category_is_confidential(
    tmp_path: Path,
) -> None:
    folder = parties_folder(tmp_path)
    work = folder / "crosswalk" / "panel"
    marked = [
        {
            "id": "m1",
            "status": "confirmed",
            "createdBy": "user",
            "cardId": "parties",
            "columnId": "party",
        }
    ]
    clients = Clients(lambda row: answer("company"))
    with pytest.raises(PlanError) as refused:
        run(ai_plan(marks=marked), DATASETS, folder, work, NOW, ai_keys=keys(), ai_clients=clients)
    assert "would send the values of party, which is confidential" in str(refused.value)
    assert clients.rows == []
    run(
        ai_plan(marks=marked, send="tokens"),
        DATASETS,
        folder,
        work,
        NOW,
        ai_keys=keys(),
        ai_clients=clients,
    )
    sent = [row["party"] for row in clients.rows]
    assert all(value.startswith("tok_") for value in sent) and SECRET not in json.dumps(sent)
    # The category made from a confidential column is confidential too.
    datasets = load_datasets(DATASETS)
    prepared = prepare(load_plan(ai_plan(marks=marked, send="tokens"), datasets), datasets)
    engine = Engine(
        prepared,
        lambda found: pl.read_csv(folder / "parties.csv", infer_schema=False),
        RunLog(),
        Work(),
    )
    assert {"party", "c1:category", "c1:confidence", "c1:reason"} <= set(
        engine.confidential("parties")
    )
    assert "role" not in engine.confidential("parties")


def test_a_run_needs_an_audit_and_a_judged_one_scores_the_answers(tmp_path: Path) -> None:
    folder = parties_folder(tmp_path)
    work = folder / "crosswalk" / "panel"
    unaudited = ai_plan()
    del unaudited["runChoices"]["audits"]
    with pytest.raises(PlanError) as refused:
        run(unaudited, DATASETS, folder, work, NOW, ai_keys=keys(), ai_clients=Clients(by_party))
    assert 'The Classify step "kind" has no audit chosen' in str(refused.value)
    self_judged = ai_plan(audit={"kind": "wide", "judge": HAIKU, "seed": 3})
    with pytest.raises(PlanError) as same:
        run(self_judged, DATASETS, folder, work, NOW, ai_keys=keys(), ai_clients=Clients(by_party))
    assert "the model that gave its answers" in str(same.value)

    def judge(row: dict[str, Any]) -> Answer:
        verdict = "wrong" if row["party"] == SECRET else "correct"
        return Answer(verdict, 0.9, "checked", OPUS["model"], 40, 4)

    clients = Clients(by_party, judge=judge)
    done = run(
        ai_plan(audit={"kind": "wide", "judge": OPUS, "seed": 3}),
        DATASETS,
        folder,
        work,
        NOW,
        ai_keys=keys(),
        ai_clients=clients,
    )
    [audit] = done["audits"]
    assert audit["step"] == "classify" and audit["state"] == "judged"
    # Four distinct rows were answered; the judge sees each with the step's answer beside it.
    assert {group["group"]: group["sampled"] for group in audit["groups"]} == {
        "ai": 4,
        "unmatched": 0,
    }
    judged = clients.made[-1].rows
    assert all(set(row) == {"party", "kind"} for row in judged)
    assert (audit["correct"], audit["wrong"]) == (3, 1)
    assert audit["accuracy"] == pytest.approx(0.75)
    assert (
        clients.made[-1].prompts[0].task
        == "Judge whether a Classify step put this row in the right category."
    )
    assert (folder / str(done["folder"]) / "audits" / str(audit["sheet"])).is_file()
    assert providers_needed(ai_plan(audit={"kind": "wide", "judge": OPUS, "seed": 3})) == {
        "anthropic"
    }


def test_a_by_hand_audit_writes_a_sheet_that_is_scored_later(tmp_path: Path) -> None:
    folder = parties_folder(tmp_path)
    done = run(
        ai_plan(extract_step(), audit={"kind": "by_hand", "judge": None, "perGroup": 5, "seed": 2}),
        DATASETS,
        folder,
        folder / "crosswalk" / "panel",
        NOW,
        ai_keys=keys(),
        ai_clients=Clients(lambda row: answer("" if row["party"] == "Jane Roe" else "Springfield")),
    )
    [audit] = done["audits"]
    assert audit["state"] == "waiting" and audit["step"] == "extract"
    sheet = folder / str(done["folder"]) / "audits" / str(audit["sheet"])
    table = pl.read_csv(sheet, infer_schema=False)
    assert set(table.get_column("Group").to_list()) == {
        "Rows the AI found a value for",
        "Rows left blank",
    }
    assert table.get_column("Read").to_list()[0].startswith("party: ")
    filled = table.with_columns(pl.lit("correct").alias("Verdict"))
    filled.write_csv(sheet)
    scored = score_sheet(sheet)
    assert scored.entry["accuracy"] == 1.0
    assert scored.label == 'The Extract step "city"'


def test_an_unreadable_answer_leaves_the_row_blank_and_the_run_goes_on(tmp_path: Path) -> None:
    folder = parties_folder(tmp_path)

    def unreadable(row: dict[str, Any]) -> Answer:
        if row["party"] == "Zed LLC":
            raise Unreadable("Anthropic answered in a form the step cannot read.")
        return by_party(row)

    plan_ = ai_plan()
    plan_["outputs"][0]["columns"].append(
        {
            "id": "x",
            "status": "confirmed",
            "createdBy": "user",
            "columnId": "c1:reason",
            "name": None,
        }
    )
    done = run(
        plan_,
        DATASETS,
        folder,
        folder / "crosswalk" / "panel",
        NOW,
        ai_keys=keys(),
        ai_clients=Clients(unreadable),
    )
    assert written(folder, done)[-1] == f'r5,,"{NOT_READ}"'
    assert done["aiSteps"][0]["blank"] == 1


def test_the_answers_are_cached_by_what_is_sent_not_by_the_columns_name(tmp_path: Path) -> None:
    folder = parties_folder(tmp_path)
    work = folder / "crosswalk" / "panel"
    run(
        ai_plan(),
        DATASETS,
        folder,
        work,
        NOW,
        ai_keys=keys(),
        ai_clients=Clients(by_party),
        cache=False,
    )
    renamed = ai_plan(classify_step(name="party kind"))
    renamed["outputs"][0]["columns"][1]["columnId"] = "c1:category"
    again = Clients(by_party)
    run(renamed, DATASETS, folder, work, NOW, ai_keys=keys(), ai_clients=again, cache=False)
    assert again.rows == []
    noted = ai_plan(classify_step(note="A trust is a company."))
    asked = Clients(by_party)
    run(noted, DATASETS, folder, work, NOW, ai_keys=keys(), ai_clients=asked, cache=False)
    assert len(asked.rows) == 4
    assert asked.made[0].prompts[0].instructions.endswith("noted: A trust is a company.")
