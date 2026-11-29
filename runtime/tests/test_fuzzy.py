"""How deep a name match goes: fuzzy matching on raw or cleaned names, after every rule."""

from __future__ import annotations

import csv
import datetime as dt
import random
import time
from pathlib import Path
from typing import Any

import polars as pl
import pytest

from conftest import (
    bring,
    card,
    columns_pairing,
    dataset,
    name_match,
    output,
    plan,
    rule,
    write_csv,
)
from crosswalk_runtime import PlanError, draw_examples, estimate, measure, run
from crosswalk_runtime.plan import rule_problems
from crosswalk_runtime.templates.fuzzy import close_names, pieces, similarity
from crosswalk_runtime.templates.match import (
    decisions_frame,
    decisions_from_frame,
    name_decisions,
)

NOW = dt.datetime(2026, 11, 29, 16, 0, 0)


def cells(columns: dict[str, list[str | None]]):
    return lambda column: columns[column]


def depth(on: str = "cleaned", match_at: float | None = 0.9, candidates: int = 3) -> dict[str, Any]:
    return {"fuzzy": {"on": on, "candidates": candidates, "matchAt": match_at}, "ai": None}


def decide(
    near: list[str | None],
    far: list[str | None],
    *,
    reviewed: list[tuple[str | None, str | None, bool]] | None = None,
    columns: tuple[dict[str, list[str | None]], dict[str, list[str | None]]] | None = None,
    **options: Any,
):
    fuzzy = options.pop("fuzzy", depth())
    settings = {**name_match(**options), "depth": fuzzy}
    near_columns, far_columns = columns or ({}, {})
    return name_decisions(
        settings,
        cells({"name": near, **near_columns}),
        cells({"name": far, **far_columns}),
        "name",
        "name",
        len(near),
        reviewed=reviewed or (),
    )


# The similarity and the search.


def test_the_similarity_is_shared_three_letter_pieces() -> None:
    assert pieces("AB") == {" AB", "AB "}
    assert similarity("ACME", "ACME") == 1.0
    assert similarity("ACME HOLDINGS", "ACME HOLDING") == pytest.approx(0.88)
    assert similarity("ACME", "ZYXW") == 0.0
    assert similarity("GLOBEX", "GLOBEX GROUP") == similarity("GLOBEX GROUP", "GLOBEX")


def test_the_search_finds_what_comparing_every_pair_finds() -> None:
    draw = random.Random(5)
    letters = "ABCDEFGH "
    far = ["".join(draw.choice(letters) for _ in range(draw.randint(2, 12))).strip() or "A"]
    far += ["".join(draw.choice(letters) for _ in range(draw.randint(2, 12))).strip() or "B"]
    far += [
        "".join(draw.choice(letters) for _ in range(draw.randint(2, 12))).strip() or "C"
        for _ in range(400)
    ]
    near = [name[:-1] + draw.choice(letters) for name in far[:150]]
    near = [name.strip() or "D" for name in near]
    for floor in (0.6, 0.75, 0.9):
        found = close_names(near, far, floor)
        for name in set(near):
            every = sorted(
                (
                    (other, similarity(name, other))
                    for other in set(far)
                    if similarity(name, other) >= floor
                ),
                key=lambda item: (-item[1], item[0]),
            )
            assert found[name] == every


def test_candidates_are_the_same_in_any_order_and_on_every_run() -> None:
    far = ["ORBITAL HOLDINGS", "ORBIT HOLDINGS", "ORBITAL HOLDING", "GLOBEX", "ORBITAL GROUP"]
    near = ["ORBITAL HOLDINGSS", "GLOBEXX"]
    first = close_names(near, far, 0.6)
    assert close_names(list(reversed(near)), list(reversed(far)), 0.6) == first
    assert close_names(near, far, 0.6) == first
    by_row = decide(near, far, fuzzy=depth(match_at=None, candidates=10))
    turned = decide(near, list(reversed(far)), fuzzy=depth(match_at=None, candidates=10))
    names = [[name for _, name, _ in item.candidates] for item in by_row]
    assert names == [[name for _, name, _ in item.candidates] for item in turned]


def test_twenty_thousand_far_names_take_a_few_seconds() -> None:
    draw = random.Random(11)
    words = [
        "".join(draw.choice("ABCDEFGHIJKLMNOPRSTUVWY") for _ in range(draw.randint(3, 9)))
        for _ in range(4000)
    ]
    tails = ["HOLDINGS", "GROUP", "INTERNATIONAL", "SERVICES", "CAPITAL", "SYSTEMS", ""]

    def made_up() -> str:
        return " ".join([*draw.sample(words, draw.randint(1, 3)), draw.choice(tails)]).strip()

    far = [made_up() for _ in range(20_000)]
    near = [name[:-1] if draw.random() < 0.5 else made_up() for name in draw.sample(far, 5_000)]
    started = time.perf_counter()
    found = decide(near, far, fuzzy=depth(match_at=0.9, candidates=5))
    seconds = time.perf_counter() - started
    assert seconds < 5, seconds
    assert any(item.source == "fuzzy" for item in found)


# Where fuzzy matching comes in the pipeline.


def test_without_a_depth_or_with_rules_only_nothing_changes() -> None:
    near, far = ["Acme Inc", "Orbital Holdingss"], ["ACME", "Orbital Holdings"]
    before = name_decisions(
        name_match(), cells({"name": near}), cells({"name": far}), "name", "name", 2
    )
    plain = decide(near, far, fuzzy={"fuzzy": None, "ai": None})
    assert plain == before
    assert [(item.source, item.score, item.candidates) for item in plain] == [
        ("cleaned", None, ()),
        ("none", None, ()),
    ]


def test_rules_come_before_fuzzy_and_exact_always_wins() -> None:
    found = decide(
        ["ORBITAL HOLDINGS", "Orbital Holdings Inc", "ORBITAL HOLDINGSS"],
        ["ORBITAL HOLDINGS", "ORBITAL HOLDING"],
    )
    assert [(item.source, item.partnerRows) for item in found] == [
        ("exact", (0,)),
        ("cleaned", (0,)),
        ("fuzzy", (0,)),
    ]
    # A row the rules matched has no candidates and no score.
    assert found[0].candidates == () and found[0].score is None
    fuzzy = found[2]
    assert fuzzy.decision == "match"
    assert fuzzy.reason == "closest name, 0.90 similar"
    assert fuzzy.score == pytest.approx(similarity("ORBITAL HOLDINGSS", "ORBITAL HOLDINGS"))
    assert [name for _, name, _ in fuzzy.candidates] == ["ORBITAL HOLDINGS", "ORBITAL HOLDING"]


def test_a_reviewed_never_pair_blocks_a_fuzzy_match() -> None:
    near, far = ["ORBITAL HOLDINGSS"], ["ORBITAL HOLDINGS", "ORBITAL HOLDING"]
    assert decide(near, far)[0].partnerRows == (0,)
    blocked = decide(
        near,
        far,
        reviewed=[("Orbital Holdingss", "orbital holdings", False)],
        fuzzy=depth(match_at=0.85),
    )
    # The never pair takes the closest name away, so the next one is matched if close enough.
    assert blocked[0].source == "fuzzy" and blocked[0].partnerRows == (1,)
    assert [name for _, name, _ in blocked[0].candidates] == ["ORBITAL HOLDING"]
    both = decide(
        near,
        far,
        reviewed=[
            ("ORBITAL HOLDINGSS", "ORBITAL HOLDINGS", False),
            ("ORBITAL HOLDINGSS", "ORBITAL HOLDING", False),
        ],
    )
    assert both[0].decision == "no_match" and both[0].candidates == ()


def test_two_names_equally_close_make_no_match() -> None:
    found = decide(["ACME HOLDINGS"], ["ACME HOLDINGS X", "X ACME HOLDINGS", "GLOBEX"])
    assert (found[0].decision, found[0].source, found[0].reason) == (
        "no_match",
        "none",
        "two names are equally close",
    )
    assert len(found[0].candidates) == 2 and found[0].score is None


def test_raw_names_are_compared_as_written_and_cleaned_names_as_cleaned() -> None:
    near, far = ["acme holdings, inc."], ["ACME HOLDING"]
    cleaned = decide(near, far, fuzzy=depth("cleaned", 0.8))
    raw = decide(near, far, fuzzy=depth("raw", 0.8))
    assert cleaned[0].source == "fuzzy" and cleaned[0].nearKey == "ACME HOLDINGS"
    assert raw[0].source == "none"
    assert raw[0].reason.startswith("no name equal after cleaning, and no name is close")


def test_the_threshold_is_reached_at_exactly_its_value() -> None:
    near, far = ["ACME HOLDINGS"], ["ACME HOLDING"]
    score = similarity("ACME HOLDINGS", "ACME HOLDING")
    assert score == 0.88
    at = decide(near, far, fuzzy=depth(match_at=0.88))
    assert at[0].source == "fuzzy" and at[0].reason == "closest name, 0.88 similar"
    above = decide(near, far, fuzzy=depth(match_at=0.89))
    assert (above[0].decision, above[0].source) == ("no_match", "none")
    assert above[0].reason == "the closest name is 0.88 similar, under the 0.89 asked for"
    assert above[0].candidates == ((0, "ACME HOLDING", score),)


def test_without_a_similarity_fuzzy_only_finds_candidates_for_the_ai_step() -> None:
    found = decide(
        ["ORBITAL HOLDINGSS", "NOTHING ALIKE"],
        ["ORBITAL HOLDINGS", "ORBITAL HOLDING", "ORBITAL GROUP"],
        fuzzy=depth(match_at=None, candidates=2),
    )
    assert (found[0].decision, found[0].source, found[0].reason) == (
        "no_match",
        "none",
        "2 candidates found for the AI step",
    )
    assert [row for row, _, _ in found[0].candidates] == [0, 1]
    assert found[1].reason == "no name equal after cleaning, and no name is close"


def test_identifiers_hold_for_fuzzy_matches_as_for_the_rules() -> None:
    columns = ({"state": ["IA"]}, {"state": ["NY", "IA"]})
    found = decide(
        ["ORBITAL HOLDINGSS"],
        ["ORBITAL HOLDINGS", "ORBITAL HOLDING"],
        columns=columns,
        identifiers=[("state", "state")],
        fuzzy=depth(match_at=0.85),
    )
    # The closest name's state disagrees, so the next closest is matched.
    assert found[0].source == "fuzzy" and found[0].partnerRows == (1,)


def test_every_row_of_the_closest_name_is_a_partner() -> None:
    found = decide(["ORBITAL HOLDINGSS"], ["Orbital Holdings", "GLOBEX", "ORBITAL HOLDINGS"])
    assert found[0].partnerRows == (0, 2) and found[0].partners == 2


def test_scores_and_candidates_survive_the_decisions_table() -> None:
    found = decide(["ORBITAL HOLDINGSS", "NOTHING"], ["ORBITAL HOLDINGS"])
    frame = decisions_frame(found)
    assert frame.schema["candidates"] == pl.List(
        pl.Struct({"farRow": pl.Int64, "farName": pl.String, "score": pl.Float64})
    )
    assert decisions_from_frame(frame) == found
    # A table kept before scores and candidates reads as having none.
    older = frame.drop("score", "candidates")
    assert [item.candidates for item in decisions_from_frame(older)] == [(), ()]


# Checking the settings.


def test_fuzzy_without_a_similarity_or_an_ai_step_is_refused() -> None:
    settings = {**name_match(), "depth": depth(match_at=None)}
    assert rule_problems(rule("name_match", names=settings), "Link 1") == [
        "Link 1 finds close names for an AI step it does not have, so it needs the similarity "
        "to match at."
    ]
    lone = {
        **name_match(identifiers=[("a", "b")], mode="identifiers_only"),
        "depth": depth(),
    }
    assert rule_problems(rule("name_match", names=lone), "Link 1") == [
        "Link 1 pairs by identifiers only, so it cannot compare names for close ones."
    ]
    assert rule_problems(rule("name_match", names={**name_match(), "depth": depth()}), "L") == []


# Carried out on files, as the person runs it.

DATASETS = [dataset("people"), dataset("firms")]
PEOPLE = [["p1", "Orbital Holdings"], ["p2", "Orbital Holdingss"], ["p3", "Nothing Alike"]]
FIRMS = [["ORBITAL HOLDINGS", "F1"], ["GLOBEX", "F2"]]


def folder_of(tmp_path: Path) -> Path:
    folder = tmp_path / "linked"
    folder.mkdir(exist_ok=True)
    write_csv(folder, "people.csv", ["id", "firm"], PEOPLE)
    write_csv(folder, "firms.csv", ["name", "code"], FIRMS)
    return folder


def fuzzy_plan(fuzzy: dict[str, Any] | None) -> dict:
    settings = {**name_match(), **({} if fuzzy is None else {"depth": fuzzy})}
    pairing = columns_pairing("firm", "name", rule("name_match", names=settings))
    made = plan(
        output("people-file", "people", ["id", "b1:0"], file_name="people"),
        cards=[card("people", bring("b1", "firms", ["code"], pairing))],
    )
    # A run of a match with fuzzy decisions needs its audit chosen; these are not audited.
    made["runChoices"] = {
        "aiSteps": {},
        "audits": {"b1": {"kind": "none", "judge": None, "seed": 1}},
    }
    return made


def test_a_run_counts_fuzzy_matches_and_keeps_their_candidates(tmp_path: Path) -> None:
    folder = folder_of(tmp_path)
    work = folder / "crosswalk" / "panel"
    done = run(fuzzy_plan(depth()), DATASETS, folder, work, NOW)
    written = (folder / str(done["folder"]) / "people.csv").read_text(encoding="utf-8")
    assert written.splitlines() == ["id,code", "p1,F1", "p2,F1", "p3,"]
    assert done["decisions"][0]["bySource"] == {  # type: ignore[index]
        "exact": 0,
        "cleaned": 1,
        "identifier": 0,
        "reviewed": 0,
        "fuzzy": 1,
        "ai": 0,
        "none": 1,
    }
    kept = pl.read_parquet(folder / str(done["folder"]) / "decisions" / "b1.parquet")
    assert kept.get_column("score").to_list()[:1] == [None]
    drawn = draw_examples(work, Path(str(done["folder"])).name, "b1", "both", 3, 1, NOW)
    with drawn.path.open(encoding="utf-8-sig", newline="") as handle:
        shown = list(csv.DictReader(handle))
    fuzzy = next(row for row in shown if row["Source"] == "fuzzy")
    assert fuzzy["Reason"] == "closest name, 0.90 similar"
    assert fuzzy["Closest names"] == "1. ORBITAL HOLDINGS (0.90)"
    assert fuzzy["Score"] != ""


def test_examples_show_the_candidates_of_a_row_left_for_the_ai_step(tmp_path: Path) -> None:
    folder = folder_of(tmp_path)
    work = folder / "crosswalk" / "panel"
    raw = fuzzy_plan(depth(match_at=None))
    with pytest.raises(PlanError):
        estimate(raw, DATASETS, folder, work)
    done = run(fuzzy_plan(depth(match_at=0.95)), DATASETS, folder, work, NOW)
    drawn = draw_examples(work, Path(str(done["folder"])).name, "b1", "no_match", 5, 1, NOW)
    with drawn.path.open(encoding="utf-8-sig", newline="") as handle:
        shown = list(csv.DictReader(handle))
    assert [row["Reason"] for row in shown] == [
        "the closest name is 0.90 similar, under the 0.95 asked for",
        "no name equal after cleaning, and no name is close",
    ]
    assert shown[0]["Closest names"] == "1. ORBITAL HOLDINGS (0.90)"


def test_the_cache_key_of_the_decisions_includes_the_depth(tmp_path: Path) -> None:
    folder = folder_of(tmp_path)
    work = folder / "crosswalk" / "panel"
    rules = estimate(fuzzy_plan(None), DATASETS, folder, work)
    assert rules["decisions"][0]["bySource"]["fuzzy"] == 0  # type: ignore[index]
    # A depth of rules only is what a plan saved before depths means, and is taken from the cache.
    same = estimate(fuzzy_plan({"fuzzy": None, "ai": None}), DATASETS, folder, work)
    assert same["decisions"] == rules["decisions"]
    deeper = estimate(fuzzy_plan(depth()), DATASETS, folder, work)
    assert deeper["decisions"][0]["bySource"]["fuzzy"] == 1  # type: ignore[index]
    stricter = estimate(fuzzy_plan(depth(match_at=0.95)), DATASETS, folder, work)
    assert stricter["decisions"][0]["bySource"]["fuzzy"] == 0  # type: ignore[index]


def test_measuring_says_how_many_rows_fuzzy_would_match(tmp_path: Path) -> None:
    folder = folder_of(tmp_path)
    work = folder / "crosswalk" / "panel"

    def option(fuzzy: dict[str, Any] | None) -> dict:
        return fuzzy_plan(fuzzy)["cards"][0]["steps"][0]["pairing"]

    request = {
        "near": "people",
        "far": "firms",
        "options": [option(None), option(depth()), option(depth(match_at=0.95))],
    }
    counts = measure(plan(), DATASETS, folder, work, request)["counts"]
    assert [count.get("fuzzyRows") for count in counts] == [None, 1, 0]  # type: ignore[union-attr]
    assert [count["matchedRows"] for count in counts] == [1, 2, 1]  # type: ignore[index]
    # Match evidence is about the cleaning, so it is measured by the rules alone.
    evidence = measure(
        plan(),
        DATASETS,
        folder,
        work,
        {"near": "people", "far": "firms", "options": [option(depth())], "cleanings": True},
    )["counts"]
    assert all("fuzzyRows" not in count for count in evidence)  # type: ignore[operator]
