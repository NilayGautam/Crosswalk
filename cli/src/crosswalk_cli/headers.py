"""Tell a header row from a first row of data.

Every reader takes the first row of a file as its column names, and column
names are sent. A file with no header row would send its first row of cell
values that way, so such a file is held back instead.

A name is taken for a value when:
- it is a decimal number, which nobody names a column;
- it is a whole number or a date, and the values beneath it have its very
  shape, while a year over counts, as in a wide panel, is a name;
- it is an email address over email addresses;
- it holds a digit, and the values beneath it have its shape once each run
  of letters, digits, or one sign is counted as one, as codes such as A-001
  do, while names made only of words, such as "first name", are never
  compared by shape; or
- it appears again, exactly, among the values beneath it.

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
            or "Its first row looks like data rather than column names. "
            "Column names are sent, so add a header row and run crosswalk again."
        )
        self.suspects = suspects


# A table with nothing beneath its first row gives no values to tell names by.
NO_ROWS = (
    "It has no rows beneath its first row, so Crosswalk cannot tell whether that row is "
    "column names or data. Column names are sent, so add a header row over the data and "
    "run crosswalk again."
)


def check_header(frame: pl.DataFrame) -> None:
    """Raise HeaderLooksLikeData when the column names look like cell values."""
    if frame.height == 0:
        raise HeaderLooksLikeData([], NO_ROWS)
    suspects = [name for name in frame.columns if _looks_like_value(name, frame.get_column(name))]
    if suspects:
        raise HeaderLooksLikeData(suspects)


def _looks_like_value(name: str, values: pl.Series) -> bool:
    name = name.strip()
    if _DECIMAL.match(name):
        return True
    texts = _texts(values)
    if not texts:
        # With no values to compare it with, a name with the shape of a value is taken for one.
        return bool(_EMAIL.match(name) or _DIGITS.match(name) or _DATE.match(name))
    if _DIGITS.match(name) or _DATE.match(name):
        # A number or a date can be a real name, such as a year in a wide panel.
        return _share_shaped(name, texts, mask)
    if name in texts:
        return True
    if _EMAIL.match(name):
        return _share_shaped(name, texts, _email_or_not)
    if any(character.isdigit() for character in name):
        return _share_shaped(name, texts, _outline)
    return False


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
        if finite.len() > 0 and bool((finite == finite.round(0)).all()):
            present = finite.cast(pl.Int64)
    if present.dtype in (pl.Date, pl.Datetime):
        present = present.dt.strftime("%Y-%m-%d")
    texts = present.cast(pl.String).str.strip_chars().to_list()
    return [text for text in texts if text]
