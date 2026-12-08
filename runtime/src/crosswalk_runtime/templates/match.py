"""Which far rows agree with each near row, by a link's or a Bring over's rule.

The four kinds of PLAN.md: exact and normalized ID, each with its second
pair of columns when it has one, the name match by rules only, and
time-aware. A near row's partners are the far rows that agree with it, in
the far card's order.
A name match also says, for each near row, whether it is a match or no
match, where that came from, and why: its decisions.
"""

from __future__ import annotations

import datetime as dt
from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any

import polars as pl

from crosswalk_runtime.plan import SECOND_PAIR_KINDS
from crosswalk_runtime.templates.fuzzy import FLOOR, candidates_found, close_names, shown
from crosswalk_runtime.templates.lexical import MARGIN, SPELLING_MARGIN, Stage, signal_words
from crosswalk_runtime.templates.text import blank, clean_name
from crosswalk_runtime.values import read_date

type Cells = Sequence[str | None]
type Raw = Mapping[str, Any]
# Identifier cells are cleaned with this, as PLAN.md says.
IDENTIFIER_CLEANING = {"trim": True, "stripPunctuation": True, "case": "upper", "padZerosTo": None}


def normalize_cell(text: str | None, settings: Raw) -> str | None:
    """A key cleaned in the order PLAN.md gives: trim, strip punctuation, case, pad.

    Stripping keeps letters and digits only. A key with nothing left is
    blank, and padding never turns it into zeros or shortens a key.
    """
    if text is None:
        return None
    if settings["trim"]:
        text = text.strip()
    if settings["stripPunctuation"]:
        text = "".join(char for char in text if char.isalnum())
    if settings["case"] == "upper":
        text = text.upper()
    elif settings["case"] == "lower":
        text = text.lower()
    if text == "":
        return None
    if settings["padZerosTo"] is not None:
        text = text.rjust(int(settings["padZerosTo"]), "0")
    return text


def _date(text: str | None) -> dt.date | None:
    """A date read as YYYY-MM-DD, a date with a time by its date alone."""
    if text is None:
        return None
    if len(text) > 10 and text[10] == " ":
        text = text[:10]
    return read_date(text, "YYYY-MM-DD")


def _index(keys: Cells) -> dict[str, list[int]]:
    found: dict[str, list[int]] = defaultdict(list)
    for row, key in enumerate(keys):
        if key is not None:
            found[key].append(row)
    return found


def partners(
    rule: Raw,
    near: Callable[[str], Cells],
    far: Callable[[str], Cells],
    left: str,
    right: str,
    near_rows: int,
    reviewed: Sequence[ReviewedPair] = (),
) -> list[list[int]]:
    """Each near row's partners among the far rows, in far order.

    `near` and `far` give a column's cells by its id on each card; `left` is
    the near key and `right` the far key, and the rule's other columns are
    named the same way, left on the near card and right on the far. A name
    match's partners are those of its decisions, `reviewed` its reviewed pairs.
    """
    kind = rule["kind"]
    if kind == "name_match":
        found = name_decisions(
            rule["nameMatch"], near, far, left, right, near_rows, reviewed=reviewed
        )
        return [list(decided.partnerRows) for decided in found]
    settings = rule.get("normalize")

    def keys(cells: Cells) -> list[str | None]:
        if settings is None:
            return list(cells)
        return [normalize_cell(cell, settings) for cell in cells]

    near_keys: list[Any] = keys(near(left))
    far_keys: list[Any] = keys(far(right))
    confirm = rule.get("confirmWith")
    if kind in SECOND_PAIR_KINDS and confirm is not None:
        near_confirm = keys(near(str(confirm["left"])))
        far_confirm = keys(far(str(confirm["right"])))
        near_keys = [
            None if key is None or other is None else (key, other)
            for key, other in zip(near_keys, near_confirm, strict=True)
        ]
        far_keys = [
            None if key is None or other is None else (key, other)
            for key, other in zip(far_keys, far_confirm, strict=True)
        ]
    index = _index(far_keys)
    found = [list(index.get(key, ())) if key is not None else [] for key in near_keys]
    if kind != "time_aware":
        return found
    window = rule["window"]
    near_dates = [_date(cell) for cell in near(str(window["leftDate"]))]
    far_dates = [_date(cell) for cell in far(str(window["rightDate"]))]
    before = dt.timedelta(days=int(window["daysBefore"]))
    after = dt.timedelta(days=int(window["daysAfter"]))
    ends = bool(window["includeEnds"])

    def inside(near_date: dt.date | None, far_date: dt.date | None) -> bool:
        if near_date is None or far_date is None:
            return False
        low, high = near_date - before, near_date + after
        return low <= far_date <= high if ends else low < far_date < high

    return [
        [row for row in rows if inside(near_dates[at], far_dates[row])]
        for at, rows in enumerate(found)
    ]


# Where a name match decision came from. A later step may add its own, so a
# source is any text, not one of these only.
EXACT = "exact"
CLEANED = "cleaned"
IDENTIFIER = "identifier"
REVIEWED = "reviewed"
FUZZY = "fuzzy"
AI = "ai"
NONE = "none"
SOURCES = (EXACT, CLEANED, IDENTIFIER, REVIEWED, FUZZY, AI, NONE)

# The AI's answer that no candidate is the same.
NO_CANDIDATE = "none"
NOT_A_CANDIDATE = "the model's answer was not one of the candidates"

# A close name a fuzzy step found for a row: the first far row of that name,
# the name as that row writes it, and how alike the two names are, 0 to 1.
type Candidate = tuple[int, str | None, float]

# A reviewed pair as its card holds it: the near name, the far name, and
# whether they are the same (True) or never the same (False).
type ReviewedPair = tuple[str | None, str | None, bool]

SAME_VERDICTS = frozenset({"same", "yes", "true", "1"})
NEVER_VERDICTS = frozenset({"never", "no", "false", "0"})


def read_verdict(cell: str | None) -> bool | None:
    """A reviewed pair's verdict: True for same, False for never, None for one it cannot read.

    It is read trimmed and ignoring case, and a blank verdict means same.
    """
    text = "" if cell is None else cell.strip().lower()
    if text == "" or text in SAME_VERDICTS:
        return True
    if text in NEVER_VERDICTS:
        return False
    return None


@dataclass(frozen=True)
class Decision:
    """How one near row of a name match ended, and why.

    `nearRow` counts from 0 on the near card as it stands at the step.
    `partnerRows` are every far row it paired with, in far order, and
    `partners` and `firstPartnerRow` say the same in brief. The values and
    keys are cells of the user's files, so a decision never leaves the
    machine. `confidence` and `model` are for a decision an AI made, and
    null for a rule's. `score` is how alike the names of a fuzzy match are,
    null for a rule's, and `candidates` the close names a fuzzy step found
    for a row the rules left with no match, the closest first. `aiAnswer` is
    what the AI answered for a row it decided: a candidate's number, "none",
    or what it gave instead, which made no match.
    """

    nearRow: int
    decision: str
    source: str
    partners: int
    firstPartnerRow: int | None
    partnerRows: tuple[int, ...]
    nearValue: str | None
    nearKey: str | None
    partnerValue: str | None
    partnerKey: str | None
    reason: str
    confidence: float | None = None
    model: str | None = None
    score: float | None = None
    candidates: tuple[Candidate, ...] = ()
    aiAnswer: str | None = None


@dataclass(frozen=True)
class AiQuestion:
    """What the AI is asked about one near row: which far rows are its candidates.

    `farRows` holds the first far row of each close name, in the order the
    fuzzy step found them, closest first, so candidate 1 is `farRows[0]`.
    """

    nearRow: int
    farRows: tuple[int, ...]


@dataclass(frozen=True)
class AiPick:
    """What the AI answered about one question, as the matcher reads it.

    `choice` is a candidate's number from 1, "none", or anything else the
    model gave, which is no candidate. `by` names who chose in a reason
    written for an answer that gave none, such as "System 1".
    """

    choice: str
    confidence: float | None
    reason: str | None
    model: str
    by: str


# Asks the AI about the questions and gives one pick each, in order, or None
# when it is not asked at all, as in an estimate.
type Ask = Callable[[Sequence[AiQuestion]], Sequence[AiPick] | None]


CANDIDATE_SCHEMA = pl.Struct({"farRow": pl.Int64, "farName": pl.String, "score": pl.Float64})

# The decisions as a table, as a run writes them and the cache keeps them.
DECISION_SCHEMA: dict[str, Any] = {
    "nearRow": pl.Int64,
    "decision": pl.String,
    "source": pl.String,
    "partners": pl.Int64,
    "firstPartnerRow": pl.Int64,
    "partnerRows": pl.List(pl.Int64),
    "nearValue": pl.String,
    "nearKey": pl.String,
    "partnerValue": pl.String,
    "partnerKey": pl.String,
    "reason": pl.String,
    "confidence": pl.Float64,
    "model": pl.String,
    "score": pl.Float64,
    "candidates": pl.List(CANDIDATE_SCHEMA),
    "aiAnswer": pl.String,
}


def decisions_frame(decisions: Sequence[Decision]) -> pl.DataFrame:
    """The decisions as a table, one row each, in near order."""
    columns: dict[str, list[Any]] = {name: [] for name in DECISION_SCHEMA}
    for decided in decisions:
        for name in DECISION_SCHEMA:
            value = getattr(decided, name)
            if name == "partnerRows":
                value = list(value)
            elif name == "candidates":
                value = [
                    {"farRow": far_row, "farName": far_name, "score": score}
                    for far_row, far_name, score in value
                ]
            columns[name].append(value)
    return pl.DataFrame(columns, schema=DECISION_SCHEMA)


def decisions_from_frame(frame: pl.DataFrame) -> list[Decision]:
    """The decisions a table holds, as `decisions_frame` wrote them.

    A table kept before decisions had scores and candidates has none of them.
    """
    missing = [
        pl.lit(None, dtype=kind).alias(name)
        for name, kind in DECISION_SCHEMA.items()
        if name not in frame.columns
    ]
    found = frame.with_columns(missing).select(list(DECISION_SCHEMA))
    return [
        Decision(
            **{
                **row,
                "partnerRows": tuple(row["partnerRows"] or ()),
                "candidates": tuple(
                    (int(item["farRow"]), item["farName"], float(item["score"]))
                    for item in row["candidates"] or ()
                ),
            }
        )
        for row in found.iter_rows(named=True)
    ]


def by_source(decisions: Sequence[Decision]) -> dict[str, int]:
    """How many decisions came from each source, every known source counted, even at 0."""
    counts = dict.fromkeys(SOURCES, 0)
    for decided in decisions:
        counts[decided.source] = counts.get(decided.source, 0) + 1
    return counts


def _listed(words: Sequence[str]) -> str:
    """Words joined as a sentence lists them: a, b, and c."""
    if len(words) <= 2:
        return " and ".join(words)
    return f"{', '.join(words[:-1])}, and {words[-1]}"


def name_decisions(
    settings: Raw,
    near: Callable[[str], Cells],
    far: Callable[[str], Cells],
    left: str,
    right: str,
    near_rows: int,
    named: Callable[[str], str] | None = None,
    *,
    reviewed: Sequence[ReviewedPair] = (),
    ask: Ask | None = None,
) -> list[Decision]:
    """Every near row of a name match as a match or no match, with its source and reason.

    Reviewed pairs come first, their names cleaned as the data's are: a
    "same" pair pairs the row with every far row of that name, and no rule
    is asked. Otherwise names are cleaned as the settings say and compared,
    identifiers confirm or replace them by the identifier mode, and a
    "never" pair takes its far name out of what they found. A name match
    whose `depth` has a fuzzy step then gives the rows left with no match the
    closest far names, which may match them (`_fuzzy_step`), and one with an
    AI step then has `ask` choose among those names for every row still with
    no match (`_ai_step`). `named` gives a near column's name for the
    reasons, which never quote a cell.
    """
    clean = settings["clean"]
    exact = bool(settings["expectExact"])

    def names(cells: Cells) -> list[str | None]:
        if exact:
            return [None if cell is None else blank(cell.strip()) for cell in cells]
        return [
            clean_name(
                cell,
                case=clean["case"],
                punctuation=clean["punctuation"],
                legal_suffixes=clean["legalSuffixes"],
                spaces=clean["spaces"],
            )
            for cell in cells
        ]

    def trimmed(cell: str | None) -> str | None:
        return None if cell is None else blank(cell.strip())

    pairs = list(settings["identifiers"])
    labels = [str(pair["left"]) if named is None else named(str(pair["left"])) for pair in pairs]
    identifiers = [
        (
            [normalize_cell(cell, IDENTIFIER_CLEANING) for cell in near(str(pair["left"]))],
            [normalize_cell(cell, IDENTIFIER_CLEANING) for cell in far(str(pair["right"]))],
        )
        for pair in pairs
    ]
    mode = settings["identifierMode"] if identifiers else "name_no_conflict"
    by_names = mode != "identifiers_only"
    near_raw = list(near(left))
    far_raw = list(far(right))
    # Reviewed pairs are by name, so names are cleaned for them even when identifiers alone pair.
    near_names = names(near_raw) if by_names or reviewed else []
    far_names = names(far_raw) if by_names or reviewed else []
    by_name = _index(far_names) if by_names else {}
    alike: dict[str, set[str]] = defaultdict(set)
    apart: dict[str, set[str]] = defaultdict(set)
    for near_name, far_name, verdict in reviewed:
        near_key, far_key = names([near_name, far_name])
        if near_key is not None and far_key is not None:
            (alike if verdict else apart)[near_key].add(far_key)
    by_reviewed = _index(far_names) if reviewed else {}
    by_identifier = [_index(far_cells) for _, far_cells in identifiers]
    cleanings = [
        word
        for word, chosen in (
            ("case", clean["case"]),
            ("punctuation", clean["punctuation"]),
            ("legal suffixes", clean["legalSuffixes"]),
            ("spaces", clean["spaces"]),
        )
        if chosen
    ]
    unnamed = "no name is equal" if exact else "no name equal after cleaning"

    def agreement(row: int, other: int) -> tuple[list[int], list[int]]:
        """Which identifier pairs agree and which disagree for two rows."""
        agree: list[int] = []
        disagree: list[int] = []
        for at, (near_cells, far_cells) in enumerate(identifiers):
            a, b = near_cells[row], far_cells[other]
            if a is None or b is None:
                continue
            (agree if a == b else disagree).append(at)
        return agree, disagree

    def short_of(row: int, other: int) -> str:
        """Why two rows' identifiers do not all agree: the first that disagrees or is blank."""
        for at, (near_cells, far_cells) in enumerate(identifiers):
            a, b = near_cells[row], far_cells[other]
            if a is None or b is None:
                return f"the {labels[at]} is blank"
            if a != b:
                return f"the {labels[at]} disagrees"
        return "the identifiers do not all agree"

    def agreeing(found: Sequence[int]) -> str:
        words = [labels[at] for at in found]
        return f"the {_listed(words)} {'agrees' if len(words) == 1 else 'agree'}"

    decisions: list[Decision] = []
    for row in range(near_rows):
        reviewed_name = near_names[row] if reviewed else None
        if reviewed_name is not None and reviewed_name in alike:
            # A "never" pair wins over a "same" pair for the same two names.
            trusted = alike[reviewed_name] - apart.get(reviewed_name, set())
            rows = sorted(other for far_key in trusted for other in by_reviewed.get(far_key, ()))
            if rows:
                first = rows[0]
                decisions.append(
                    Decision(
                        nearRow=row,
                        decision="match",
                        source=REVIEWED,
                        partners=len(rows),
                        firstPartnerRow=first,
                        partnerRows=tuple(rows),
                        nearValue=near_raw[row],
                        nearKey=reviewed_name,
                        partnerValue=far_raw[first],
                        partnerKey=far_names[first],
                        reason="a reviewed pair",
                    )
                )
                continue
        name = near_names[row] if by_names else None
        named_rows = list(by_name.get(name, ())) if name is not None else []
        # Why the row found no partner, when it found none.
        missing = unnamed if named_rows or name is not None else "the name is blank"
        if mode == "all_agree":
            rows = [
                other for other in named_rows if len(agreement(row, other)[0]) == len(identifiers)
            ]
            if named_rows and not rows:
                missing = short_of(row, named_rows[0])
        elif mode == "any_agrees":
            candidates = set(named_rows)
            for (near_cells, _), index in zip(identifiers, by_identifier, strict=True):
                key = near_cells[row]
                if key is not None:
                    candidates.update(index.get(key, ()))
            rows = sorted(candidates)
            if not rows:
                missing = (
                    f"{unnamed}, and no identifier is equal"
                    if name is not None
                    else "the name is blank, and no identifier is equal"
                )
        elif mode == "identifiers_only":
            first_key = identifiers[0][0][row]
            candidates = list(by_identifier[0].get(first_key, ())) if first_key is not None else []
            rows = [
                other for other in candidates if len(agreement(row, other)[0]) == len(identifiers)
            ]
            if first_key is None:
                missing = f"the {labels[0]} is blank"
            elif not candidates:
                missing = f"no row has the same {labels[0]}"
            elif not rows:
                missing = short_of(row, candidates[0])
        else:
            scored = [(other, *agreement(row, other)) for other in named_rows]
            kept = [(other, len(agree)) for other, agree, disagree in scored if not disagree]
            most = max((agree for _, agree in kept), default=0)
            rows = [other for other, agree in kept if agree == most]
            if named_rows and not rows:
                missing = short_of(row, named_rows[0])
        source = NONE
        refused = apart.get(reviewed_name, set()) if reviewed_name is not None else set()
        if rows and refused:
            rows = [other for other in rows if far_names[other] not in refused]
            if not rows:
                source = REVIEWED
                missing = "a reviewed pair says these are different"
        if not rows:
            decisions.append(
                Decision(
                    nearRow=row,
                    decision="no_match",
                    source=source,
                    partners=0,
                    firstPartnerRow=None,
                    partnerRows=(),
                    nearValue=near_raw[row],
                    nearKey=identifiers[0][0][row] if not by_names else name,
                    partnerValue=None,
                    partnerKey=None,
                    reason=missing,
                )
            )
            continue
        first = rows[0]
        agree, _ = agreement(row, first)
        if by_names and first in named_rows:
            same = exact or trimmed(near_raw[row]) == trimmed(far_raw[first])
            source = EXACT if same else CLEANED
            reason = (
                "the names are equal"
                if same
                else f"equal after {_listed(cleanings)}"
                if cleanings
                else "equal after cleaning"
            )
            if agree:
                reason = f"{reason}, and {agreeing(agree)}"
            near_key, partner_key = name, far_names[first]
        else:
            source = IDENTIFIER
            if by_names:
                reason = f"paired by the {_listed([labels[at] for at in agree])} alone"
            else:
                reason = agreeing(agree)
            at = agree[0]
            near_key, partner_key = identifiers[at][0][row], identifiers[at][1][first]
        decisions.append(
            Decision(
                nearRow=row,
                decision="match",
                source=source,
                partners=len(rows),
                firstPartnerRow=first,
                partnerRows=tuple(rows),
                nearValue=near_raw[row],
                nearKey=near_key,
                partnerValue=far_raw[first],
                partnerKey=partner_key,
                reason=reason,
            )
        )
    fuzzy = fuzzy_of(settings)
    if fuzzy is None or not by_names:
        return decisions

    def allowed(row: int, rows: Sequence[int]) -> list[int]:
        """The far rows of a close name that the identifiers let pair, as the rules would."""
        if mode == "any_agrees":
            return list(rows)
        if mode == "all_agree":
            return [other for other in rows if len(agreement(row, other)[0]) == len(identifiers)]
        scored = [(other, *agreement(row, other)) for other in rows]
        kept = [(other, len(agree)) for other, agree, disagree in scored if not disagree]
        most = max((agree for _, agree in kept), default=0)
        return [other for other, agree in kept if agree == most]

    decided, offered = _fuzzy_step(
        decisions,
        fuzzy,
        near_raw,
        far_raw,
        near_names,
        far_names,
        [trimmed(cell) for cell in near_raw],
        [trimmed(cell) for cell in far_raw],
        apart,
        allowed,
    )
    if ai_of(settings) is None or ask is None:
        return decided
    return _ai_step(decided, offered, ask, far_raw)


def ai_of(settings: Raw) -> Raw | None:
    """A name match's AI step, or None for one without."""
    depth = settings.get("depth")
    return None if depth is None else depth.get("ai")


def fuzzy_of(settings: Raw) -> Raw | None:
    """A name match's fuzzy step, or None for one by its rules only, as a plan saved before it."""
    depth = settings.get("depth")
    return None if depth is None else depth.get("fuzzy")


def lexical_of(fuzzy: Raw) -> Raw | None:
    """A close-name step's lexical stage, or None for today's one score, as older plans say."""
    return fuzzy.get("lexical")


# A close name the step offers: its key as compared, every far row of it that
# may pair, and its score.
type Offered = tuple[str, list[int], float]


def _fuzzy_step(
    decisions: list[Decision],
    fuzzy: Raw,
    near_raw: Cells,
    far_raw: Cells,
    near_names: Sequence[str | None],
    far_names: Sequence[str | None],
    near_trimmed: Sequence[str | None],
    far_trimmed: Sequence[str | None],
    apart: Mapping[str, set[str]],
    allowed: Callable[[int, Sequence[int]], list[int]],
) -> tuple[list[Decision], dict[int, list[Offered]]]:
    """The rows the rules left with no match, given the closest far names.

    Names are compared as written and trimmed (`raw`) or cleaned as the
    match cleans them (`cleaned`). A far name a reviewed "never" pair rules
    out, or whose rows the identifiers do not let pair, is no candidate. With
    `matchAt`, the closest name at or above it is a match, unless another
    name is just as close; without it, the row keeps its candidates for an AI
    step and stays no match. A row no name is close to keeps its decision.
    Also gives, for each row left with candidates and no match, each
    candidate's name as compared, every far row of it that may pair, and its
    score, for an AI step.

    With `lexical`, the lexical stage scores the names and finds more of
    them (`Stage.look` in lexical.py), and a match must also be clearly ahead of the
    next name, and one resting on an acronym, or in part on an initial, is only
    offered.
    """
    cleaned = fuzzy["on"] == "cleaned"
    near_keys = near_names if cleaned else near_trimmed
    far_keys = far_names if cleaned else far_trimmed
    match_at = fuzzy["matchAt"]
    most = int(fuzzy["candidates"])
    open_rows = [
        decided.nearRow
        for decided in decisions
        if decided.decision == "no_match" and near_keys[decided.nearRow] is not None
    ]
    offered: dict[int, list[Offered]] = {}
    if not open_rows:
        return decisions, offered
    far_rows = _index(far_keys)
    floor = FLOOR if match_at is None else min(FLOOR, float(match_at))
    closest = close_names((str(near_keys[row]) for row in open_rows), far_rows.keys(), floor)
    lexical = lexical_of(fuzzy)
    stage = (
        None
        if lexical is None
        else Stage(
            lexical,
            {key: [far_trimmed[row] or key for row in rows] for key, rows in far_rows.items()},
        )
    )
    decided = list(decisions)
    for row in open_rows:
        earlier = decided[row]
        near_key = str(near_keys[row])
        near_name = near_names[row]
        refused = apart.get(near_name, set()) if near_name is not None else set()

        def pairable(far_key: str, row: int = row, refused: set[str] = refused) -> list[int]:
            return allowed(
                row, [other for other in far_rows[far_key] if far_names[other] not in refused]
            )

        found: list[Offered] = []
        signals: list[frozenset[str]] = []
        spelled: list[float] = []
        ruled_out: str | None = None
        if stage is None:
            for far_key, score in closest[near_key]:
                rows = pairable(far_key)
                if rows:
                    found.append((far_key, rows, score))
        else:
            for looked in stage.look(
                near_trimmed[row] or near_key, near_key, dict(closest[near_key]), floor
            ):
                rows = pairable(looked.farKey)
                if not rows:
                    continue
                if looked.veto is not None:
                    if ruled_out is None and looked.spelled >= floor:
                        ruled_out = looked.veto
                    continue
                found.append((looked.farKey, rows, looked.score))
                signals.append(looked.signals)
                spelled.append(looked.spelled)
        if not found:
            reason = (
                f"{earlier.reason}, and no name is close"
                if ruled_out is None
                else f"{earlier.reason}, and the close names were ruled out: {ruled_out}"
            )
            decided[row] = replace(earlier, reason=reason)
            continue
        candidates = tuple((rows[0], far_raw[rows[0]], score) for _, rows, score in found[:most])
        offered[row] = found[:most]
        best_key, best_rows, best = found[0]
        held: str | None = None
        if match_at is None:
            held = candidates_found(len(candidates))
        elif best < float(match_at):
            held = f"the closest name is {shown(best)} similar, under the {match_at:g} asked for"
        elif len(found) > 1 and found[1][2] == best:
            held = "two names are equally close"
        elif stage is not None:
            if (
                len(found) > 1
                and best - found[1][2] < MARGIN
                and spelled[0] - spelled[1] < SPELLING_MARGIN
            ):
                held = "the closest name is not clearly ahead of the next"
            elif "acronym" in signals[0]:
                held = "the closest name only shares an acronym"
            elif "initial" in signals[0]:
                held = "the closest name agrees in part by an initial"
        if held is not None:
            decided[row] = replace(earlier, source=NONE, reason=held, candidates=candidates)
            continue
        del offered[row]
        first = best_rows[0]
        reason = f"closest name, {shown(best)} similar"
        words = signal_words(signals[0]) if stage is not None else []
        if words:
            reason = f"{reason}, by {_listed(words)}"
        decided[row] = Decision(
            nearRow=row,
            decision="match",
            source=FUZZY,
            partners=len(best_rows),
            firstPartnerRow=first,
            partnerRows=tuple(best_rows),
            nearValue=near_raw[row],
            nearKey=near_key,
            partnerValue=far_raw[first],
            partnerKey=best_key,
            reason=reason,
            score=best,
            candidates=candidates,
        )
    return decided, offered


def _ai_step(
    decisions: list[Decision],
    offered: Mapping[int, Sequence[Offered]],
    ask: Ask,
    far_raw: Cells,
) -> list[Decision]:
    """Every row still with no match and with candidates, decided by the AI among them.

    The AI picks a candidate by its number, or none; anything else it
    answers is no candidate, and the row is no match. It never pairs a row
    with a far row that is not one of its candidates, so a reviewed "never"
    pair and the identifiers hold as they do for the fuzzy step, which left
    such rows out of the candidates.
    """
    rows = sorted(row for row in offered if decisions[row].decision == "no_match")
    if not rows:
        return decisions
    questions = [AiQuestion(row, tuple(found[0] for _, found, _ in offered[row])) for row in rows]
    picks = ask(questions)
    if picks is None:
        return decisions
    if len(picks) != len(questions):
        raise ValueError("The AI step gave a different number of answers than it was asked.")
    decided = list(decisions)
    for row, pick in zip(rows, picks, strict=True):
        earlier = decided[row]
        found = offered[row]
        choice = pick.choice.strip().lower()
        number = int(choice) if choice.isdigit() else 0
        if choice == NO_CANDIDATE:
            decided[row] = replace(
                earlier,
                source=AI,
                reason=pick.reason or f"{pick.by} chose none of the candidates",
                confidence=pick.confidence,
                model=pick.model,
                aiAnswer=NO_CANDIDATE,
            )
        elif 1 <= number <= len(found):
            far_key, partner_rows, score = found[number - 1]
            first = partner_rows[0]
            decided[row] = replace(
                earlier,
                decision="match",
                source=AI,
                partners=len(partner_rows),
                firstPartnerRow=first,
                partnerRows=tuple(partner_rows),
                partnerValue=far_raw[first],
                partnerKey=far_key,
                reason=pick.reason or f"{pick.by} chose candidate {number}",
                confidence=pick.confidence,
                model=pick.model,
                score=score,
                aiAnswer=str(number),
            )
        else:
            decided[row] = replace(
                earlier,
                source=AI,
                reason=NOT_A_CANDIDATE,
                model=pick.model,
                aiAnswer=pick.choice[:40] or None,
            )
    return decided
