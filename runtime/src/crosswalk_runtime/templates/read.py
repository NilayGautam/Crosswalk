"""Read a dataset with every cell as text, the way the CLI reads it for profiling.

Text is trimmed, a cell that is empty after trimming is blank, and rows keep
their file order. Files are only ever opened for reading.

A CSV, TSV, or Excel dataset can say which row holds its column names: the
rows above it are skipped. One with no column names has its columns named by
position, column_1, column_2, and so on, as `positional_names` gives them.
In a workbook a row is counted as the sheet numbers it; in a CSV or TSV file
blank lines at the top are not counted, as the reader skips them.
"""

from __future__ import annotations

import hashlib
from pathlib import Path

import polars as pl

from crosswalk_runtime.errors import PlanError
from crosswalk_runtime.plan import Dataset
from crosswalk_runtime.values import decimal_text, float16_text, float32_text, number_text

FORMATS = ("csv", "tsv", "xlsx", "xls", "parquet", "dta")
_WITH_TIME = "%Y-%m-%d %H:%M:%S"


def locate(folder: Path, dataset: Dataset) -> Path:
    """The dataset's file inside the folder. A path that leads outside it is refused."""
    root = folder.resolve()
    file = (root / dataset.path).resolve()
    if not file.is_relative_to(root):
        raise PlanError(f"{dataset.name} is not inside the linked folder.")
    if not file.is_file():
        raise PlanError(f"{dataset.name} is no longer in the folder at {dataset.path}.")
    return file


def file_hash(file: Path) -> str:
    digest = hashlib.sha256()
    with file.open("rb") as handle:
        while chunk := handle.read(1 << 20):
            digest.update(chunk)
    return digest.hexdigest()


def positional_names(count: int) -> list[str]:
    """The names of a table's columns when it has none: column_1, column_2, and so on."""
    return [f"column_{index}" for index in range(1, count + 1)]


def delimited_options(header: int | None) -> dict[str, object]:
    """How polars reads a CSV or TSV file whose column names are in row `header`, or nowhere."""
    if header is None:
        return {"has_header": False}
    return {"skip_rows": header - 1} if header > 1 else {}


def sheet_options(header: int | None) -> dict[str, object]:
    """How fastexcel reads a sheet whose column names are in row `header`, or nowhere.

    Past the first row, fastexcel counts the row as the sheet numbers it, from 0.
    """
    if header is None:
        return {"header_row": None}
    return {"header_row": header - 1} if header > 1 else {}


def named_by_position(frame: pl.DataFrame) -> pl.DataFrame:
    return frame.rename(dict(zip(frame.columns, positional_names(frame.width), strict=True)))


def read_dataset(folder: Path, dataset: Dataset) -> pl.DataFrame:
    """Every row of the dataset, every column as text."""
    file = locate(folder, dataset)
    if dataset.format not in FORMATS:
        raise PlanError(f"{dataset.name} is a {dataset.format} file, which Crosswalk cannot read.")
    try:
        return clean(_read(file, dataset), dataset.name)
    except PlanError:
        raise
    except Exception as error:
        raise PlanError(
            f"{dataset.name} could not be read ({type(error).__name__}). "
            "Check that the file is complete and not open in another program."
        ) from None


def _read(file: Path, dataset: Dataset) -> pl.DataFrame:
    if dataset.format in ("csv", "tsv"):
        frame = pl.read_csv(
            file,
            separator="\t" if dataset.format == "tsv" else ",",
            infer_schema=False,
            encoding="utf8-lossy",
            truncate_ragged_lines=True,
            glob=False,
            **delimited_options(dataset.header),
        )
        return named_by_position(frame) if dataset.header is None else frame
    if dataset.format in ("xlsx", "xls"):
        frame = _read_sheet(file, dataset)
        return named_by_position(frame) if dataset.header is None else frame
    if dataset.format == "parquet":
        return pl.read_parquet(file, glob=False)
    import pyreadstat

    frame, meta = pyreadstat.read_dta(str(file))
    table = pl.from_pandas(frame)
    singles = [
        name
        for name, kind in meta.readstat_variable_types.items()
        if kind == "float" and table.schema[name].is_float()
    ]
    return table.with_columns(pl.col(singles).cast(pl.Float32))


def _read_sheet(file: Path, dataset: Dataset) -> pl.DataFrame:
    """Every cell of the sheet as text, each by what the cell holds, as parquet and dta are read.

    A workbook column can hold numbers, dates, true or false, and text side by
    side, so no one type fits it. The sheet is read four times, as text and as
    true or false, numbers, and dates. A number or a true or false cell reads
    as true or false, and a text cell never does, which tells them apart; a
    date cell is the one left that reads as a date. A text cell is kept as it
    is written, even when it looks like a number or a date.
    """
    import fastexcel

    reader = fastexcel.read_excel(file)
    sheet = dataset.sheet if dataset.sheet is not None else reader.sheet_names[0]
    if sheet not in reader.sheet_names:
        raise PlanError(f"The workbook of {dataset.name} no longer has the sheet {sheet}.")
    texts, truths, numbers, dates = (
        reader.load_sheet(sheet, dtypes=dtype, **sheet_options(dataset.header)).to_polars()
        for dtype in ("string", "boolean", "float", "datetime")
    )
    columns = []
    for name in texts.columns:
        text, truth, number, date = texts[name], truths[name], numbers[name], dates[name]
        cells = pl.DataFrame({"text": text, "truth": truth, "number": number, "date": date})
        typed = pl.col("truth").is_not_null()
        cell = (
            pl.when(typed & pl.col("text").is_in(["true", "false"]))
            .then(pl.col("text"))
            .when(typed)
            .then(_as_text(pl.col("number"), pl.Float64, name, dataset.name))
            .when(pl.col("date").is_not_null())
            .then(_datetimes(pl.when(typed.not_()).then(pl.col("date"))))
            .otherwise(pl.col("text"))
        )
        columns.append(cells.select(cell.alias(name)).to_series())
    return pl.DataFrame(columns)


def _datetimes(column: pl.Expr) -> pl.Expr:
    """A column's dates written alike: with their times, unless every one is at midnight."""
    written = column.dt.to_string(_WITH_TIME)
    return (
        pl.when(written.str.ends_with(" 00:00:00").all())
        .then(column.dt.to_string("%Y-%m-%d"))
        .otherwise(written)
    )


def clean(frame: pl.DataFrame, name: str) -> pl.DataFrame:
    """Every column as trimmed text, with empty cells blank."""
    columns = []
    for column, dtype in frame.schema.items():
        text = _as_text(pl.col(column), dtype, column, name).str.strip_chars()
        columns.append(pl.when(text != "").then(text).alias(column))
    return frame.select(columns)


def _as_text(column: pl.Expr, dtype: pl.DataType, label: str, name: str) -> pl.Expr:
    if dtype == pl.String:
        return column
    if dtype == pl.Boolean:
        return pl.when(column).then(pl.lit("true")).when(column.not_()).then(pl.lit("false"))
    if dtype.is_float():
        # Text has no way to write infinity, so a number that is not finite is blank, as NaN is.
        finite = pl.when(column.is_finite()).then(column)
        # A narrow number is written with the fewest digits that read back at its own width.
        narrow = {pl.Float16: float16_text, pl.Float32: float32_text}
        write = next((text for kind, text in narrow.items() if dtype == kind), number_text)
        return finite.map_elements(write, return_dtype=pl.String, skip_nulls=True)
    if dtype.is_decimal():
        # A decimal is a number, so 12.50 reads as 12.5, as text() writes it, and exactly.
        return column.map_elements(decimal_text, return_dtype=pl.String, skip_nulls=True)
    if dtype == pl.Date:
        return column.dt.to_string("%Y-%m-%d")
    if dtype == pl.Datetime:
        return _datetimes(column)
    if dtype.is_integer() or dtype in (pl.Categorical, pl.Enum, pl.Time):
        return column.cast(pl.String)
    if dtype == pl.Null:
        return column.cast(pl.String)
    raise PlanError(
        f'The column "{label}" of {name} holds values that are not plain cells, '
        "so Crosswalk cannot read it as text."
    )
