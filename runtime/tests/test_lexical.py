"""The lexical stage of a name match's close-name step, as spec/Tech.md's Match decisions say.

Its intent is the lexical matching plan: close names scored word by word for
their kind, with a switch and a weight per scorer, a match only when one name
is clearly ahead, an initial alone never a match, and plans saved before the
stage deciding as they did.
"""

from __future__ import annotations

import csv
import datetime as dt
import random
import time
from collections import defaultdict
from dataclasses import replace
from pathlib import Path
from typing import Any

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
from crosswalk_runtime import compile_plan, run
from crosswalk_runtime.plan import rule_problems
from crosswalk_runtime.templates.fuzzy import similarity
from crosswalk_runtime.templates.lexical import Stage
from crosswalk_runtime.templates.match import AiPick, name_decisions
from crosswalk_runtime.templates.text import clean_name

NOW = dt.datetime(2026, 12, 1, 12, 0, 0)


# The scorers' weights as a new step gets them: DEFAULT_SCORERS in the contract's plan.ts.
DEFAULT_WEIGHTS = {
    "accents": 1.0,
    "wordOrder": 1.0,
    "initials": 0.9,
    "nicknames": 0.95,
    "typos": 0.92,
}


def lexical(kind: str = "other", off: tuple[str, ...] = (), **weights: float) -> dict[str, Any]:
    scorers = {
        name: {"on": name not in off, "weight": weights.get(name, weight)}
        for name, weight in DEFAULT_WEIGHTS.items()
    }
    return {"version": "1", "kind": kind, "scorers": scorers}


def depth(
    stage: dict[str, Any] | None, match_at: float | None = 0.9, candidates: int = 5
) -> dict[str, Any]:
    fuzzy: dict[str, Any] = {"on": "cleaned", "candidates": candidates, "matchAt": match_at}
    if stage is not None:
        fuzzy["lexical"] = stage
    return {"fuzzy": fuzzy, "ai": None if match_at is not None else {"promptVersion": "1"}}


def decide(near, far, stage, *, columns=None, ask=None, match_at=0.9, **options):
    near_columns, far_columns = columns or ({}, {})
    settings = {**name_match(**options), "depth": depth(stage, match_at)}
    return name_decisions(
        settings,
        lambda column: {"name": near, **near_columns}[column],
        lambda column: {"name": far, **far_columns}[column],
        "name",
        "name",
        len(near),
        ask=ask,
    )


def partners(found, far) -> list[str | None]:
    return [far[item.partnerRows[0]] if item.partnerRows else None for item in found]


# A made-up set of firms, each near name hard in its own way: suffixes,
# typos, abbreviations, an acronym, look-alike siblings and firms in another
# state. The state is an identifier that must not disagree.
FIRMS = [
    ["ORBITAL HOLDINGS", "IA"],
    ["ORBITAL HOLDING GROUP", "IA"],
    ["INITECH SYSTEMS", "NY"],
    ["GLOBEX CORPORATION", "CA"],
    ["GLOBEX INTERNATIONAL", "TX"],
    ["LUMEN FIELD INSTRUMENT COMPANY", "MA"],
    ["CEDAR MERIDIAN INDUSTRIAL TECHNOLOGIES WEST", "OR"],
    ["NORTHWIND TRADERS", "WA"],
    ["NORTHWIND TRADING PARTNERS", "WA"],
    ["BLUE HERON CAPITAL MANAGEMENT", "NY"],
    ["BLUE HERON CAPITAL ADVISORS", "NY"],
    ["SAINT LUKES HEALTH SYSTEM", "MO"],
    ["ACME WIDGETS", "OH"],
    ["ACME WIDGETS", "NV"],
    ["PINNACLE BIOSCIENCES", "CA"],
    ["PINNACLE BIOSCIENCE HOLDINGS", "CA"],
    ["MERIDIAN TRUST BANK", "IL"],
    ["KESTREL AEROSPACE", "CO"],
    ["HARBOR POINT LOGISTICS", "FL"],
    ["SILVERLINE COMMUNICATIONS", "GA"],
]
# Near name, state, and the row of FIRMS that is its right partner, or None when none is.
NAMES = [
    ["Orbital Holdings Inc", "IA", 0],
    ["Orbital Holdingss", "IA", 0],
    ["Initech Systemz", "NY", 2],
    ["Globex Corp", "CA", 3],
    ["Globex Intl", "TX", 4],
    ["LFIC", "MA", 5],
    ["Cedar Meridian Industrial Technologies East", "OR", None],
    ["Northwind Traders Co", "WA", 7],
    ["Northwind Trading", "WA", None],
    ["Blue Heron Capital Mgmt", "NY", 9],
    ["Blue Heron Capital", "NY", None],
    ["St. Luke's Health System", "MO", 11],
    ["Acme Widget", "NV", 13],
    ["Pinnacle Biosciences Inc", "CA", 14],
    ["Pinnacle Bioscience Holdings Inc", "CA", 15],
    ["Meridian Trust Bank NA", "IL", 16],
    ["Harbour Point Logistics", "FL", 18],
    ["Silverline Comms", "GA", 19],
    ["Kestrel Aero", "CO", 17],
    ["Globex", "NY", None],
    ["Orbital Holdings", "WA", None],
    ["Zephyr Analytics", "CA", None],
]


def firms(stage, near=NAMES, match_at=0.9):
    return decide(
        [row[0] for row in near],
        [row[0] for row in FIRMS],
        stage,
        columns=({"state": [row[1] for row in near]}, {"state": [row[1] for row in FIRMS]}),
        identifiers=[("state", "state")],
        match_at=match_at,
    )


def test_the_made_up_firms_match_at_least_twelve_rightly_and_none_wrongly() -> None:
    found = firms(lexical("organizations"))
    right = [item.partnerRows == (row[2],) for item, row in zip(found, NAMES, strict=True)]
    wrong = [
        bool(item.partnerRows) and item.partnerRows != (row[2],)
        for item, row in zip(found, NAMES, strict=True)
    ]
    assert sum(right) >= 12
    assert sum(wrong) == 0
    # Today's one score, for the same rows, matches fewer.
    assert sum(bool(item.partnerRows) for item in firms(None)) < sum(right)


def test_every_right_partner_is_matched_or_offered_the_acronym_too() -> None:
    found = firms(lexical("organizations"))
    for item, row in zip(found, NAMES, strict=True):
        if row[2] is not None:
            offered = [*item.partnerRows, *[candidate[0] for candidate in item.candidates]]
            assert row[2] in offered, row[0]
    acronym = found[5]
    assert acronym.partnerRows == ()
    assert acronym.reason == "the closest name is 0.70 similar, under the 0.9 asked for"


def test_a_name_between_two_alike_firms_is_no_match() -> None:
    found = firms(lexical("organizations"))
    assert found[8].partnerRows == () and found[10].partnerRows == ()
    assert [candidate[0] for candidate in found[10].candidates] == [10, 9]


def test_a_close_name_only_just_ahead_of_the_next_is_no_match() -> None:
    far = ["PINNACLE BIOSCIENCES", "PINNACLE BIOSCIENCE LABS"]
    found = decide(["Pinnacle Bioscience"], far, lexical("organizations"))[0]
    assert found.partnerRows == ()
    assert found.reason == "the closest name is not clearly ahead of the next"
    assert [candidate[0] for candidate in found.candidates] == [0, 1]


def test_a_stage_match_says_what_it_rests_on_and_never_quotes_a_cell() -> None:
    found = firms(lexical("organizations"))
    assert found[1].source == "fuzzy"
    assert found[1].reason == "closest name, 0.97 similar, by a typo"
    assert found[4].reason == "closest name, 1.00 similar, by the same words after standardizing"
    assert found[6].reason == (
        "no name equal after cleaning, and the close names were ruled out: "
        "a word such as North or South differs"
    )
    for item, row in zip(found, NAMES, strict=True):
        assert row[0].upper() not in item.reason.upper()


def test_the_decisions_are_the_same_in_any_row_order() -> None:
    order = list(range(len(NAMES)))
    random.Random(42).shuffle(order)
    first = firms(lexical("organizations"))
    turned = firms(lexical("organizations"), near=[NAMES[at] for at in order])
    assert [replace(item, nearRow=0) for item in turned] == [
        replace(first[at], nearRow=0) for at in order
    ]


def test_the_far_file_in_another_order_gives_the_same_partners() -> None:
    near = ["Bob Smith", "Jose Alvarez", "Maria Garcia"]
    far = ["SMITH, ROBERT", "José Álvarez", "Garcia Maria", "SMITH, ROBERTA", "Mario Garcia"]
    found = partners(decide(near, far, lexical("people")), far)
    turned = list(reversed(far))
    assert partners(decide(near, turned, lexical("people")), turned) == found
    assert found == ["SMITH, ROBERT", "José Álvarez", "Garcia Maria"]


def test_a_far_name_written_two_ways_is_judged_by_its_best_way_in_any_order() -> None:
    # Both clean to SMITH ROBERT; only the comma says which word is the surname.
    far = ["SMITH ROBERT", "Smith, Robert"]
    for written in (far, list(reversed(far))):
        found = decide(["Bob Smith"], written, lexical("people"))[0]
        assert found.partnerRows == (0, 1)
        assert found.reason == "closest name, 0.97 similar, by word order and a nickname"


def test_a_far_name_written_two_ways_counts_once_in_how_rare_a_word_is() -> None:
    def score(acme: list[str]) -> float:
        far = {"ACME HOLDINGS": acme, "ORBITAL HOLDINGS": ["ORBITAL HOLDINGS"]}
        looked = Stage(lexical("organizations"), far).look(
            "Orbital Holdingz", "ORBITAL HOLDINGZ", {}, 0.6
        )
        return next(item.score for item in looked if item.farKey == "ORBITAL HOLDINGS")

    assert score(["Acme Holdings", "ACME HOLDINGS"]) == score(["ACME HOLDINGS"])


def test_every_offered_name_carries_its_real_spelling_score() -> None:
    far = ["KESTREL AEROSPACE", "KESTREL AVIATION SERVICES"]
    stage = Stage(lexical("organizations"), {name: [name] for name in far})
    looked = stage.look("Kestrel Aero", "KESTREL AERO", {}, 0.6)
    assert {item.farKey: item.spelled for item in looked} == {
        "KESTREL AEROSPACE": similarity("KESTREL AERO", "KESTREL AEROSPACE")
    }


# Each kind of name, and each scorer's switch and weight.

PEOPLE = ["SMITH, ROBERT", "JOHNSON, JOHN", "Joe Martinez Jr", "José Álvarez"]


def test_people_match_by_nickname_word_order_and_accents() -> None:
    found = decide(["Bob Smith", "Jose Alvarez"], PEOPLE, lexical("people"))
    assert partners(found, PEOPLE) == ["SMITH, ROBERT", "José Álvarez"]
    assert found[0].reason == "closest name, 0.97 similar, by word order and a nickname"
    assert found[1].reason == "closest name, 1.00 similar, by accents"


def test_an_initial_alone_never_matches_but_is_offered() -> None:
    found = decide(["J Johnson"], PEOPLE, lexical("people"))[0]
    assert found.partnerRows == ()
    assert found.reason == "the closest name agrees in part by an initial"
    assert [candidate[0] for candidate in found.candidates] == [1]


def test_a_name_resting_in_part_on_an_initial_is_offered_not_matched() -> None:
    # A name whose words agree but for an initial, a middle one included, is
    # offered to an AI step among the candidates, in either order.
    far = ["JOHN ANDREW SMITH", "MARIA CANTWELL", "ROBERT JOHNSON"]
    near = ["John A Smith", "Cantwell, M."]
    for kind in ("people", "other"):
        found = decide(near, far, lexical(kind))
        assert [item.partnerRows for item in found] == [(), ()], kind
        assert {item.reason for item in found} == {
            "the closest name agrees in part by an initial"
        }, kind
        assert [item.candidates[0][0] for item in found] == [0, 1], kind


def test_a_short_surname_one_letter_off_is_offered_not_matched() -> None:
    # Wei Li and Wei Lin are two people, for an AI step to tell apart.
    far = ["WEI LIN", "ALICE WONG"]
    found = decide(["Wei Li"], far, lexical("people"))[0]
    assert found.partnerRows == ()
    assert [candidate[0] for candidate in found.candidates][:1] == [0]


def test_a_scorer_switched_off_gives_no_credit() -> None:
    near = ["Bob Smith", "Jose Alvarez"]
    found = decide(near, PEOPLE, lexical("people", off=("nicknames", "wordOrder", "accents")))
    assert partners(found, PEOPLE) == [None, None]


def test_a_lower_weight_lowers_the_score() -> None:
    found = decide(["Bob Smith"], PEOPLE, lexical("people", nicknames=0.5))[0]
    assert found.partnerRows == ()
    assert found.reason == "the closest name is 0.75 similar, under the 0.9 asked for"


def test_word_order_is_its_own_switch_for_firms() -> None:
    far = ["WIDGETS ACME HOLDINGS", "ACME TOOLS"]
    on = decide(["Acme Widgets Holdings"], far, lexical("organizations"))[0]
    off = decide(["Acme Widgets Holdings"], far, lexical("organizations", off=("wordOrder",)))[0]
    assert on.reason == "closest name, 1.00 similar, by word order"
    assert off.reason != on.reason


def test_vetoes_part_names_whose_numbers_generation_or_direction_differ() -> None:
    far = ["ROUTE 67 DINER", "SOUTH STAR BAKERY", "Joe Martinez Jr"]
    firms_found = decide(["Route 66 Diner", "North Star Bakery"], far, lexical("organizations"))
    people_found = decide(["Joe Martinez Sr"], far, lexical("people"))
    reasons = [item.reason.rsplit(": ", 1)[-1] for item in [*firms_found, *people_found]]
    assert reasons == [
        "numbers differ",
        "a word such as North or South differs",
        "Jr. and Sr. differ",
    ]
    assert all(item.partnerRows == () for item in [*firms_found, *people_found])


def test_drugs_set_aside_salts_and_doses_and_places_spell_out_abbreviations() -> None:
    drugs = ["ATORVASTATIN", "ROSUVASTATIN"]
    found = decide(["Atorvastatin calcium 10 mg tablet"], drugs, lexical("drugs"))
    assert partners(found, drugs) == ["ATORVASTATIN"]
    places = ["ST LOUIS", "FORT WORTH"]
    found = decide(["Saint Louis", "Ft Worth"], places, lexical("places"))
    assert partners(found, places) == ["ST LOUIS", "FORT WORTH"]


# Plans saved before the stage, and the AI step.


def test_a_plan_without_the_stage_decides_as_before() -> None:
    near = ["Bob Smith", "Globex Intl", "Orbital Holdingss"]
    far = ["SMITH, ROBERT", "GLOBEX INTERNATIONAL", "ORBITAL HOLDINGS"]
    found = decide(near, far, None)
    assert partners(found, far) == [None, None, "ORBITAL HOLDINGS"]
    assert found[2].reason == "closest name, 0.90 similar"


def test_a_stage_version_this_runtime_does_not_know_is_refused() -> None:
    settings = {**name_match(), "depth": depth({**lexical(), "version": "2"})}
    assert rule_problems(rule("name_match", names=settings), "Link 1") == [
        "Link 1 scores close names in a way this version of Crosswalk does not know. "
        "Choose close names again."
    ]
    known = {**name_match(), "depth": depth(lexical())}
    assert rule_problems(rule("name_match", names=known), "Link 1") == []


def test_with_the_ai_step_the_stage_only_offers_names() -> None:
    asked: list[Any] = []

    def ask(questions):
        asked.extend(questions)
        return [
            AiPick("1", 0.9, None, "perplexity/pplx-decider-v1.3:free", "System 1")
            for _ in questions
        ]

    far = [*PEOPLE, "GLOBEX INTERNATIONAL"]
    alone = decide(["Bob Smith", "Globex Intl"], far, lexical("people"))
    assert partners(alone, far) == ["SMITH, ROBERT", None]
    found = decide(["Bob Smith"], far, lexical("people"), ask=ask, match_at=None)[0]
    assert found.source == "ai"
    assert [candidate[0] for candidate in found.candidates] == [0]
    assert len(asked) == 1


# On files, as the person runs it.

DATASETS = [dataset("people"), dataset("firms")]


def lexical_plan() -> dict:
    settings = {**name_match(), "depth": depth(lexical("people"))}
    pairing = columns_pairing("name", "name", rule("name_match", names=settings))
    made = plan(
        output("people-file", "people", ["id", "b1:0"], file_name="people"),
        cards=[card("people", bring("b1", "firms", ["code"], pairing))],
    )
    made["runChoices"] = {
        "aiSteps": {},
        "audits": {"b1": {"kind": "none", "judge": None, "seed": 1}},
    }
    return made


def test_a_run_writes_the_same_bytes_twice_and_compiles_the_same_script(tmp_path: Path) -> None:
    folder = tmp_path / "linked"
    folder.mkdir()
    write_csv(folder, "people.csv", ["id", "name"], [["p1", "Bob Smith"], ["p2", "J Johnson"]])
    write_csv(
        folder, "firms.csv", ["name", "code"], [["SMITH, ROBERT", "F1"], ["JOHNSON, JOHN", "F2"]]
    )
    written = []
    for at in range(2):
        done = run(lexical_plan(), DATASETS, folder, folder / "crosswalk" / f"panel{at}", NOW)
        written.append((folder / str(done["folder"]) / "people.csv").read_bytes())
    assert written[0] == written[1]
    assert written[0].decode("utf-8").splitlines() == ["id,code", "p1,F1", "p2,"]
    assert compile_plan(lexical_plan(), DATASETS) == compile_plan(lexical_plan(), DATASETS)


def test_five_thousand_names_against_twenty_thousand_take_under_ten_seconds() -> None:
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
    found = decide(near, far, lexical("organizations"))
    seconds = time.perf_counter() - started
    assert seconds < 10, seconds
    assert any(item.source == "fuzzy" for item in found)


# Public name lists, each a near file and a far file with every name's real
# partners; tests/data/names/SOURCES.md says where they come from.
PUBLIC = Path(__file__).parent / "data" / "names"
KINDS = {
    "agencies": "organizations",
    "cities": "places",
    "companies": "organizations",
    "counties": "places",
    "countries": "places",
    "drugs": "drugs",
    "people": "people",
    "universities": "organizations",
}


def benchmark(stage_of) -> tuple[int, int, int, int]:
    """Names with a real partner, those matched rightly, fuzzy matches to a wrong
    partner, and names whose partner was matched or offered among the candidates."""
    partnered = right = wrong = reached = 0
    for folder, kind in KINDS.items():
        with (PUBLIC / folder / "near.csv").open(encoding="utf-8", newline="") as file:
            near = list(csv.DictReader(file))
        with (PUBLIC / folder / "far.csv").open(encoding="utf-8", newline="") as file:
            far = list(csv.DictReader(file))
        far_names = [row["far_name"] or None for row in far]
        truth = defaultdict(set)
        for at, row in enumerate(far):
            truth[row["entity"]].add(at)
        rows_of = defaultdict(set)
        for at, name in enumerate(far_names):
            rows_of[clean_name(name)].add(at)
        found = decide([row["near_name"] or None for row in near], far_names, stage_of(kind))
        for row, item in zip(near, found, strict=True):
            real = truth[row["entity"]] if row["entity"] else set()
            chosen = set(item.partnerRows)
            if chosen and not chosen & real and item.source == "fuzzy":
                wrong += 1
            if not real:
                continue
            partnered += 1
            if chosen and chosen <= real:
                right += 1
                reached += 1
            elif not chosen and any(
                rows_of[clean_name(far_names[candidate[0]])] & real for candidate in item.candidates
            ):
                reached += 1
    return partnered, right, wrong, reached


def test_on_public_names_the_stage_matches_at_least_2150_rightly_and_70_wrongly_at_most() -> None:
    # The bar the lexical matching plan set at 0.90: at least 2,150 right, at
    # most 70 wrong partners, and at least 70% of names reached.
    partnered, right, wrong, reached = benchmark(lexical)
    assert partnered == 4509
    assert right >= 2150, right
    assert wrong <= 70, wrong
    assert reached / partnered >= 0.70, reached / partnered
