"""The read template: every format, every cell as text, trimmed, blanks as null, file order kept."""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path

import polars as pl
import pytest
import xlwt

from conftest import write_csv
from crosswalk_runtime import PlanError
from crosswalk_runtime.plan import Dataset, load_datasets
from crosswalk_runtime.templates.read import file_hash, read_dataset

# The reading cases shared with the TypeScript side, read in place from the contract.
REPO = Path(__file__).resolve().parents[2]
SHARED = REPO / "packages" / "contract" / "fixtures" / "formulas.json"
READ_CASES = json.loads(SHARED.read_text(encoding="utf-8"))["read"]

HEADER = ["firm_id", "name", "year", "score", "filed"]
# What every format must read back, whatever types the file stored.
EXPECTED = [
    ("001001", "Northwind", "2019", "12.5", "2019-03-01"),
    ("001002", "Contoso", "2020", "8", "2020-07-15"),
    ("020003", None, "2021", None, "2021-11-30"),
]


def typed_frame() -> pl.DataFrame:
    return pl.DataFrame(
        {
            "firm_id": ["001001", "001002", "020003"],
            "name": ["  Northwind ", "Contoso", "   "],
            "year": [2019, 2020, 2021],
            "score": [12.5, 8.0, None],
            "filed": [dt.date(2019, 3, 1), dt.date(2020, 7, 15), dt.date(2021, 11, 30)],
        }
    )


def ds(path: str, format: str, sheet: str | None = None, header: int | None = 1) -> Dataset:
    return Dataset(
        id="d", name=Path(path).name, path=path, sheet=sheet, format=format, header=header
    )


def rows(frame: pl.DataFrame) -> list[tuple]:
    assert all(dtype == pl.String for dtype in frame.dtypes)
    return frame.rows()


def test_csv_keeps_text_trims_and_blanks(tmp_path: Path) -> None:
    write_csv(
        tmp_path,
        "firms.csv",
        HEADER,
        [
            ["001001", "  Northwind ", "2019", "12.5", "2019-03-01"],
            ["001002", "Contoso", "2020", "8", "2020-07-15"],
            ["020003", "   ", "2021", "", "2021-11-30"],
        ],
    )
    frame = read_dataset(tmp_path, ds("firms.csv", "csv"))
    assert frame.columns == HEADER
    assert rows(frame) == EXPECTED


def test_tsv_and_ragged_lines(tmp_path: Path) -> None:
    (tmp_path / "firms.tsv").write_text("a\tb\n 01 \tx\n02\n03\ty\tz\n", encoding="utf-8")
    frame = read_dataset(tmp_path, ds("firms.tsv", "tsv"))
    assert rows(frame) == [("01", "x"), ("02", None), ("03", "y")]


def test_csv_with_bytes_that_are_not_utf8(tmp_path: Path) -> None:
    (tmp_path / "odd.csv").write_bytes(b"name\ncaf\xe9\n")
    frame = read_dataset(tmp_path, ds("odd.csv", "csv"))
    assert rows(frame) == [("caf�",)]


def test_parquet_writes_numbers_and_dates_as_text(tmp_path: Path) -> None:
    typed_frame().write_parquet(tmp_path / "firms.parquet")
    frame = read_dataset(tmp_path, ds("firms.parquet", "parquet"))
    assert frame.columns == HEADER
    assert rows(frame) == EXPECTED


def test_parquet_booleans_datetimes_and_large_numbers(tmp_path: Path) -> None:
    pl.DataFrame(
        {
            "flag": [True, False, None],
            "at": [dt.datetime(2020, 1, 2), dt.datetime(2020, 1, 2, 13, 5), None],
            "big": [1e21, 0.1, float("nan")],
        }
    ).write_parquet(tmp_path / "t.parquet")
    frame = read_dataset(tmp_path, ds("t.parquet", "parquet"))
    assert rows(frame) == [
        ("true", "2020-01-02 00:00:00", "1e+21"),
        ("false", "2020-01-02 13:05:00", "0.1"),
        (None, None, None),
    ]


def test_parquet_decimals_read_as_text_writes_numbers(tmp_path: Path) -> None:
    from decimal import Decimal

    pl.DataFrame(
        {
            "amount": pl.Series(
                [Decimal("12.50"), Decimal("3.00"), Decimal("-0.05"), Decimal("0.00"), None],
                dtype=pl.Decimal(10, 2),
            ),
            "exact": pl.Series(
                [Decimal("123456789012345678.1"), Decimal("1000000000000000000000.0")] + [None] * 3,
                dtype=pl.Decimal(38, 1),
            ),
        }
    ).write_parquet(tmp_path / "d.parquet")
    frame = read_dataset(tmp_path, ds("d.parquet", "parquet"))
    assert rows(frame) == [
        ("12.5", "123456789012345678.1"),
        ("3", "1e+21"),
        ("-0.05", None),
        ("0", None),
        (None, None),
    ]


def test_parquet_decimals_longer_than_28_digits_keep_every_digit(tmp_path: Path) -> None:
    from decimal import Decimal

    pl.DataFrame(
        {
            "long": pl.Series(
                [
                    Decimal("12345678901234567890.123456789012345000"),
                    Decimal("-12345678901234567890.123456789012345000"),
                ],
                dtype=pl.Decimal(38, 18),
            ),
        }
    ).write_parquet(tmp_path / "long.parquet")
    frame = read_dataset(tmp_path, ds("long.parquet", "parquet"))
    assert rows(frame) == [
        ("12345678901234567890.123456789012345",),
        ("-12345678901234567890.123456789012345",),
    ]


def test_32_bit_numbers_read_as_the_number_the_file_holds(tmp_path: Path) -> None:
    import numpy as np
    import pandas as pd

    stored = np.array([0.1, 2.5, 1234.56, 3e-7, 16777216.0], dtype=np.float32)
    pd.DataFrame({"p": stored, "wide": stored.astype(np.float64)}).to_stata(
        tmp_path / "single.dta", write_index=False
    )
    # The largest 32-bit number fits Parquet's Float32, though not Stata's float.
    largest = np.array([np.finfo(np.float32).max], dtype=np.float32)
    pl.DataFrame(
        {"p": pl.Series(np.concatenate([stored, largest]), dtype=pl.Float32)}
    ).write_parquet(tmp_path / "single.parquet")
    written = [("0.1",), ("2.5",), ("1234.56",), ("3e-7",), ("16777216",)]
    dta = read_dataset(tmp_path, ds("single.dta", "dta"))
    assert rows(dta.select("p")) == written
    assert rows(dta.select("wide")) == [
        ("0.10000000149011612",),
        ("2.5",),
        ("1234.56005859375",),
        ("3.000000106112566e-7",),
        ("16777216",),
    ]
    parquet = read_dataset(tmp_path, ds("single.parquet", "parquet"))
    assert rows(parquet) == [*written, ("3.4028235e+38",)]


def test_16_bit_numbers_read_as_the_number_the_file_holds(tmp_path: Path) -> None:
    import numpy as np

    stored = np.array([0.1, 2.5, 1234.0, -0.3333, 65504.0], dtype=np.float16)
    pl.DataFrame({"h": pl.Series(stored, dtype=pl.Float16)}).write_parquet(
        tmp_path / "half.parquet"
    )
    read = read_dataset(tmp_path, ds("half.parquet", "parquet"))
    assert rows(read) == [("0.1",), ("2.5",), ("1234",), ("-0.3333",), ("65500",)]


def test_a_stata_date_stored_as_a_32_bit_number_reads_as_a_date(tmp_path: Path) -> None:
    import numpy as np
    import pandas as pd

    # Stata counts days from 1960-01-01: 21609 is 2019-03-01 and 21915 is 2020-01-01.
    days = np.array([21609, 21915], dtype=np.float32)
    pd.DataFrame({"filed": days}).to_stata(tmp_path / "plain.dta", write_index=False)
    # Stata's default storage type is float, so a %td date is often a float variable.
    written = (tmp_path / "plain.dta").read_bytes()
    assert written.count(b"%9.0g") == 1
    (tmp_path / "dates.dta").write_bytes(written.replace(b"%9.0g", b"%td\x00\x00"))
    frame = read_dataset(tmp_path, ds("dates.dta", "dta"))
    assert rows(frame) == [("2019-03-01",), ("2020-01-01",)]


def cell_value(cell: dict) -> object:
    """A shared case's cell as the Python value a file would store."""
    (kind, value), *_ = cell.items()
    if kind == "number":
        return float(value)
    if kind == "date":
        return dt.date.fromisoformat(value)
    if kind == "datetime":
        return dt.datetime.fromisoformat(value)
    return value


def write_xlsx(path: Path, cells: list[dict]) -> None:
    import xlsxwriter

    with xlsxwriter.Workbook(path) as book:
        sheet = book.add_worksheet("Sheet1")
        sheet.write_string(0, 0, "value")
        formats = {
            "date": book.add_format({"num_format": "yyyy-mm-dd"}),
            "datetime": book.add_format({"num_format": "yyyy-mm-dd hh:mm:ss"}),
        }
        for number, cell in enumerate(cells, start=1):
            (kind, _), *_ = cell.items()
            value = cell_value(cell)
            if kind == "text":
                sheet.write_string(number, 0, value)
            elif kind == "boolean":
                sheet.write_boolean(number, 0, value)
            elif kind == "number":
                sheet.write_number(number, 0, value)
            else:
                moment = value if kind == "datetime" else dt.datetime.combine(value, dt.time())
                sheet.write_datetime(number, 0, moment, formats[kind])


def write_xls(path: Path, cells: list[dict]) -> None:
    book = xlwt.Workbook()
    sheet = book.add_sheet("Sheet1")
    sheet.write(0, 0, "value")
    formats = {
        "date": xlwt.easyxf(num_format_str="yyyy-mm-dd"),
        "datetime": xlwt.easyxf(num_format_str="yyyy-mm-dd hh:mm:ss"),
    }
    for number, cell in enumerate(cells, start=1):
        (kind, _), *_ = cell.items()
        value = cell_value(cell)
        if kind in formats:
            moment = value if kind == "datetime" else dt.datetime.combine(value, dt.time())
            sheet.write(number, 0, moment, formats[kind])
        else:
            sheet.write(number, 0, value)
    book.save(str(path))


def write_parquet(path: Path, cells: list[dict]) -> bool:
    """The cells as one parquet column, or False when a parquet column cannot hold them."""
    kinds = {kind for cell in cells for kind in cell}
    values = [cell_value(cell) for cell in cells]
    if kinds == {"date", "datetime"}:
        values = [
            value if isinstance(value, dt.datetime) else dt.datetime.combine(value, dt.time())
            for value in values
        ]
    elif len(kinds) > 1:
        return False
    pl.DataFrame({"value": values}).write_parquet(path)
    return True


@pytest.mark.parametrize("case", READ_CASES, ids=lambda case: " ".join(case["text"]))
def test_every_format_reads_the_shared_cells_the_same(tmp_path: Path, case: dict) -> None:
    expected = [(text,) for text in case["text"]]
    write_xlsx(tmp_path / "cells.xlsx", case["cells"])
    assert rows(read_dataset(tmp_path, ds("cells.xlsx", "xlsx", "Sheet1"))) == expected
    write_xls(tmp_path / "cells.xls", case["cells"])
    assert rows(read_dataset(tmp_path, ds("cells.xls", "xls", "Sheet1"))) == expected
    if write_parquet(tmp_path / "cells.parquet", case["cells"]):
        assert rows(read_dataset(tmp_path, ds("cells.parquet", "parquet"))) == expected


def test_a_workbook_column_keeps_its_blanks_and_trims_text(tmp_path: Path) -> None:
    import xlsxwriter

    with xlsxwriter.Workbook(tmp_path / "gaps.xlsx") as book:
        sheet = book.add_worksheet("Sheet1")
        sheet.write_row(0, 0, ["id", "score"])
        sheet.write_string(1, 0, "  A-1 ")
        sheet.write_number(1, 1, 3)
        sheet.write_string(2, 0, "   ")
        sheet.write_number(3, 0, 2)
        sheet.write_string(3, 1, "n/a")
    frame = read_dataset(tmp_path, ds("gaps.xlsx", "xlsx", "Sheet1"))
    assert frame.columns == ["id", "score"]
    assert rows(frame) == [("A-1", "3"), (None, None), ("2", "n/a")]


def test_numbers_that_are_not_finite_are_blank(tmp_path: Path) -> None:
    # Text has no way to write infinity, so it is read as blank, the way NaN is.
    pl.DataFrame(
        {"id": ["a", "b", "c", "d"], "x": [float("inf"), -float("inf"), float("nan"), 2.5]}
    ).write_parquet(tmp_path / "t.parquet")
    frame = read_dataset(tmp_path, ds("t.parquet", "parquet"))
    assert rows(frame) == [("a", None), ("b", None), ("c", None), ("d", "2.5")]


def test_xlsx_reads_the_named_sheet_as_text(tmp_path: Path) -> None:
    import xlsxwriter

    with xlsxwriter.Workbook(tmp_path / "firms.xlsx") as book:
        book.add_worksheet("Other").write_row(0, 0, ["x"])
        sheet = book.add_worksheet("Firms")
        sheet.write_row(0, 0, HEADER)
        dates = book.add_format({"num_format": "yyyy-mm-dd"})
        for number, row in enumerate(typed_frame().rows(), start=1):
            firm_id, name, year, score, filed = row
            sheet.write_string(number, 0, firm_id)
            sheet.write_string(number, 1, name)
            sheet.write_number(number, 2, year)
            if score is not None:
                sheet.write_number(number, 3, score)
            sheet.write_datetime(number, 4, dt.datetime.combine(filed, dt.time()), dates)
    frame = read_dataset(tmp_path, ds("firms.xlsx", "xlsx", "Firms"))
    assert frame.columns == HEADER
    assert rows(frame) == EXPECTED


def test_xls(tmp_path: Path) -> None:
    book = xlwt.Workbook()
    sheet = book.add_sheet("Firms")
    for column, header in enumerate(HEADER):
        sheet.write(0, column, header)
    for number, row in enumerate(EXPECTED, start=1):
        sheet.write(number, 0, row[0])
        sheet.write(number, 1, row[1] or "")
        sheet.write(number, 2, int(row[2]))
        if row[3] is not None:
            sheet.write(number, 3, float(row[3]))
        sheet.write(number, 4, row[4])
    book.save(str(tmp_path / "firms.xls"))
    frame = read_dataset(tmp_path, ds("firms.xls", "xls", "Firms"))
    assert rows(frame) == EXPECTED


def test_a_missing_sheet_is_a_plain_error(tmp_path: Path) -> None:
    typed_frame().write_excel(tmp_path / "firms.xlsx", worksheet="Firms")
    with pytest.raises(PlanError) as refused:
        read_dataset(tmp_path, ds("firms.xlsx", "xlsx", "Gone"))
    assert str(refused.value) == "The workbook of firms.xlsx no longer has the sheet Gone."


def test_dta(tmp_path: Path) -> None:
    typed_frame().to_pandas().to_stata(
        tmp_path / "firms.dta", write_index=False, convert_dates={"filed": "td"}
    )
    frame = read_dataset(tmp_path, ds("firms.dta", "dta"))
    assert frame.columns == HEADER
    assert rows(frame) == EXPECTED


def test_a_file_outside_the_folder_is_refused(tmp_path: Path) -> None:
    inside = tmp_path / "linked"
    inside.mkdir()
    write_csv(tmp_path, "secret.csv", ["a"], [["1"]])
    with pytest.raises(PlanError) as refused:
        read_dataset(inside, ds("../secret.csv", "csv"))
    assert "not inside the linked folder" in str(refused.value)


def test_a_missing_file_is_a_plain_error(tmp_path: Path) -> None:
    with pytest.raises(PlanError) as refused:
        read_dataset(tmp_path, ds("gone.csv", "csv"))
    assert str(refused.value) == "gone.csv is no longer in the folder at gone.csv."


def test_an_unreadable_file_names_no_cell(tmp_path: Path) -> None:
    (tmp_path / "broken.parquet").write_bytes(b"secret-cell-value")
    with pytest.raises(PlanError) as refused:
        read_dataset(tmp_path, ds("broken.parquet", "parquet"))
    assert "secret" not in str(refused.value)
    assert str(refused.value).startswith("broken.parquet could not be read")


def test_file_hash_is_sha256(tmp_path: Path) -> None:
    (tmp_path / "a.csv").write_bytes(b"abc")
    assert (
        file_hash(tmp_path / "a.csv")
        == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    )


def test_a_csv_read_from_its_chosen_header_row_skips_the_rows_above(tmp_path: Path) -> None:
    (tmp_path / "report.csv").write_text(
        'Firm report\n"Made in 2024, by hand",x\nfirm_id,name\n 001 ,Northwind\n002,\n',
        encoding="utf-8",
    )
    frame = read_dataset(tmp_path, ds("report.csv", "csv", header=3))
    assert frame.columns == ["firm_id", "name"]
    assert rows(frame) == [("001", "Northwind"), ("002", None)]


def test_a_tsv_with_no_column_names_is_named_by_position(tmp_path: Path) -> None:
    (tmp_path / "codes.tsv").write_text("E11\tdiabetes\nJ45\tasthma\n", encoding="utf-8")
    frame = read_dataset(tmp_path, ds("codes.tsv", "tsv", header=None))
    assert frame.columns == ["column_1", "column_2"]
    assert rows(frame) == [("E11", "diabetes"), ("J45", "asthma")]


def test_a_sheet_read_from_its_chosen_header_row_counts_rows_as_the_sheet_does(
    tmp_path: Path,
) -> None:
    import xlsxwriter

    with xlsxwriter.Workbook(tmp_path / "report.xlsx") as book:
        sheet = book.add_worksheet("Firms")
        # Row 1 is blank, so the sheet's first used row is row 2.
        sheet.write_row(1, 0, ["Firm report"])
        sheet.write_row(2, 0, ["firm_id", "year"])
        sheet.write_row(3, 0, ["001", 2019])
        sheet.write_row(4, 0, ["002", 2020])
    frame = read_dataset(tmp_path, ds("report.xlsx", "xlsx", "Firms", header=3))
    assert frame.columns == ["firm_id", "year"]
    assert rows(frame) == [("001", "2019"), ("002", "2020")]


def test_a_sheet_with_no_column_names_is_named_by_position(tmp_path: Path) -> None:
    import xlsxwriter

    with xlsxwriter.Workbook(tmp_path / "codes.xlsx") as book:
        sheet = book.add_worksheet("Codes")
        sheet.write_row(0, 0, ["E11", 12.5])
        sheet.write_row(1, 0, ["J45", 3])
    frame = read_dataset(tmp_path, ds("codes.xlsx", "xlsx", "Codes", header=None))
    assert frame.columns == ["column_1", "column_2"]
    assert rows(frame) == [("E11", "12.5"), ("J45", "3")]


def run_dataset(dataset_id: str, **extra: object) -> dict[str, object]:
    path = f"{dataset_id}.csv"
    return {
        "datasetId": dataset_id,
        "name": path,
        "path": path,
        "sheet": None,
        "format": "csv",
        **extra,
    }


def test_the_header_setting_is_read_from_the_runs_datasets() -> None:
    loaded = load_datasets(
        [
            run_dataset("a"),
            run_dataset("b", header={"row": 4}),
            run_dataset("c", header={"none": True}),
        ]
    )
    assert [loaded[key].header for key in "abc"] == [1, 4, None]
    for wrong in ({"row": 0}, {"none": False}, {"row": 2, "none": True}):
        with pytest.raises(PlanError):
            load_datasets([run_dataset("d", header=wrong)])
