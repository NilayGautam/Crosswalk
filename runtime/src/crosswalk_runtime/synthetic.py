"""Small made-up tables shaped like a dataset's card, to try a plan before touching real data.

A card says what each column looks like: its type, its shape (such as
"6 digits, some with leading zeros" or "dates like MM/DD/YYYY"), and how
often it is empty. Row n of a column depends only on that description, so
two columns described the same way hold the same values and a match between
them finds partners.
"""

from __future__ import annotations

import datetime as dt
import re
import string
from collections.abc import Mapping
from typing import Any

import polars as pl

ROWS = 24
_SPAN = re.compile(r"(\d+)(?: to (\d+))? (?:digit|character)")
_PATTERN = re.compile(r"pattern (\S+)")
_DATE = re.compile(r"dates like ((?:YYYY|MM|DD|[-/.])+)")
_FIRST_DAY = dt.date(2000, 1, 1)


def _span(shape: str, fallback: tuple[int, int]) -> tuple[int, int]:
    found = _SPAN.search(shape)
    if found is None:
        return fallback
    low = int(found[1])
    return low, int(found[2] or low)


def _digits(row: int, low: int, high: int) -> str:
    number = str(10 ** (low - 1) + row if low > 1 else row + 1)
    return number if len(number) <= high else number[-high:]


def _letters(row: int, count: int) -> str:
    letters = []
    for _ in range(count):
        row, index = divmod(row, 26)
        letters.append(string.ascii_uppercase[index])
    return "".join(reversed(letters))


def _from_mask(row: int, mask: str) -> str:
    """A value following a mask where 9 is a digit and A a letter."""
    digits = str(row).zfill(mask.count("9"))[-mask.count("9") :] if "9" in mask else ""
    letters = _letters(row, mask.count("A"))
    out = []
    for character in mask:
        if character == "9":
            out.append(digits[0])
            digits = digits[1:]
        elif character == "A":
            out.append(letters[0])
            letters = letters[1:]
        else:
            out.append(character)
    return "".join(out)


def _text(row: int, shape: str) -> str:
    if "digit" in shape and "character" not in shape:
        low, high = _span(shape, (6, 6))
        if "leading zeros" in shape:
            return str(row + 1).zfill(high)
        return _digits(row, low, high)
    pattern = _PATTERN.search(shape)
    if pattern is not None:
        return _from_mask(row, pattern[1])
    low, high = _span(shape, (1, 20))
    value = f"{_letters(row, 2)} value"
    value = (value + "x" * low)[: max(low, min(high, len(value)))]
    if "several lines" in shape:
        value = f"{value}\n{value}"
    return value.upper() if "uppercase" in shape else value


def _date(row: int, shape: str) -> str:
    day = _FIRST_DAY + dt.timedelta(days=37 * row)
    found = _DATE.search(shape)
    pattern = found[1] if found is not None else "YYYY-MM-DD"
    return (
        pattern.replace("YYYY", f"{day.year:04d}")
        .replace("MM", f"{day.month:02d}")
        .replace("DD", f"{day.day:02d}")
    )


def _value(row: int, kind: str, shape: str) -> str | None:
    if kind == "integer":
        low, high = _span(shape, (1, 6))
        value = _digits(row, low, high)
        return f"-{value}" if "negative" in shape and row % 5 == 4 else value
    if kind == "number":
        return f"{row + 1}.5"
    if kind == "boolean":
        return "true" if row % 2 == 0 else "false"
    if kind == "date":
        return _date(row, shape)
    if kind == "datetime":
        return f"{_date(row, '')} 12:30:00"
    if kind == "empty":
        return None
    return _text(row, shape)


def synthetic_frame(card: Mapping[str, Any]) -> pl.DataFrame:
    """A table of text cells with the card's columns, in its column order."""
    columns = {}
    for column in card["columns"]:
        null_rate = float(column.get("nullRate", 0.0))
        blanks = ROWS if null_rate >= 1 else min(round(null_rate * ROWS), ROWS - 1)
        values = [
            None if row >= ROWS - blanks else _value(row, column["type"], column["shape"])
            for row in range(ROWS)
        ]
        columns[str(column["name"])] = pl.Series(values, dtype=pl.String)
    return pl.DataFrame(columns, height=ROWS)
