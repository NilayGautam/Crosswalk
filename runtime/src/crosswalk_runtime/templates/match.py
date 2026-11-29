"""Which far rows agree with each near row, by a link's or a Bring over's rule.

The four kinds of PLAN.md: exact, normalized ID with its confirming
columns, the name match by rules only, and time-aware. A near row's
partners are the far rows that agree with it, in the far card's order.
"""

from __future__ import annotations

import datetime as dt
from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from typing import Any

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
) -> list[list[int]]:
    """Each near row's partners among the far rows, in far order.

    `near` and `far` give a column's cells by its id on each card; `left` is
    the near key and `right` the far key, and the rule's other columns are
    named the same way, left on the near card and right on the far.
    """
    kind = rule["kind"]
    if kind == "name_match":
        return _name_match(rule["nameMatch"], near, far, left, right, near_rows)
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


def _name_match(
    settings: Raw,
    near: Callable[[str], Cells],
    far: Callable[[str], Cells],
    left: str,
    right: str,
    near_rows: int,
) -> list[list[int]]:
    clean = settings["clean"]

    def names(cells: Cells) -> list[str | None]:
        if settings["expectExact"]:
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

    identifiers = [
        (
            [normalize_cell(cell, IDENTIFIER_CLEANING) for cell in near(str(pair["left"]))],
            [normalize_cell(cell, IDENTIFIER_CLEANING) for cell in far(str(pair["right"]))],
        )
        for pair in settings["identifiers"]
    ]
    mode = settings["identifierMode"] if identifiers else "name_no_conflict"
    near_names = names(near(left)) if mode != "identifiers_only" else []
    far_names = names(far(right)) if mode != "identifiers_only" else []
    by_name = _index(far_names)
    by_identifier = [_index(far_cells) for _, far_cells in identifiers]

    def agreement(row: int, other: int) -> tuple[int, int]:
        """How many identifier pairs agree and how many disagree for two rows."""
        agree = disagree = 0
        for near_cells, far_cells in identifiers:
            a, b = near_cells[row], far_cells[other]
            if a is None or b is None:
                continue
            if a == b:
                agree += 1
            else:
                disagree += 1
        return agree, disagree

    found: list[list[int]] = []
    for row in range(near_rows):
        name = near_names[row] if near_names else None
        named = list(by_name.get(name, ())) if name is not None else []
        if mode == "all_agree":
            rows = [other for other in named if agreement(row, other)[0] == len(identifiers)]
        elif mode == "any_agrees":
            candidates = set(named)
            for (near_cells, _), index in zip(identifiers, by_identifier, strict=True):
                key = near_cells[row]
                if key is not None:
                    candidates.update(index.get(key, ()))
            rows = sorted(candidates)
        elif mode == "identifiers_only":
            first_key = identifiers[0][0][row]
            candidates = list(by_identifier[0].get(first_key, ())) if first_key is not None else []
            rows = [other for other in candidates if agreement(row, other)[0] == len(identifiers)]
        else:
            scored = [(other, *agreement(row, other)) for other in named]
            kept = [(other, agree) for other, agree, disagree in scored if disagree == 0]
            most = max((agree for _, agree in kept), default=0)
            rows = [other for other, agree in kept if agree == most]
        found.append(rows)
    return found
