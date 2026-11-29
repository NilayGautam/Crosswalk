"""Clean: fix one column by a rule, as PLAN.md lists the operations and their order."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from crosswalk_runtime.templates.text import (
    blank,
    clean_name,
    strip_legal_suffixes,
    strip_punctuation,
)
from crosswalk_runtime.values import read_date, to_date


def only_renames(ops: Mapping[str, Any]) -> bool:
    """Whether renaming is a Clean's only operation, which renames the column in place."""
    return (
        ops["rename"] is not None
        and not ops["trim"]
        and ops["case"] is None
        and ops["padZerosTo"] is None
        and not ops["stripPunctuation"]
        and not ops["stripLegalSuffixes"]
        and not ops["standardizeNames"]
        and ops["parseDate"] is None
        and not ops["takeYear"]
    )


def clean_cell(text: str | None, ops: Mapping[str, Any]) -> str | None:
    """One cell cleaned: trim, case, pad, punctuation, legal suffixes, names, date, year.

    A blank cell stays blank, and a cell with nothing left is blank.
    """
    if text is None:
        return None
    if ops["trim"]:
        text = text.strip()
    if ops["case"] == "upper":
        text = text.upper()
    elif ops["case"] == "lower":
        text = text.lower()
    if ops["padZerosTo"] is not None and text != "":
        text = text.rjust(int(ops["padZerosTo"]), "0")
    if ops["stripPunctuation"]:
        text = strip_punctuation(text)
    if ops["stripLegalSuffixes"]:
        text = strip_legal_suffixes(text)
    if ops["standardizeNames"]:
        text = clean_name(text) or ""
    if ops["parseDate"] is not None:
        date = read_date(text, str(ops["parseDate"]))
        text = "" if date is None else date.isoformat()
    if ops["takeYear"]:
        date = to_date(text[:10] if len(text) > 10 and text[10] == " " else text)
        text = "" if date is None else f"{date.year:04d}"
    return blank(text)
