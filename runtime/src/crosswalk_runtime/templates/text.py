"""The cleanings a cell of text can go through, shared by Clean and the name match.

Each takes text and gives text, or blank when nothing is left.
"""

from __future__ import annotations

import re

_SUFFIXES = (
    "inc",
    "incorporated",
    "corp",
    "corporation",
    "co",
    "company",
    "ltd",
    "limited",
    "llc",
    "llp",
    "lp",
    "plc",
    "sa",
)
# One or more legal suffixes at the end, each after a space or a comma, with or without a full stop.
_LEGAL = re.compile(
    r"(?:[\s,]+(?:" + "|".join(_SUFFIXES) + r")\.?)+[\s,]*$",
    re.IGNORECASE,
)
_SPACES = re.compile(r"\s+")


def blank(text: str | None) -> str | None:
    """Text with nothing left is blank."""
    return None if text is None or text == "" else text


def strip_punctuation(text: str) -> str:
    """Only the letters, digits, and spaces of the text."""
    return "".join(char for char in text if char.isalnum() or char.isspace())


def strip_legal_suffixes(text: str) -> str:
    """The text without the legal suffixes at its end, such as Inc, Corp, and LLC."""
    return _LEGAL.sub("", text).rstrip(" ,")


def collapse_spaces(text: str) -> str:
    """Runs of spaces made one, and none at either end."""
    return _SPACES.sub(" ", text).strip()


def clean_name(
    text: str | None,
    *,
    case: bool = True,
    punctuation: bool = True,
    legal_suffixes: bool = True,
    spaces: bool = True,
) -> str | None:
    """A name cleaned as the name match settings say, in their order."""
    if text is None:
        return None
    if case:
        text = text.upper()
    if punctuation:
        text = strip_punctuation(text)
    if legal_suffixes:
        text = strip_legal_suffixes(text)
    if spaces:
        text = collapse_spaces(text)
    return blank(text.strip())
