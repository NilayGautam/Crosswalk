"""Confidentiality that follows the data, and the outbound gate, tried as a leak would try them.

Every value here is made up. A test that tries to leak a value checks that
it is in no refusal, no log line, and no run record.
"""

from __future__ import annotations

import copy
import datetime as dt
import json
import logging
import pickle
import secrets
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import pytest

import crosswalk_runtime.api as api
from conftest import (
    BY,
    bring,
    card,
    clean,
    dataset,
    derived,
    formula,
    frame,
    output,
    plan,
    start,
    write_csv,
)
from crosswalk_runtime import PlanError, run
from crosswalk_runtime.engine import Engine, carry_out, prepare
from crosswalk_runtime.outbound import (
    TOKEN_KEY,
    TOKEN_PREFIX,
    AiStep,
    Outbound,
    Refused,
    StepChoice,
    TokenKey,
    gate,
    run_choices,
)
from crosswalk_runtime.plan import load_datasets, load_plan
from crosswalk_runtime.table import RunLog
from crosswalk_runtime.work import Work

REPO = Path(__file__).resolve().parents[2]
SHARED = REPO / "packages" / "contract" / "fixtures" / "confidential.json"
CASES = json.loads(SHARED.read_text(encoding="utf-8"))["cases"]

# Values no sentence of the runtime could hold by chance.
SECRET = "Quillfeather Zantovic"
OTHER_SECRET = "Marrowgate Ilsabeth"
KEY = TokenKey(bytes(range(32)))


def mark(card_id: str, column: str | None = None) -> dict[str, Any]:
    return {"id": f"m-{card_id}-{column}", **BY, "cardId": card_id, "columnId": column}


def engine(
    raw_plan: dict[str, Any],
    tables: dict[str, tuple[Sequence[str], Sequence[Sequence[str | None]]]],
    confidential: Sequence[str] = (),
) -> Engine:
    datasets = load_datasets(
        [dataset(found, confidential=found in confidential) for found in tables]
    )
    frames = {found: frame(*table) for found, table in tables.items()}
    prepared = prepare(load_plan(raw_plan, datasets), datasets)
    return Engine(prepared, lambda found: frames[found.id], RunLog(), Work())


def names_of(made: Engine, card_id: str, ids: frozenset[str]) -> set[str]:
    state = made.final(card_id).state
    return {state.names[column] for column in ids}


def choose(step_id: str, **columns: str) -> dict[str, StepChoice]:
    return {step_id: StepChoice("anthropic", "a-model", columns)}


def final_rows(made: Engine, card_id: str):
    return made.card_rows(card_id, len(made.plan.cards[card_id].steps))


STEP = AiStep("ai1", "Step 3 on cases.csv (Classify)")


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
def test_a_shared_case_of_what_is_confidential(case: dict[str, Any]) -> None:
    tables = {item["id"]: (item["columns"], item["rows"]) for item in case["datasets"]}
    confidential = [item["id"] for item in case["datasets"] if item.get("confidential")]
    made = engine(case["plan"], tables, confidential)
    found: dict[str, list[str]] = {}
    for file in case["plan"]["outputs"]:
        point = made.final(str(file["cardId"]))
        secret = made.confidential(str(file["cardId"]))
        found[file["id"]] = [
            point.state.names[resolved]
            for column in file["columns"]
            if (resolved := point.state.resolve(column["columnId"])) in secret
        ]
    assert found == case["confidential"]


def refused_for(made: Engine, card_id: str, column: str, **choices: str) -> Refused:
    with pytest.raises(Refused) as refused:
        gate(STEP, [column], final_rows(made, card_id), None, choose("ai1", **choices), KEY)
    return refused.value


def assert_no_value(error: BaseException) -> None:
    for text in (str(error), repr(error), *error.args):
        assert SECRET not in text and OTHER_SECRET not in text


def test_a_derived_card_cannot_send_the_values_of_a_marked_card() -> None:
    raw = plan(
        output("f", "each", ["parties"]),
        cards=[
            card("cases"),
            derived(
                "each",
                {
                    "kind": "split",
                    "from": start("cases"),
                    "column": "parties",
                    "alongWith": [],
                    "separator": "\n",
                },
                name="Each party",
            ),
        ],
        marks=[mark("cases")],
    )
    made = engine(raw, {"cases": (["parties"], [[f"{SECRET}\n{OTHER_SECRET}"]])})
    error = refused_for(made, "each", "parties", parties="value")
    assert "Step 3 on cases.csv (Classify)" in str(error) and "parties" in str(error)
    assert_no_value(error)


def test_a_bring_over_of_a_confidential_far_column_cannot_be_sent_as_values() -> None:
    raw = plan(
        output("f", "cases", ["case_id", "b1:0"]),
        cards=[card("cases", bring("b1", "firms", ["firm"])), card("firms")],
        marks=[mark("firms", "firm")],
    )
    made = engine(
        raw,
        {
            "cases": (["case_id", "gvkey"], [["C1", "1"]]),
            "firms": (["gvkey", "firm"], [["1", SECRET]]),
        },
    )
    assert_no_value(refused_for(made, "cases", "b1:0", **{"b1:0": "value"}))
    # The column it was paired by is the near card's own, which is not confidential.
    sent = gate(
        STEP, ["case_id"], final_rows(made, "cases"), None, choose("ai1", case_id="value"), KEY
    )
    assert sent.rows == (("C1",),)


def test_a_formula_over_a_confidential_column_cannot_be_sent_as_values() -> None:
    raw = plan(
        output("f", "people", ["f1"]),
        cards=[card("people", formula("f1", "shout", "upper([name])"))],
        marks=[mark("people", "name")],
    )
    made = engine(raw, {"people": (["name"], [[SECRET]])})
    assert_no_value(refused_for(made, "people", "f1", f1="value"))


def test_a_count_summary_of_a_confidential_column_cannot_be_sent_as_values() -> None:
    raw = plan(
        output("f", "by", ["region", "clients", "n"]),
        cards=[
            card("sales"),
            derived(
                "by",
                {
                    "kind": "count",
                    "from": start("sales"),
                    "groupBy": ["region"],
                    "summaries": [
                        {"id": "clients", "kind": "max", "column": "client", "name": "clients"},
                        {"id": "n", "kind": "rows", "column": None, "name": "n"},
                    ],
                },
            ),
        ],
        marks=[mark("sales", "client")],
    )
    made = engine(raw, {"sales": (["region", "client"], [["North", SECRET]])})
    assert_no_value(refused_for(made, "by", "clients", clients="value"))
    sent = gate(STEP, ["n"], final_rows(made, "by"), None, choose("ai1", n="value"), KEY)
    assert sent.rows == (("1",),)


def test_a_stack_cannot_send_the_values_of_a_column_one_of_its_cards_marked() -> None:
    raw = plan(
        output("f", "both", ["both:name:name"]),
        cards=[
            card("a"),
            card("b"),
            derived("both", {"kind": "stack", "from": [start("a"), start("b")]}),
        ],
        marks=[mark("a", "name")],
    )
    made = engine(raw, {"a": (["name"], [[SECRET]]), "b": (["name"], [[OTHER_SECRET]])})
    assert_no_value(refused_for(made, "both", "both:name:name", **{"both:name:name": "value"}))


def test_a_dataset_sent_as_confidential_marks_every_column_and_every_clean_of_one() -> None:
    raw = plan(output("f", "cases", ["s1"]), cards=[card("cases", clean("s1", "party", trim=True))])
    made = engine(raw, {"cases": (["party"], [[f" {SECRET} "]])}, confidential=["cases"])
    assert made.confidential("cases", 0) == {"party"}
    assert made.confidential("cases") == {"s1"}
    assert_no_value(refused_for(made, "cases", "s1", s1="value"))
    # The column is asked for by the id it had, and the gate follows it to the cleaned one.
    assert_no_value(refused_for(made, "cases", "party", party="value"))


def test_a_mark_added_after_a_step_was_cached_still_counts(tmp_path: Path) -> None:
    tables = {"cases": (["party"], [[SECRET]])}
    unmarked = plan(
        output("f", "cases", ["f1"]), cards=[card("cases", formula("f1", "x", "[party]"))]
    )
    marked = {**unmarked, "marks": [mark("cases", "party")]}
    datasets = load_datasets([dataset("cases")])
    frames = {"cases": frame(*tables["cases"])}
    from crosswalk_runtime.cache import Cache

    cache = tmp_path / "cache"
    for raw, expected in ((unmarked, frozenset()), (marked, frozenset({"party", "f1"}))):
        work = Work(None, Cache(cache), lambda _dataset: "same", lambda _dataset: 1)
        made = Engine(
            prepare(load_plan(raw, datasets), datasets),
            lambda found: frames[found.id],
            RunLog(),
            work,
        )
        assert made.confidential("cases") == expected


def test_tokens_are_sent_for_a_confidential_column_and_hold_no_value() -> None:
    raw = plan(output("f", "cases", ["party"]), cards=[card("cases")], marks=[mark("cases")])
    made = engine(raw, {"cases": (["party"], [[SECRET], [OTHER_SECRET], [SECRET], [None]])})
    sent = gate(
        STEP, ["party"], final_rows(made, "cases"), None, choose("ai1", party="tokens"), KEY
    )
    tokens = [row[0] for row in sent.rows]
    assert tokens[0] == tokens[2] != tokens[1]
    assert tokens[3] is None
    assert all(token is None or token.startswith(TOKEN_PREFIX) for token in tokens)
    shown = repr(sent) + repr(tokens) + repr(KEY)
    assert SECRET not in shown and OTHER_SECRET not in shown
    assert sent.sent_as == ("tokens",) and sent.columns == ("party",)


def test_the_gate_returns_only_the_approved_columns_and_rows() -> None:
    raw = plan(output("f", "cases", ["a"]), cards=[card("cases")])
    made = engine(raw, {"cases": (["a", "b", "c"], [["1", "2", "3"], ["4", "5", "6"]])})
    sent = gate(
        STEP,
        ["c", "a"],
        final_rows(made, "cases"),
        [1],
        choose("ai1", a="value", b="value", c="tokens"),
        KEY,
    )
    assert sent.columns == ("c", "a")
    assert sent.rows == ((KEY.token("6"), "4"),)
    assert (sent.provider, sent.model, sent.step_id) == ("anthropic", "a-model", "ai1")


def test_the_gate_refuses_a_step_without_choices_a_model_or_a_column_chosen() -> None:
    raw = plan(output("f", "cases", ["a"]), cards=[card("cases")])
    made = engine(raw, {"cases": (["a", "b"], [[SECRET, OTHER_SECRET]])})
    rows = final_rows(made, "cases")
    with pytest.raises(Refused, match="has no choices of what it may send"):
        gate(STEP, ["a"], rows, None, {}, KEY)
    with pytest.raises(Refused, match="has no model chosen"):
        gate(STEP, ["a"], rows, None, {"ai1": StepChoice(None, None, {"a": "value"})}, KEY)
    with pytest.raises(Refused) as refused:
        gate(STEP, ["a", "b"], rows, None, choose("ai1", a="value"), KEY)
    assert str(refused.value) == (
        "Step 3 on cases.csv (Classify) needs b, which was chosen not to be sent, so it cannot run."
    )
    with pytest.raises(Refused, match="no longer has"):
        gate(STEP, ["gone"], rows, None, choose("ai1", gone="value"), KEY)
    with pytest.raises(Refused, match="not one it knows"):
        gate(STEP, ["a"], rows, None, choose("ai1", a="everything"), KEY)


def test_the_gate_is_the_only_way_to_make_what_is_sent() -> None:
    raw = plan(output("f", "cases", ["a"]), cards=[card("cases")])
    made = engine(raw, {"cases": (["a"], [["x"]])})
    sent = gate(STEP, ["a"], final_rows(made, "cases"), None, choose("ai1", a="value"), KEY)
    assert isinstance(sent, Outbound)
    fields = {
        "step_id": "ai1",
        "provider": "anthropic",
        "model": "m",
        "columns": ("a",),
        "sent_as": ("value",),
        "rows": ((SECRET,),),
    }
    for seal in (None, object(), sent):
        with pytest.raises(TypeError, match="Only the outbound gate"):
            Outbound(seal, **fields)
    with pytest.raises(TypeError):
        sent.rows = ((SECRET,),)  # type: ignore[misc]
    with pytest.raises(TypeError):
        del sent.rows
    for copied in (copy.copy, copy.deepcopy, pickle.dumps):
        with pytest.raises(TypeError):
            copied(sent)


def test_tokens_are_the_same_within_a_data_folder_and_differ_across_folders(
    tmp_path: Path,
) -> None:
    def folder(name: str) -> Path:
        path = tmp_path / name
        (path / TOKEN_KEY).parent.mkdir(parents=True)
        (path / TOKEN_KEY).write_text(secrets.token_bytes(32).hex() + "\n", encoding="ascii")
        return path

    first, second = folder("one"), folder("two")
    assert TokenKey.of_folder(first).token(SECRET) == TokenKey.of_folder(first).token(SECRET)
    assert TokenKey.of_folder(first).token(f"  {SECRET} ") == TokenKey.of_folder(first).token(
        SECRET
    )
    assert TokenKey.of_folder(first).token(SECRET) != TokenKey.of_folder(second).token(SECRET)
    with pytest.raises(PlanError, match="key for tokens is missing"):
        TokenKey.of_folder(tmp_path / "none")


def test_the_choices_are_read_from_the_plan() -> None:
    raw = {
        **plan(output("f", "cases", ["a"]), cards=[card("cases")]),
        "runChoices": {
            "aiSteps": {
                "c1": {
                    "provider": "openai",
                    "model": "m",
                    "columns": [{"columnId": "a", "send": "tokens"}],
                }
            }
        },
    }
    datasets = load_datasets([dataset("cases")])
    assert run_choices(load_plan(raw, datasets)) == {
        "c1": StepChoice("openai", "m", {"a": "tokens"})
    }
    assert run_choices(load_plan(plan(output("f", "cases", ["a"])), datasets)) == {}


def test_a_refused_value_is_in_no_error_log_or_run_record(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Until the AI steps arrive, a run's cards are followed by a gate asked to send a secret."""
    folder = tmp_path / "data"
    folder.mkdir()
    write_csv(folder, "cases.csv", ["party", "state"], [[SECRET, "NY"], [OTHER_SECRET, "CA"]])
    raw = plan(
        output("f", "cases", ["party", "state"]),
        cards=[card("cases")],
        marks=[mark("cases", "party")],
    )
    real = carry_out

    def with_an_ai_step(prepared, read, log, work=None, **kwargs):
        outcome = real(prepared, read, log, work, **kwargs)
        made = Engine(prepared, read, log, Work())
        gate(
            STEP,
            ["party", "state"],
            final_rows(made, "cases"),
            None,
            choose("ai1", party="value", state="value"),
            KEY,
        )
        return outcome

    monkeypatch.setattr(api, "carry_out", with_an_ai_step)
    caplog.set_level(logging.DEBUG)
    with pytest.raises(Refused) as refused:
        run(
            raw,
            [dataset("cases")],
            folder,
            folder / "crosswalk" / "canvas",
            dt.datetime(2026, 11, 29),
        )
    assert_no_value(refused.value)
    assert "party" in str(refused.value)
    (run_folder,) = (folder / "crosswalk" / "canvas" / "runs").iterdir()
    record = json.loads((run_folder / "run.json").read_text(encoding="utf-8"))
    assert record["state"] == "failed" and "party" in record["error"]
    for written in (run_folder / "run.json", run_folder / "log.txt"):
        text = written.read_text(encoding="utf-8")
        assert SECRET not in text and OTHER_SECRET not in text
    assert SECRET not in caplog.text and OTHER_SECRET not in caplog.text
