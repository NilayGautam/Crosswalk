"""The functions a formula may call, with how many arguments each takes.

Every function receives values that are already worked out, and gives a
value. None of them can fail: an argument that does not fit gives blank.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Context, Decimal

from crosswalk_runtime.values import (
    Value,
    finite,
    read_date,
    read_number,
    to_date,
    to_text,
)

# Enough digits to round any float to any number of places it can hold.
_ROUNDING = Context(prec=1000)
_MOST_PLACES = 400
# The widest padleft pads to, as PLAN.md sets it. A wider width gives blank.
MOST_PADDED = 1000


@dataclass(frozen=True)
class Function:
    least: int
    most: int | None
    apply: Callable[..., Value]


def _whole(value: Value) -> int | None:
    """A count or position: the number cut to a whole number."""
    number = read_number(value)
    return None if number is None else math.trunc(number)


def _count(value: Value) -> int | None:
    count = _whole(value)
    return None if count is None or count < 0 else count


def _texts(*values: Value) -> list[str] | None:
    texts: list[str] = []
    for value in values:
        text = to_text(value)
        if text is None:
            return None
        texts.append(text)
    return texts


def _if(test: Value, then: Value, otherwise: Value) -> Value:
    return then if test is True else otherwise


def _coalesce(*values: Value) -> Value:
    return next((value for value in values if value is not None), None)


def _text_function(change: Callable[[str], Value]) -> Callable[[Value], Value]:
    def apply(value: Value) -> Value:
        text = to_text(value)
        return None if text is None else change(text)

    return apply


def _left(value: Value, n: Value) -> Value:
    text, count = to_text(value), _count(n)
    return None if text is None or count is None else text[:count]


def _right(value: Value, n: Value) -> Value:
    text, count = to_text(value), _count(n)
    if text is None or count is None:
        return None
    return text[max(len(text) - count, 0) :]


def _mid(value: Value, start: Value, n: Value) -> Value:
    text, first, count = to_text(value), _whole(start), _count(n)
    if text is None or first is None or count is None or first < 1:
        return None
    return text[first - 1 : first - 1 + count]


def _text_test(test: Callable[[str, str], bool]) -> Callable[[Value, Value], Value]:
    def apply(value: Value, part: Value) -> Value:
        texts = _texts(value, part)
        return None if texts is None else test(texts[0], texts[1])

    return apply


def _replace(value: Value, find: Value, replacement: Value) -> Value:
    texts = _texts(value, find, replacement)
    if texts is None:
        return None
    text, old, new = texts
    return text.replace(old, new) if old else text


def _padleft(value: Value, n: Value, fill: Value) -> Value:
    texts, width = _texts(value, fill), _count(n)
    if texts is None or width is None or width > MOST_PADDED:
        return None
    text, padding = texts
    missing = width - len(text)
    if missing <= 0 or not padding:
        return text
    return (padding * (missing // len(padding) + 1))[:missing] + text


def _round(value: Value, places: Value) -> Value:
    number, digits = read_number(value), _whole(places)
    if number is None or digits is None:
        return None
    digits = max(-_MOST_PLACES, min(_MOST_PLACES, digits))
    step = Decimal(1).scaleb(-digits)
    rounded = Decimal(repr(number)).quantize(step, rounding=ROUND_HALF_UP, context=_ROUNDING)
    return finite(float(rounded))


def _abs(value: Value) -> Value:
    number = read_number(value)
    return None if number is None else abs(number)


def _extreme(pick: Callable[..., float]) -> Callable[..., Value]:
    def apply(*values: Value) -> Value:
        numbers = [number for number in map(read_number, values) if number is not None]
        return pick(numbers) if numbers else None

    return apply


def _date(value: Value, pattern: Value) -> Value:
    texts = _texts(value, pattern)
    return None if texts is None else read_date(texts[0], texts[1])


def _date_part(part: str) -> Callable[[Value], Value]:
    def apply(value: Value) -> Value:
        date = to_date(value)
        return None if date is None else float(getattr(date, part))

    return apply


FUNCTIONS: dict[str, Function] = {
    "if": Function(3, 3, _if),
    "isblank": Function(1, 1, lambda value: value is None),
    "coalesce": Function(2, None, _coalesce),
    "upper": Function(1, 1, _text_function(str.upper)),
    "lower": Function(1, 1, _text_function(str.lower)),
    "trim": Function(1, 1, _text_function(str.strip)),
    "len": Function(1, 1, _text_function(lambda text: float(len(text)))),
    "left": Function(2, 2, _left),
    "right": Function(2, 2, _right),
    "mid": Function(3, 3, _mid),
    "contains": Function(2, 2, _text_test(lambda text, part: part in text)),
    "startswith": Function(2, 2, _text_test(str.startswith)),
    "endswith": Function(2, 2, _text_test(str.endswith)),
    "replace": Function(3, 3, _replace),
    "padleft": Function(3, 3, _padleft),
    "number": Function(1, 1, read_number),
    "text": Function(1, 1, to_text),
    "round": Function(2, 2, _round),
    "abs": Function(1, 1, _abs),
    "min": Function(2, None, _extreme(min)),
    "max": Function(2, None, _extreme(max)),
    "date": Function(2, 2, _date),
    "year": Function(1, 1, _date_part("year")),
    "month": Function(1, 1, _date_part("month")),
    "day": Function(1, 1, _date_part("day")),
}
