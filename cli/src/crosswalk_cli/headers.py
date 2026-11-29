"""Tell a header row from a first row of data.

Every reader takes the first row of a file as its column names, and column
names are sent. A file with no header row would send its first row of cell
values that way, so such a file is held back instead.

A name is taken for a value when:
- it is a decimal number, which nobody names a column;
- it is a whole number or a date, and the values beneath it have its very
  shape, while a year over counts, as in a wide panel, is a name;
- it is an email address over email addresses;
- it holds a digit, and the values beneath it have its very shape, as codes
  such as A-001 over A-002 do, while names made only of words, such as
  "first name", are never compared by shape; or
- it appears again, exactly, among the values beneath it.

A name that holds a digit and has only the outline of the values beneath it,
the same runs of letters, digits, or one sign each counted once, may be a
name or a value: icd10 over E11 and J45 is a name, and A-1 over B-22 may be
a code. When every other name of the table looks like a name, the row is
taken for a header. Otherwise only the person can tell, so the table is
asked about rather than read or held back here.

A table whose first row looks like data, or may be data, is not read as it
is: in a terminal the person says which row holds its column names, or that
it has none, and the names of a row they choose are checked again here.

A name over a column with no values is taken for a value when it is an email
address, a whole number, or a date. A table with no rows beneath its first row
is held back whatever its names are, since nothing tells that row apart from
data.

Parquet and Stata files carry their column names in the file's schema, so only
CSV, TSV, and Excel files are checked.
"""

from __future__ import annotations

import re
from collections.abc import Callable

import polars as pl

from crosswalk_cli.profile import mask

# How many values under each column are compared with its name.
SAMPLE_SIZE = 200
# A name is taken for a value when at least this share of the values beneath
# it have exactly its shape.
SAME_SHAPE_SHARE = 0.5

_DECIMAL = re.compile(r"^[+-]?\d*\.\d+$")
_DIGITS = re.compile(r"^[+-]?\d+$")
_RUNS = re.compile(r"(.)\1+")
_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_DATE = re.compile(r"^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})$")


class HeaderLooksLikeData(Exception):
    """The first row of a table looks like a row of data, not column names.

    The message is sent to the server, so it never quotes the row. The names
    that gave it away are kept in `suspects`, to be shown on this machine only.
    """

    def __init__(self, suspects: list[str], message: str | None = None) -> None:
        super().__init__(
            message
            or "Its first row looks like data rather than column names, and column names are "
            "sent. Run crosswalk in a terminal to say which row holds them, or that the file "
            "has none."
        )
        self.suspects = suspects


class HeaderMayBeData(Exception):
    """The first row of a table may be data: only the person can say whether it is names.

    Some names have the outline of the values beneath them, though not their
    exact shape, and no other name shows the row is a header. The names are
    kept in `suspects`, to be shown on this machine only.
    """

    def __init__(self, suspects: list[str]) -> None:
        super().__init__("Its first row may be data rather than column names.")
        self.suspects = suspects


# How a name compares with the values beneath it.
_VALUE = "value"
_OUTLINE = "outline"

# A table with nothing beneath its first row gives no values to tell names by.
NO_ROWS = (
    "It has no rows beneath its first row, so Crosswalk cannot tell whether that row is "
    "column names or data. Column names are sent, so run crosswalk in a terminal to say "
    "which row holds them, or that the file has none."
)


def check_header(frame: pl.DataFrame) -> None:
    """Raise HeaderLooksLikeData when the column names look like cell values.

    Raise HeaderMayBeData when some names only have the outline of their
    values and no other name shows the first row is a header.
    """
    if frame.height == 0:
        raise HeaderLooksLikeData([], NO_ROWS)
    kinds = {name: _compare(name, frame.get_column(name)) for name in frame.columns}
    values = [name for name, kind in kinds.items() if kind == _VALUE]
    if values:
        raise HeaderLooksLikeData(values)
    outlines = [name for name, kind in kinds.items() if kind == _OUTLINE]
    # One such name among names that all look like names is a name, as icd10 is.
    if outlines and (len(outlines) > 1 or len(kinds) == 1):
        raise HeaderMayBeData(outlines)


def _compare(name: str, values: pl.Series) -> str | None:
    """Whether the name looks like a value, may be one by its outline, or is a name (None)."""
    name = name.strip()
    if _DECIMAL.match(name):
        return _VALUE
    texts = _texts(values)
    if not texts:
        # With no values to compare it with, a name with the shape of a value is taken for one.
        shaped = _EMAIL.match(name) or _DIGITS.match(name) or _DATE.match(name)
        return _VALUE if shaped else None
    if _DIGITS.match(name) or _DATE.match(name):
        # A number or a date can be a real name, such as a year in a wide panel.
        return _VALUE if _share_shaped(name, texts, mask) else None
    if name in texts:
        return _VALUE
    if _EMAIL.match(name):
        return _VALUE if _share_shaped(name, texts, _email_or_not) else None
    if any(character.isdigit() for character in name):
        if _share_shaped(name, texts, mask):
            return _VALUE
        if _share_shaped(name, texts, _outline):
            return _OUTLINE
    return None


def _share_shaped(name: str, texts: list[str], shape: Callable[[str], str]) -> bool:
    """Whether enough of the values have the name's shape."""
    wanted = shape(name)
    same = sum(1 for text in texts if shape(text) == wanted)
    return same / len(texts) >= SAME_SHAPE_SHARE


def _outline(text: str) -> str:
    """The mask with each run of one kind written once: A-001 is A-9."""
    return _RUNS.sub(r"\1", mask(text))


def _email_or_not(text: str) -> str:
    return "email" if _EMAIL.match(text) else ""


def _texts(values: pl.Series) -> list[str]:
    present = values.drop_nulls().head(SAMPLE_SIZE)
    if present.dtype.is_float():
        finite = present.filter(present.is_finite())
        # Whole numbers are compared as integers, which only those that fit 64 bits can be.
        fits = finite.filter(finite.abs() < 2.0**63)
        whole = finite.len() > 0 and fits.len() == finite.len()
        if whole and bool((finite == finite.round(0)).all()):
            present = finite.cast(pl.Int64)
    if present.dtype in (pl.Date, pl.Datetime):
        present = present.dt.strftime("%Y-%m-%d")
    texts = present.cast(pl.String).str.strip_chars().to_list()
    return [text for text in texts if text]
