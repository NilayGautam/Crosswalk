"""A first row of data must never be sent as column names."""

import json
from pathlib import Path

import polars as pl
import pytest

from crosswalk_cli.datasets import DatasetCard, NotRead, find_files, scan
from crosswalk_cli.headers import HeaderLooksLikeData, check_header


def outcome(folder: Path, name: str):
    """What a single-table file gives: its card, or why it was held back."""
    [single] = outcomes(folder, name)
    return single


def outcomes(folder: Path, name: str):
    found = find_files(folder)
    return dict(scan(folder, found.files))[folder / name]


def test_a_csv_with_no_header_row_is_held_back(tmp_path: Path):
    (tmp_path / "firms.csv").write_text(
        "001001,Northwind Traders,2019\n001002,Contoso Ltd,2020\n020003,Fabrikam Inc,2021\n",
        encoding="utf-8",
    )
    held = outcome(tmp_path, "firms.csv")
    assert isinstance(held, NotRead)
    assert held.reason == "header"
    assert "looks like data rather than column names" in held.detail
    # The detail is sent to the server, so it never quotes the row. Only this machine sees it.
    assert "001001" not in json.dumps(held.to_json())
    assert held.local == "These names look like values: 001001, 2019."


def test_a_real_header_is_not_held_back(tmp_path: Path):
    (tmp_path / "firms.csv").write_text(
        "firm_id,firm_name,year\n001001,Northwind Traders,2019\n001002,Contoso Ltd,2020\n",
        encoding="utf-8",
    )
    cards = outcome(tmp_path, "firms.csv")
    assert not isinstance(cards, NotRead)


def test_years_as_column_names_in_a_wide_panel_are_kept(tmp_path: Path):
    (tmp_path / "panel.csv").write_text(
        "firm_id,2010,2011,2012\nA1,3,12,0\nB2,7,1,4\nC3,0,0,25\n", encoding="utf-8"
    )
    assert not isinstance(outcome(tmp_path, "panel.csv"), NotRead)


def test_dates_over_dates_are_held_back(tmp_path: Path):
    (tmp_path / "events.csv").write_text(
        "2020-01-05,filed\n2020-02-09,closed\n2021-03-01,filed\n", encoding="utf-8"
    )
    assert isinstance(outcome(tmp_path, "events.csv"), NotRead)


def held_names(folder: Path, name: str, text: str) -> str | None:
    """What a CSV with this text gives: None when it is read, else the names it held back for."""
    (folder / name).write_text(text, encoding="utf-8")
    result = outcome(folder, name)
    if not isinstance(result, NotRead):
        return None
    assert result.reason == "header"
    assert "001" not in json.dumps(result.to_json())
    assert "@" not in json.dumps(result.to_json())
    return result.local


def test_a_text_first_row_whose_names_come_again_below_is_held_back(tmp_path: Path):
    rows = "Northwind Traders,Seattle,WA\nContoso Ltd,Portland,OR\nFabrikam Inc,Seattle,WA\n"
    assert held_names(tmp_path, "firms.csv", rows) == "These names look like values: Seattle, WA."


def test_a_first_row_of_emails_is_held_back(tmp_path: Path):
    rows = "ada@example.com,Ada\nbob.jones@example.org,Bob\ncarol@mail.example.net,Carol\n"
    assert held_names(tmp_path, "people.csv", rows) == (
        "These names look like values: ada@example.com."
    )


def test_a_first_row_of_codes_is_held_back(tmp_path: Path):
    rows = "A-001,Northwind\nA-002,Contoso\nB-117,Fabrikam\n"
    assert held_names(tmp_path, "codes.csv", rows) == "These names look like values: A-001."


@pytest.mark.parametrize(
    "text",
    [
        "firm_name,city,state\nNorthwind,Seattle,WA\nContoso,Seattle,WA\nFabrikam,Portland,OR\n",
        "first name,last name\nAda,Lovelace\nGrace,Hopper\nAlan,Turing\n",
        "email,code\nada@example.com,A-001\nbob@example.org,A-002\n",
        "q1,q2,wave 2\n3,4,1\n5,1,2\n2,2,3\n",
        "Status,firm_id\nstatus unknown,A1\nopen,B2\n",
        "id_2019,name\nA1,Northwind\nB2,Contoso\n",
    ],
    ids=["text names", "names with spaces", "emails and codes", "numbered names", "case", "id"],
)
def test_ordinary_headers_are_read(tmp_path: Path, text: str):
    assert held_names(tmp_path, "table.csv", text) is None


def test_a_decimal_name_is_never_a_header():
    frame = pl.DataFrame({"12.5": ["a", "b"], "name": ["x", "y"]})
    with pytest.raises(HeaderLooksLikeData) as held:
        check_header(frame)
    assert held.value.suspects == ["12.5"]


def test_a_workbook_sheet_with_no_header_row_is_held_back(tmp_path: Path):
    frame = pl.DataFrame({"firm": ["Contoso Ltd", "Fabrikam Inc"], "year": [2020, 2021]})
    path = tmp_path / "book.xlsx"
    # Written without a header, so the first data row becomes the names.
    frame.write_excel(path, include_header=False)
    held = outcome(tmp_path, "book.xlsx")
    assert isinstance(held, NotRead)
    assert held.reason == "header"


def test_only_the_headerless_sheet_of_a_workbook_is_held_back(tmp_path: Path):
    import xlsxwriter

    path = tmp_path / "book.xlsx"
    with xlsxwriter.Workbook(path) as book:
        data = book.add_worksheet("Data")
        for index, row in enumerate(
            [["firm_id", "firm_name"], ["A1", "Northwind"], ["B2", "Contoso"]]
        ):
            data.write_row(index, 0, row)
        codes = book.add_worksheet("Codes")
        for index, row in enumerate([["001001", "2019"], ["001002", "2020"], ["020003", "2021"]]):
            codes.write_row(index, 0, row)
    card, held = outcomes(tmp_path, "book.xlsx")
    assert not isinstance(card, NotRead)
    assert card.sheet == "Data"
    assert [column.name for column in card.columns] == ["firm_id", "firm_name"]
    assert isinstance(held, NotRead)
    assert held.path == "book.xlsx / Codes"
    assert held.reason == "header"


def test_the_other_files_are_still_read(tmp_path: Path):
    (tmp_path / "bad.csv").write_text("1,2\n3,4\n5,6\n", encoding="utf-8")
    (tmp_path / "good.csv").write_text("a,b\n1,2\n", encoding="utf-8")
    assert isinstance(outcome(tmp_path, "bad.csv"), NotRead)
    assert not isinstance(outcome(tmp_path, "good.csv"), NotRead)


def test_a_table_that_is_only_one_row_of_data_is_held_back(tmp_path: Path):
    (tmp_path / "one.csv").write_text("jane@x.com,Jane Smith,42,555-1234\n", encoding="utf-8")
    held = outcome(tmp_path, "one.csv")
    assert isinstance(held, NotRead)
    assert held.reason == "header"
    sent = json.dumps(held.to_json())
    for value in ("jane@x.com", "Jane Smith", "42", "555-1234"):
        assert value not in sent


def test_a_header_row_with_no_rows_beneath_it_is_held_back(tmp_path: Path):
    (tmp_path / "empty.csv").write_text("firm_id,firm_name\n", encoding="utf-8")
    held = outcome(tmp_path, "empty.csv")
    assert isinstance(held, NotRead)
    assert held.reason == "header"
    assert "no rows beneath its first row" in held.detail


@pytest.mark.parametrize(
    ("first", "shown"),
    [("ada@example.com", "ada@example.com"), ("2020-01-05", "2020-01-05"), ("42", "42")],
    ids=["email", "date", "number"],
)
def test_a_value_shaped_name_over_a_blank_column_is_held_back(
    tmp_path: Path, first: str, shown: str
):
    text = f"{first},firm_name\n,Northwind\n,Contoso\n"
    assert held_names(tmp_path, "blank.csv", text) == f"These names look like values: {shown}."


def test_an_ordinary_name_over_a_blank_column_is_read(tmp_path: Path):
    text = "q1,firm_name,notes\n,Northwind,\n,Contoso,\n"
    assert held_names(tmp_path, "survey.csv", text) is None


def test_a_code_name_over_codes_of_its_outline_is_read_when_the_other_names_are_names(
    tmp_path: Path,
):
    # icd10 has the outline of E11 and J45 (letters then digits), though not their exact shape.
    text = (
        "patient_id,icd10,visit_date\nP-1,E11,2020-01-05\nP-2,J45,2020-02-09\nP-3,I10,2021-03-01\n"
    )
    assert held_names(tmp_path, "visits.csv", text) is None


def test_an_outline_match_with_no_other_plain_name_is_asked_about(tmp_path: Path):
    from crosswalk_cli.datasets import Unsure

    (tmp_path / "codes.csv").write_text("E11,AB12\nJ4599,CD345\nK210,EF3\n", encoding="utf-8")
    unsure = outcome(tmp_path, "codes.csv")
    assert isinstance(unsure, Unsure)
    assert unsure.label == "codes.csv"
    assert unsure.suspects == ["E11", "AB12"]
    # A one-column table has no other names to show its first row is a header.
    (tmp_path / "single.csv").write_text("icd10\nE11\nJ45\n", encoding="utf-8")
    assert isinstance(outcome(tmp_path, "single.csv"), Unsure)


def test_an_exact_shape_match_is_still_held_back_without_asking(tmp_path: Path):
    text = "E11,Northwind\nJ45,Contoso\nI10,Fabrikam\n"
    assert held_names(tmp_path, "codes.csv", text) == "These names look like values: E11."


def test_an_unsure_table_is_read_when_the_person_says_its_first_row_is_names(tmp_path: Path):
    (tmp_path / "codes.csv").write_text("E11,AB12\nJ4599,CD345\nK210,EF3\n", encoding="utf-8")
    unsure = outcome(tmp_path, "codes.csv")
    card = unsure.settle(True)
    assert isinstance(card, DatasetCard)
    assert [column.name for column in card.columns] == ["E11", "AB12"]

    said_no = unsure.settle(False)
    assert isinstance(said_no, NotRead)
    assert said_no.reason == "header"
    assert said_no.detail == str(HeaderLooksLikeData([]))
    assert said_no.local == "These names look like values: E11, AB12."

    unasked = unsure.settle(None)
    assert isinstance(unasked, NotRead)
    assert unasked.reason == "header"
    assert "Run crosswalk in a terminal" in unasked.detail
    assert "E11" not in json.dumps(unasked.to_json())


def test_an_unsure_single_sheet_workbook_is_named_by_its_file_as_a_held_one_is(tmp_path: Path):
    import xlsxwriter

    from crosswalk_cli.datasets import Unsure

    with xlsxwriter.Workbook(tmp_path / "book.xlsx") as book:
        sheet = book.add_worksheet("Codes")
        for index, row in enumerate([["E11", "AB12"], ["J4599", "CD345"], ["K210", "EF3"]]):
            sheet.write_row(index, 0, row)
    unsure = outcome(tmp_path, "book.xlsx")
    assert isinstance(unsure, Unsure)
    assert unsure.label == "book.xlsx"
    assert unsure.settle(None).path == "book.xlsx"
    assert unsure.settle(True).sheet == "Codes"


@pytest.mark.parametrize(
    "first",
    [
        lambda sheet, book: sheet.write_datetime(
            0,
            0,
            __import__("datetime").datetime(2020, 1, 5),
            book.add_format({"num_format": "yyyy-mm-dd"}),
        ),
        lambda sheet, book: sheet.write_boolean(0, 0, True),
    ],
    ids=["a date", "true or false"],
)
def test_a_workbook_sheet_whose_first_row_holds_a_date_or_true_or_false_is_held_back(
    tmp_path: Path, first
):
    import xlsxwriter

    with xlsxwriter.Workbook(tmp_path / "notes.xlsx") as book:
        sheet = book.add_worksheet("Calls")
        first(sheet, book)
        sheet.write_string(0, 1, "Called Ada about invoice")
        sheet.write_string(1, 0, "later")
        sheet.write_string(1, 1, "Sent reminder to Bob")
    held = outcome(tmp_path, "notes.xlsx")
    assert isinstance(held, NotRead)
    assert held.reason == "header"
    # Nothing of the row is sent, not even the text beside the date.
    assert "Ada" not in json.dumps(held.to_json())


def test_years_typed_as_numbers_over_counts_in_a_wide_panel_workbook_are_kept(tmp_path: Path):
    import xlsxwriter

    with xlsxwriter.Workbook(tmp_path / "panel.xlsx") as book:
        sheet = book.add_worksheet("Panel")
        sheet.write_row(0, 0, ["country"])
        sheet.write_number(0, 1, 2019)
        sheet.write_number(0, 2, 2020)
        for index, row in enumerate([["Avalon", 12, 15], ["Brigadoon", 7, 9]], start=1):
            sheet.write_row(index, 0, row)
    read = outcome(tmp_path, "panel.xlsx")
    assert isinstance(read, DatasetCard)
    assert [column.name for column in read.columns] == ["country", "2019", "2020"]


def test_a_workbook_first_row_of_numbers_over_numbers_of_the_same_outline_is_held_back(
    tmp_path: Path,
):
    import xlsxwriter

    with xlsxwriter.Workbook(tmp_path / "readings.xlsx") as book:
        sheet = book.add_worksheet("Readings")
        for index, row in enumerate([[12.5, 3.75], [13.25, 4.5], [11.75, 2.25]]):
            sheet.write_row(index, 0, row)
    held = outcome(tmp_path, "readings.xlsx")
    assert isinstance(held, NotRead)
    assert held.reason == "header"


def test_whole_numbers_too_large_for_64_bits_are_compared_without_failing():
    check_header(pl.DataFrame({"amount": [1e20, 3e20], "label": ["a", "b"]}))
