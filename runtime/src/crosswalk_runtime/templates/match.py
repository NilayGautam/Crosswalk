"""Which far rows agree with each near row, by a link's or a Bring over's rule.

The four kinds of PLAN.md: exact, normalized ID with its confirming
columns, the name match by rules only, and time-aware. A near row's
partners are the far rows that agree with it, in the far card's order.
A name match also says, for each near row, whether it is a match or no
match, where that came from, and why: its decisions.
"""

from __future__ import annotations

import datetime as dt
from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

import polars as pl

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
    if kind == "normalized_id" and confirm is not None:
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


# Where a name match decision came from. Later steps add their own, such as
# "fuzzy" and "ai", so a source is any text, not one of these only.
EXACT = "exact"
CLEANED = "cleaned"
IDENTIFIER = "identifier"
REVIEWED = "reviewed"
NONE = "none"
SOURCES = (EXACT, CLEANED, IDENTIFIER, REVIEWED, NONE)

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
    null for a rule's.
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
}


def decisions_frame(decisions: Sequence[Decision]) -> pl.DataFrame:
    """The decisions as a table, one row each, in near order."""
    columns: dict[str, list[Any]] = {name: [] for name in DECISION_SCHEMA}
    for decided in decisions:
        for name in DECISION_SCHEMA:
            value = getattr(decided, name)
            columns[name].append(list(value) if name == "partnerRows" else value)
    return pl.DataFrame(columns, schema=DECISION_SCHEMA)


def decisions_from_frame(frame: pl.DataFrame) -> list[Decision]:
    """The decisions a table holds, as `decisions_frame` wrote them."""
    return [
        Decision(**{**row, "partnerRows": tuple(row["partnerRows"] or ())})
        for row in frame.select(list(DECISION_SCHEMA)).iter_rows(named=True)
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
) -> list[Decision]:
    """Every near row of a name match as a match or no match, with its source and reason.

    Reviewed pairs come first, their names cleaned as the data's are: a
    "same" pair pairs the row with every far row of that name, and no rule
    is asked. Otherwise names are cleaned as the settings say and compared,
    identifiers confirm or replace them by the identifier mode, and a
    "never" pair takes its far name out of what they found. `named` gives a
    near column's name for the reasons, which never quote a cell.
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
    return decisions
