"""The five kinds of value a formula works with, and how they turn into each other.

A value is None (blank), a bool, a float (every number is a float), a str,
or a datetime.date. Source cells are always str or None.
"""

from __future__ import annotations

import datetime as dt
import math
import re
import struct
from decimal import Decimal
from functools import lru_cache

type Value = bool | float | str | dt.date | None

# Plain decimal form only: an optional sign, digits, and an optional point.
# No spaces, thousands separators, or exponent, so an identifier such as
# "12E4" is never read as a number.
_NUMBER = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)")

ISO_DATE = "YYYY-MM-DD"
_DATE_PARTS = {"YYYY": "(?P<y>[0-9]{4})", "MM": "(?P<m>[0-9]{1,2})", "DD": "(?P<d>[0-9]{1,2})"}


def read_number(value: Value) -> float | None:
    """The value as a number: a number itself, or text written as one."""
    if isinstance(value, bool):
        return None
    if isinstance(value, float):
        return value
    if isinstance(value, str) and _NUMBER.fullmatch(value):
        return finite(float(value))
    return None


def finite(number: float) -> float | None:
    """A number that is too large or not a number becomes blank."""
    return number if math.isfinite(number) else None


def is_number_text(text: str) -> bool:
    return _NUMBER.fullmatch(text) is not None and math.isfinite(float(text))


def number_text(number: float) -> str:
    """A number written the way a spreadsheet user expects.

    Whole numbers have no decimal point, and every number uses the fewest
    digits that read back as the same number. The rules for when to switch to
    an exponent are those of JavaScript, so the TypeScript side writes the
    same text.
    """
    return decimal_text(Decimal(repr(number)))


def _narrow_text(number: float, layout: str, most_digits: int) -> str:
    """The fewest digits that read back as the same number stored with `layout`."""
    stored = struct.pack(layout, number)
    for digits in range(1, most_digits + 1):
        text = f"{number:.{digits}g}"
        try:
            same = struct.pack(layout, float(text)) == stored
        except OverflowError:
            continue
        if same:
            return decimal_text(Decimal(text))
    return number_text(number)


def float32_text(number: float) -> str:
    """A number a file stores in 32 bits, written by the rules of number_text.

    It uses the fewest digits that read back as the same 32-bit number, so a
    stored 0.1 is 0.1 rather than the 0.10000000149011612 it widens to.
    """
    return _narrow_text(number, "<f", 9)


def float16_text(number: float) -> str:
    """A number a file stores in 16 bits, written as float32_text writes one in 32 bits."""
    return _narrow_text(number, "<e", 5)


def decimal_text(number: Decimal) -> str:
    """An exact decimal written by the rules of number_text, so 12.50 is 12.5 and 3.00 is 3.

    A file that stores a decimal stores it exactly, so its digits are kept as
    they are rather than rounded to the nearest float.
    """
    if number == 0:
        return "0"
    sign = "-" if number < 0 else ""
    parts = number.copy_abs().as_tuple()
    digits = "".join(str(digit) for digit in parts.digits).rstrip("0")
    exponent = int(parts.exponent) + len(parts.digits) - len(digits)
    count = len(digits)
    point = count + exponent
    if count <= point <= 21:
        body = digits + "0" * (point - count)
    elif 0 < point <= 21:
        body = f"{digits[:point]}.{digits[point:]}"
    elif -6 < point <= 0:
        body = "0." + "0" * -point + digits
    else:
        power = point - 1
        mantissa = digits if count == 1 else f"{digits[0]}.{digits[1:]}"
        body = f"{mantissa}e{'+' if power >= 0 else '-'}{abs(power)}"
    return sign + body


def to_text(value: Value) -> str | None:
    """The value as text, the way it is written to the output."""
    if value is None or isinstance(value, str):
        return value
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float):
        return number_text(value)
    return value.isoformat()


def to_bool(value: Value) -> bool | None:
    """True or false, or blank for every other value."""
    return value if isinstance(value, bool) else None


@lru_cache(maxsize=256)
def date_reader(pattern: str) -> re.Pattern[str] | None:
    """A pattern such as MM/DD/YYYY as a regular expression, or None when invalid.

    YYYY, MM, and DD must each appear once. Every other character must not be
    a letter, and is a separator that must appear as it is.
    """
    parts: list[str] = []
    seen: set[str] = set()
    at = 0
    while at < len(pattern):
        token = next((token for token in _DATE_PARTS if pattern.startswith(token, at)), None)
        if token is not None:
            if token in seen:
                return None
            seen.add(token)
            parts.append(_DATE_PARTS[token])
            at += len(token)
        elif pattern[at].isalpha():
            return None
        else:
            parts.append(re.escape(pattern[at]))
            at += 1
    if len(seen) != len(_DATE_PARTS):
        return None
    return re.compile("".join(parts))


def read_date(text: str, pattern: str) -> dt.date | None:
    """The text as a date read with the pattern, or None when it is not one."""
    reader = date_reader(pattern)
    found = None if reader is None else reader.fullmatch(text)
    if found is None:
        return None
    try:
        return dt.date(int(found["y"]), int(found["m"]), int(found["d"]))
    except ValueError:
        return None


def to_date(value: Value) -> dt.date | None:
    """A date, or text read as YYYY-MM-DD."""
    if isinstance(value, dt.date):
        return value
    if isinstance(value, str):
        return read_date(value, ISO_DATE)
    return None
