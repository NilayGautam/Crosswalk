"""Write the output file as csv, xlsx, or dta, with the output column names as its header.

Every cell is written as text, so an identifier keeps its leading zeros in
every format.
"""

from __future__ import annotations

import datetime as dt
import re
from pathlib import Path

import polars as pl

from crosswalk_runtime.errors import PlanError

EXCEL_ROWS = 1_048_576
EXCEL_COLUMNS = 16_384
EXCEL_CELL = 32_767
# The time every file records where its format keeps one, so the same Plan gives the same bytes.
FILE_STAMP = dt.datetime(2000, 1, 1)
STATA_NAME = 32
# Longer text needs Stata's strL type.
STATA_STR = 2045
# Stata's reserved words, as pandas checks them when it writes a dta file.
STATA_RESERVED = {
    "aggregate",
    "_all",
    "array",
    "_b",
    "boolean",
    "break",
    "byte",
    "case",
    "catch",
    "class",
    "_coef",
    "colvector",
    "complex",
    "_cons",
    "const",
    "continue",
    "default",
    "delegate",
    "delete",
    "do",
    "double",
    "else",
    "eltypedef",
    "end",
    "enum",
    "explicit",
    "export",
    "external",
    "float",
    "for",
    "friend",
    "function",
    "global",
    "goto",
    "if",
    "in",
    "inline",
    "int",
    "local",
    "long",
    "_N",
    "_n",
    "NULL",
    "_pi",
    "pragma",
    "_pred",
    "protected",
    "quad",
    "_rc",
    "rowvector",
    "_se",
    "short",
    "_skip",
    "strL",
    "typedef",
    "typename",
    "using",
    "virtual",
    "with",
}
_STR_TYPE = re.compile(r"str[0-9]+")


def write_output(frame: pl.DataFrame, file: Path, format: str) -> dict[str, str]:
    """Write the file, which must not exist yet.

    Gives the Stata name of every column whose name had to change, which is
    only ever the case for dta.
    """
    if format == "csv":
        with file.open("x", encoding="utf-8", newline="") as handle:
            frame.write_csv(handle)
        return {}
    if format == "xlsx":
        _write_xlsx(frame, file)
        return {}
    return _write_dta(frame, file)


def _write_xlsx(frame: pl.DataFrame, file: Path) -> None:
    import xlsxwriter

    if frame.height + 1 > EXCEL_ROWS or frame.width > EXCEL_COLUMNS:
        raise PlanError(
            f"The output has {frame.height} rows and {frame.width} columns, more than an Excel "
            "sheet holds. Choose csv or dta instead."
        )
    for name in frame.columns:
        longest = frame.get_column(name).str.len_chars().max()
        if isinstance(longest, int) and longest > EXCEL_CELL:
            raise PlanError(
                f'The output column "{name}" has a cell longer than Excel allows '
                f"({EXCEL_CELL} characters). Choose csv or dta instead."
            )
    # Text stays text: nothing that looks like a formula, a number, or a link is converted.
    options = {"strings_to_formulas": False, "strings_to_numbers": False, "strings_to_urls": False}
    with file.open("xb") as handle, xlsxwriter.Workbook(handle, options) as workbook:
        workbook.set_properties({"created": FILE_STAMP})
        frame.write_excel(workbook, worksheet="Sheet1", autofilter=False)


def stata_names(names: list[str]) -> list[str]:
    """Names Stata accepts: letters, digits, and underscores, at most 32, never reserved, unique."""
    made: list[str] = []
    for name in names:
        base = re.sub(r"[^A-Za-z0-9_]", "_", name)
        if not base or base[0].isdigit():
            base = f"v{base}"
        base = base[:STATA_NAME]
        if base in STATA_RESERVED or _STR_TYPE.fullmatch(base):
            base = f"{base[: STATA_NAME - 1]}_"
        candidate, number = base, 2
        while candidate in made:
            suffix = f"_{number}"
            candidate = f"{base[: STATA_NAME - len(suffix)]}{suffix}"
            number += 1
        made.append(candidate)
    return made


def _write_dta(frame: pl.DataFrame, file: Path) -> dict[str, str]:
    import pandas as pd

    names = stata_names(frame.columns)
    renamed = {old: new for old, new in zip(frame.columns, names, strict=True) if old != new}
    # Stata has no blank text apart from empty text.
    table = pd.DataFrame(
        {
            new: pd.Series(frame.get_column(old).fill_null("").to_list(), dtype=object)
            for old, new in zip(frame.columns, names, strict=True)
        }
    )
    long = [
        new
        for old, new in zip(frame.columns, names, strict=True)
        if (frame.get_column(old).str.len_bytes().max() or 0) > STATA_STR
    ]
    labels = {new: old[:80] for old, new in zip(frame.columns, names, strict=True) if old != new}
    with file.open("xb") as handle:
        table.to_stata(
            handle,
            write_index=False,
            version=118,
            time_stamp=FILE_STAMP,
            variable_labels=labels,
            convert_strl=long,
        )
    return renamed
