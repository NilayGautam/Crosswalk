"""The auditor: seeded, stratified sampling, a judge that is never the matcher, and accuracy.

No test reaches a provider: the matcher and the judge are fakes made by the
run's client factory, so every question still goes through the outbound gate
and the AI cache as a real run's would.
"""

from __future__ import annotations

import csv
import json
from pathlib import Path
from typing import Any

import polars as pl
import pytest

from crosswalk_runtime import PlanError, draw_examples, estimate, run
from crosswalk_runtime.ai import AiKeys, Answer, Prompt, ProviderKey, providers_needed
from crosswalk_runtime.ai.claude import system_text
from crosswalk_runtime.audit import (
    CORRECT,
    UNSURE,
    WRONG,
    GroupScore,
    draw_sample,
    group_rows,
    judge_prompt,
    overall,
    read_verdict,
    score_sheet,
    waiting_sheets,
    wilson,
)
from crosswalk_runtime.outbound import Outbound
from crosswalk_runtime.templates.match import Decision, decisions_frame
from test_ai_match import DATASETS, KEY, NOW, SECRET_NAME, FakeMatcher, ai_plan, folder_of

ANTHROPIC_KEY = "sk-ant-made-up-key-for-the-judge-91af"
HAIKU = {"provider": "anthropic", "model": "claude-haiku-5-5"}


def _decision(row: int, decision: str, source: str, near: str, partner: str | None, close=()):
    return Decision(
        nearRow=row,
        decision=decision,
        source=source,
        partners=0 if partner is None else 1,
        firstPartnerRow=None if partner is None else 0,
        partnerRows=() if partner is None else (0,),
        nearValue=near,
        nearKey=near,
        partnerValue=partner,
        partnerKey=partner,
        reason="made up",
        candidates=tuple((0, name, 0.8) for name in close),
    )


def made_up_decisions() -> pl.DataFrame:
    """200 AI matches, 300 rule matches, 100 rows with close names, and some not audited."""
    found = []
    for at in range(200):
        found.append(_decision(len(found), "match", "ai", f"ai {at}", f"AI {at}", ["x"]))
    for at in range(300):
        source = ("exact", "cleaned", "identifier", "fuzzy")[at % 4]
        found.append(_decision(len(found), "match", source, f"rule {at}", f"RULE {at}"))
    for at in range(100):
        found.append(_decision(len(found), "no_match", "ai", f"open {at}", None, ["y"]))
    for at in range(7):
        found.append(_decision(len(found), "match", "reviewed", f"kept {at}", f"KEPT {at}"))
    for at in range(5):
        found.append(_decision(len(found), "no_match", "none", f"alone {at}", None))
    # The same pair of names again: drawn once, as one distinct pair.
    for _ in range(50):
        found.append(_decision(len(found), "match", "ai", "ai 0", "AI 0", ["x"]))
    return decisions_frame(found)


# Sampling.


def test_the_same_seed_gives_the_same_sample_and_another_seed_another() -> None:
    frame = made_up_decisions()
    groups = group_rows(frame)
    wanted = {"ai": 40, "rules": 40, "unmatched": 40}
    first = draw_sample(frame, groups, wanted, 20261129)
    assert draw_sample(frame, groups, wanted, 20261129) == first
    assert draw_sample(frame, groups, wanted, 7) != first


def test_the_sample_is_stratified_by_group_over_distinct_names() -> None:
    frame = made_up_decisions()
    groups = group_rows(frame)
    assert {name: len(rows) for name, rows in groups.items()} == {
        "ai": 250,
        "rules": 300,
        "unmatched": 100,
        "reviewed": 7,
        "no_close_name": 5,
    }
    sample = draw_sample(frame, groups, {"ai": 500, "rules": 10, "unmatched": 30}, 1)
    # Every AI match's distinct pair of names, and the repeated pair only once.
    assert len(sample["ai"]) == 200
    assert len(sample["rules"]) == 10 and len(sample["unmatched"]) == 30
    for group, rows in sample.items():
        assert set(rows) <= set(groups[group])
        assert rows == sorted(rows)
    sources = frame.get_column("source").to_list()
    assert not {sources[row] for rows in sample.values() for row in rows} & {"reviewed"}


# Scoring.


def test_the_wilson_interval_matches_known_values() -> None:
    low, high = wilson(5, 10) or (0, 0)
    assert (round(low, 4), round(high, 4)) == (0.2366, 0.7634)
    low, high = wilson(0, 10) or (0, 0)
    assert (low, round(high, 4)) == (0.0, 0.2775)
    low, high = wilson(10, 10) or (0, 0)
    assert (round(low, 4), high) == (0.7225, 1.0)
    low, high = wilson(81, 100) or (0, 0)
    assert (round(low, 4), round(high, 4)) == (0.7222, 0.8749)
    assert wilson(0, 0) is None


def test_accuracy_is_weighted_by_group_size_and_leaves_unsure_out() -> None:
    scores = [
        GroupScore("ai", size=900, sampled=50, correct=40, wrong=10, unsure=0),
        GroupScore("rules", size=100, sampled=60, correct=50, wrong=0, unsure=10),
    ]
    accuracy, interval = overall(scores)
    # 0.9 x 0.8 + 0.1 x 1.0, not the 90 of 100 judged rows pooled.
    assert accuracy == pytest.approx(0.82)
    assert interval is not None and interval[0] < 0.82 < interval[1]
    # One group alone is that group's own interval.
    one = overall(scores[:1])
    assert one == (pytest.approx(0.8), pytest.approx(wilson(40, 50)))
    assert overall([GroupScore("ai", 10, 5, 0, 0, 5)]) == (None, None)
    assert scores[1].accuracy == 1.0 and scores[1].judged == 50


def test_verdicts_are_read_ignoring_case_and_spaces() -> None:
    assert [read_verdict(text) for text in ["Correct", " WRONG ", "not  sure", "yes", "0"]] == [
        CORRECT,
        WRONG,
        UNSURE,
        CORRECT,
        WRONG,
    ]
    assert read_verdict("probably") is None


# The judge's prompt.


def test_the_judge_answers_correct_wrong_or_unsure_in_one_line() -> None:
    matched = judge_prompt(True)
    assert list(matched.choices) == ["correct", "wrong", "unsure"]
    assert "candidate 1:" in matched.instructions
    unmatched = judge_prompt(False, "Subsidiaries are not the same firm.")
    assert "none of them is the same entity" in unmatched.instructions
    assert unmatched.instructions.endswith("Subsidiaries are not the same firm.")
    # Even a model that explains its decisions in full gives the judge one sentence.
    assert "one short sentence" in system_text(matched, explains=True)
    assert matched.parts()["brief"] is True


# Carried out on files, as the person runs it, with fakes.


class Judge:
    """A fake judge: wrong about one near name, unsure about another, and correct otherwise."""

    def __init__(self, provider: str, model: str) -> None:
        self.provider = provider
        self.model = model
        self.rows: list[dict[str, Any]] = []
        self.prompts: list[Prompt] = []

    def decide(self, prompt: Prompt, payload: Outbound) -> Answer:
        assert type(payload) is Outbound
        assert (payload.provider, payload.model) == (self.provider, self.model)
        row = dict(zip(payload.columns, payload.rows[0], strict=True))
        self.rows.append(row)
        self.prompts.append(prompt)
        near = str(row.get("near: firm"))
        choice = (
            WRONG
            if near == "Initech Systemz"
            else UNSURE
            if near == "Orbital Holdings"
            else CORRECT
        )
        return Answer(choice, 0.9, f"the judge on {near}", self.model, 50, 5)


class Clients:
    """The run's client factory: the Decider matches, and Claude judges."""

    def __init__(self, matcher_answer=None) -> None:
        self.matchers: list[FakeMatcher] = []
        self.judges: list[Judge] = []
        self.matcher_answer = matcher_answer

    def __call__(self, provider: str, model: str, keys: AiKeys):
        if provider == "anthropic":
            judge = Judge(provider, model)
            self.judges.append(judge)
            return judge
        made = FakeMatcher(provider, model, answer=self.matcher_answer)
        self.matchers.append(made)
        return made

    @property
    def judged(self) -> list[dict[str, Any]]:
        return [row for judge in self.judges for row in judge.rows]


def both_keys() -> AiKeys:
    return AiKeys({"openrouter": ProviderKey(KEY), "anthropic": ProviderKey(ANTHROPIC_KEY)})


def wide(seed: int = 11) -> dict[str, Any]:
    return {"kind": "wide", "judge": HAIKU, "seed": seed}


def leaves_initech(row: dict[str, Any]) -> Answer:
    """The matcher picks candidate 1, but leaves Initech with no match."""
    near = row.get("near: firm")
    return Answer(
        "none" if near == "Initech Systemz" else "1",
        0.8,
        None,
        "perplexity/pplx-decider-v1.3:free",
        10,
        1,
    )


def test_a_wide_audit_judges_every_group_and_records_its_accuracy(tmp_path: Path) -> None:
    folder = folder_of(tmp_path)
    work = folder / "crosswalk" / "panel"
    clients = Clients(leaves_initech)
    done = run(
        ai_plan(audit=wide()), DATASETS, folder, work, NOW, ai_keys=both_keys(), ai_clients=clients
    )
    [audit] = done["audits"]
    groups = {group["group"]: group for group in audit["groups"]}
    # Orbital Holdingss twice is one pair; Orbital Holdings matched by its cleaned name.
    assert {name: (item["size"], item["sampled"]) for name, item in groups.items()} == {
        "ai": (2, 1),
        "rules": (1, 1),
        "unmatched": (1, 1),
    }
    assert (audit["correct"], audit["wrong"], audit["unsure"]) == (1, 1, 1)
    assert groups["unmatched"]["wrong"] == 1 and groups["rules"]["unsure"] == 1
    assert audit["state"] == "judged" and audit["judge"] == HAIKU
    assert audit["notAudited"] == {"reviewed": 0, "noCloseName": 1}
    # The AI group's 1 of 1 weighs 2 rows, and the unmatched group's 0 of 1 weighs 1.
    assert audit["accuracy"] == pytest.approx(2 / 3)
    low, high = audit["interval"]
    assert low < 2 / 3 < high
    assert (audit["asked"], audit["cached"]) == (3, 0)
    assert audit["cost"] == pytest.approx((150 * 0.1 + 15 * 0.5) / 1_000_000)
    # The judge was asked about a match with its partner first, and about Initech's candidates.
    assert len(clients.judged) == 3
    matched = next(row for row in clients.judged if row["near: firm"] == "Orbital Holdingss")
    assert matched["candidate 1: name"] == "ORBITAL HOLDINGS"
    record = json.loads((folder / str(done["folder"]) / "run.json").read_text(encoding="utf-8"))
    [kept] = record["audits"]
    assert kept["seed"] == 11 and kept["kind"] == "wide"
    assert set(kept["rows"]) == {"ai", "rules", "unmatched"}
    assert kept["file"] == "audits/b1-wide-11.csv"
    sheet = list(
        csv.DictReader((folder / str(done["folder"]) / kept["file"]).open(encoding="utf-8-sig"))
    )
    assert [row["Verdict"] for row in sheet] == ["correct", "unsure", "wrong"]
    assert all(row["Why"].startswith("the judge on") for row in sheet)
    # A second run asks the judge nothing: its answers are in the AI cache.
    again = Clients(leaves_initech)
    done = run(
        ai_plan(audit=wide()), DATASETS, folder, work, NOW, ai_keys=both_keys(), ai_clients=again
    )
    assert again.judged == [] and done["audits"][0]["cached"] == 3


def test_the_judge_sees_the_same_gated_payload_and_confidential_names_stay_tokens(
    tmp_path: Path,
) -> None:
    people = [["p1", SECRET_NAME, "IA"]]
    folder = folder_of(tmp_path, people, [["QUILLFEATHER ZANTOVIC HOLDINGS", "F9", "IA"]])
    marks = [
        {
            "id": "m1",
            "status": "confirmed",
            "createdBy": "user",
            "cardId": "people",
            "columnId": "firm",
        }
    ]
    plan = ai_plan(
        marks=marks,
        send={
            "near:firm": "tokens",
            "far:name": "value",
            "near:state": "value",
            "far:state": "value",
        },
        audit=wide(),
    )
    clients = Clients()
    done = run(
        plan,
        DATASETS,
        folder,
        folder / "crosswalk" / "panel",
        NOW,
        ai_keys=both_keys(),
        ai_clients=clients,
    )
    assert clients.judged and all(
        str(row["near: firm"]).startswith("tok_") for row in clients.judged
    )
    assert SECRET_NAME not in json.dumps(clients.judged)
    run_folder = folder / str(done["folder"])
    for path in (run_folder / "run.json", run_folder / "log.txt"):
        text = path.read_text(encoding="utf-8")
        assert SECRET_NAME not in text and KEY not in text and ANTHROPIC_KEY not in text
    assert SECRET_NAME not in json.dumps(done)


def test_the_judge_is_refused_when_it_is_the_matcher(tmp_path: Path) -> None:
    folder = folder_of(tmp_path)
    same = ai_plan(
        audit={
            "kind": "deep",
            "judge": {"provider": "openrouter", "model": "perplexity/pplx-decider-v1.3:free"},
            "seed": 1,
        }
    )
    clients = Clients()
    with pytest.raises(PlanError) as refused:
        run(
            same,
            DATASETS,
            folder,
            folder / "crosswalk" / "panel",
            NOW,
            ai_keys=both_keys(),
            ai_clients=clients,
        )
    assert str(refused.value) == (
        "Bring over 1 would be judged by Perplexity Decider V1.3 (free), "
        "the model that made its matches. "
        "A model cannot check its own answers, so choose a different judge."
    )
    assert clients.matchers == [] and not (folder / "crosswalk" / "panel" / "runs").exists()


def test_a_run_of_a_fuzzy_or_ai_match_needs_an_audit_chosen(tmp_path: Path) -> None:
    folder = folder_of(tmp_path)
    unchosen = ai_plan()
    del unchosen["runChoices"]["audits"]
    with pytest.raises(PlanError, match="has no audit chosen"):
        run(unchosen, DATASETS, folder, folder / "crosswalk" / "panel", NOW, ai_keys=both_keys())
    # An estimate needs none, and asks nobody.
    done = estimate(unchosen, DATASETS, folder, folder / "crosswalk" / "panel")
    assert done["audits"] == []


def test_an_estimate_with_an_audit_chosen_asks_neither_the_matcher_nor_the_judge(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = folder_of(tmp_path)

    def never(*_args: Any, **_kwargs: Any) -> None:
        raise AssertionError("An estimate made a client.")

    monkeypatch.setattr("crosswalk_runtime.ai.decide.make_client", never)
    monkeypatch.setattr("crosswalk_runtime.api.make_client", never)
    done = estimate(ai_plan(audit=wide()), DATASETS, folder, folder / "crosswalk" / "panel")
    assert done["audits"] == []
    assert not (folder / "crosswalk" / "panel" / "ai-cache").exists()


def test_the_judges_provider_is_among_the_keys_a_run_needs() -> None:
    assert providers_needed(ai_plan(audit=wide())) == {"openrouter", "anthropic"}
    assert providers_needed(ai_plan()) == {"openrouter"}


# By hand.


def by_hand_run(tmp_path: Path) -> tuple[Path, Path, dict[str, Any]]:
    folder = folder_of(tmp_path)
    plan = ai_plan(audit={"kind": "by_hand", "judge": None, "perGroup": 5, "seed": 4})
    done = run(
        plan,
        DATASETS,
        folder,
        folder / "crosswalk" / "panel",
        NOW,
        ai_keys=both_keys(),
        ai_clients=Clients(leaves_initech),
    )
    run_folder = folder / str(done["folder"])
    return folder, run_folder, done


def fill(sheet: Path, verdicts: list[str]) -> None:
    with sheet.open(encoding="utf-8-sig", newline="") as handle:
        rows = list(csv.DictReader(handle))
    header = list(rows[0])
    for row, verdict in zip(rows, verdicts, strict=True):
        row["Verdict"] = verdict
    with sheet.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, header)
        writer.writeheader()
        writer.writerows(rows)


def test_a_sheet_filled_by_hand_is_scored_and_recorded(tmp_path: Path) -> None:
    folder, run_folder, done = by_hand_run(tmp_path)
    [audit] = done["audits"]
    assert audit["state"] == "waiting" and audit["judge"] is None and audit["accuracy"] is None
    sheet = run_folder / "audits" / str(audit["sheet"])
    assert waiting_sheets(folder) == [sheet]
    with sheet.open(encoding="utf-8-sig") as handle:
        rows = list(csv.DictReader(handle))
    assert [row["Verdict"] for row in rows] == ["", "", ""]
    assert list(rows[0])[:2] == ["Audit row", "Group"]
    fill(sheet, ["Correct", "yes", " wrong "])
    found = score_sheet(sheet)
    assert found.label == "Bring over 1"
    assert (found.entry["correct"], found.entry["wrong"], found.entry["unsure"]) == (2, 1, 0)
    assert found.entry["state"] == "judged"
    record = json.loads((run_folder / "run.json").read_text(encoding="utf-8"))
    assert record["audits"][0]["accuracy"] == found.entry["accuracy"]
    assert waiting_sheets(folder) == []
    # The audited rows can be seen as examples, with their verdicts.
    drawn = draw_examples(
        folder / "crosswalk" / "panel", run_folder.name, "b1", "audited", 20, 3, NOW
    )
    assert drawn.count == 3
    with drawn.path.open(encoding="utf-8-sig") as handle:
        shown = list(csv.DictReader(handle))
    assert sorted(row["Audit verdict"] for row in shown) == sorted(["Correct", "yes", "wrong"])


def test_a_sheet_not_done_or_with_a_verdict_that_does_not_read_is_reported_without_quoting(
    tmp_path: Path,
) -> None:
    _, run_folder, done = by_hand_run(tmp_path)
    sheet = run_folder / "audits" / str(done["audits"][0]["sheet"])
    strange = "Zorblax maybe-ish 42"
    fill(sheet, ["correct", strange, ""])
    with pytest.raises(PlanError) as refused:
        score_sheet(sheet)
    told = " ".join(refused.value.problems)
    assert told == (
        "Row 3 of the sheet has a verdict Crosswalk cannot read. Write correct, wrong, or unsure. "
        "Row 4 of the sheet has no verdict yet. Write correct, wrong, or unsure in each."
    )
    assert strange not in told
    record = json.loads((run_folder / "run.json").read_text(encoding="utf-8"))
    assert record["audits"][0]["state"] == "waiting"


def test_a_file_that_is_not_a_verdict_sheet_is_refused(tmp_path: Path) -> None:
    other = tmp_path / "sheet.csv"
    other.write_text("a,b\n1,2\n", encoding="utf-8")
    with pytest.raises(PlanError, match="not a verdict sheet"):
        score_sheet(other)
