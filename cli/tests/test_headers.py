"""A first row of data must never be sent as column names."""

import json
from pathlib import Path

import polars as pl
import pytest

from crosswalk_cli.datasets import (
    LEFT_OUT,
    DatasetCard,
    Header,
    NotRead,
    Unsure,
    find_files,
    read_cards,
    scan,
)
from crosswalk_cli.headers import HeaderLooksLikeData, check_header


def outcome(folder: Path, name: str):
    """What a single-table file gives with nobody to ask: its card, or why it was held back."""
    [single] = outcomes(folder, name)
    return single


def outcomes(folder: Path, name: str):
    return [item.held if isinstance(item, Unsure) else item for item in scanned(folder, name)]


def scanned(folder: Path, name: str):
    """What a file gives, with the tables left for the person to settle as they are."""
    found = find_files(folder)
    return dict(scan(folder, found.files))[folder / name]


def asked(folder: Path, name: str) -> Unsure:
    [single] = scanned(folder, name)
    assert isinstance(single, Unsure)
    return single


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
    (tmp_path / "codes.csv").write_text("E11,AB12\nJ4599,CD345\nK210,EF3\n", encoding="utf-8")
    unsure = asked(tmp_path, "codes.csv")
    assert unsure.label == "codes.csv"
    assert unsure.suspects == ["E11", "AB12"]
    assert unsure.first_may_be_names
    # A one-column table has no other names to show its first row is a header.
    (tmp_path / "single.csv").write_text("icd10\nE11\nJ45\n", encoding="utf-8")
    assert asked(tmp_path, "single.csv").first_may_be_names


def test_an_exact_shape_match_looks_like_data(tmp_path: Path):
    text = "E11,Northwind\nJ45,Contoso\nI10,Fabrikam\n"
    assert held_names(tmp_path, "codes.csv", text) == "These names look like values: E11."
    assert not asked(tmp_path, "codes.csv").first_may_be_names


def test_an_unsure_table_is_read_from_the_row_the_person_chooses(tmp_path: Path):
    (tmp_path / "codes.csv").write_text("E11,AB12\nJ4599,CD345\nK210,EF3\n", encoding="utf-8")
    unsure = asked(tmp_path, "codes.csv")
    card = unsure.take(Header(1))
    assert isinstance(card, DatasetCard)
    assert [column.name for column in card.columns] == ["E11", "AB12"]
    assert card.row_count == 2
    assert card.to_json()["header"] == {"row": 1}

    left_out = unsure.left_out()
    assert left_out.reason == "header"
    assert left_out.detail == LEFT_OUT
    assert left_out.local == "These names may be values: E11, AB12."

    unasked = unsure.held
    assert unasked.reason == "header"
    assert "Run crosswalk in a terminal" in unasked.detail
    assert "E11" not in json.dumps(unasked.to_json())


# An export stamped with the day it was made, above its column names: its first row looks like data.
REPORT = '"Made by hand, 2024",2024-11-01\nfirm_id,filed\n001001,2020-01-05\n001002,2021-03-01\n'


def test_the_first_rows_are_shown_numbered_as_the_file_numbers_them(tmp_path: Path):
    (tmp_path / "report.csv").write_text("\n" + REPORT, encoding="utf-8")
    unsure = asked(tmp_path, "report.csv")
    assert not unsure.first_may_be_names
    # A blank line at the top is not counted, as the reader skips it.
    assert unsure.preview() == [
        (1, ["Made by hand, 2024", "2024-11-01"]),
        (2, ["firm_id", "filed"]),
        (3, ["001001", "2020-01-05"]),
        (4, ["001002", "2021-03-01"]),
    ]


def test_a_chosen_header_row_skips_the_rows_above_and_sends_only_its_names(tmp_path: Path):
    (tmp_path / "report.csv").write_text(REPORT, encoding="utf-8")
    unsure = asked(tmp_path, "report.csv")
    card = unsure.take(Header(2))
    assert [column.name for column in card.columns] == ["firm_id", "filed"]
    # The stamped row is neither counted nor sent.
    assert (card.row_count, card.profiled_rows) == (2, 2)
    sent = json.dumps(card.to_json())
    assert card.to_json()["header"] == {"row": 2}
    for value in ("2024-11-01", "Made by hand", "001001", "2020-01-05"):
        assert value not in sent


def test_a_chosen_row_whose_names_look_like_values_is_refused(tmp_path: Path):
    (tmp_path / "report.csv").write_text(REPORT, encoding="utf-8")
    unsure = asked(tmp_path, "report.csv")
    with pytest.raises(HeaderLooksLikeData) as refused:
        unsure.take(Header(3))
    assert refused.value.suspects == ["001001", "2020-01-05"]


def test_a_table_with_no_column_names_is_named_by_position(tmp_path: Path):
    (tmp_path / "firms.csv").write_text(
        "001001,Northwind Traders,2019\n001002,Contoso Ltd,2020\n", encoding="utf-8"
    )
    unsure = asked(tmp_path, "firms.csv")
    card = unsure.take(Header(None))
    assert [column.name for column in card.columns] == ["column_1", "column_2", "column_3"]
    assert card.row_count == 2
    sent = json.dumps(card.to_json())
    assert card.to_json()["header"] == {"none": True}
    for value in ("001001", "Northwind", "2019"):
        assert value not in sent


def test_a_header_row_chosen_before_is_used_without_asking(tmp_path: Path):
    (tmp_path / "report.csv").write_text(REPORT, encoding="utf-8")
    [card] = read_cards(tmp_path / "report.csv", "report.csv", {"report.csv": Header(2)})
    assert isinstance(card, DatasetCard)
    assert [column.name for column in card.columns] == ["firm_id", "filed"]
    (tmp_path / "firms.csv").write_text("A1,Northwind\nB2,Contoso\n", encoding="utf-8")
    [card] = read_cards(tmp_path / "firms.csv", "firms.csv", {"firms.csv": Header(None)})
    assert [column.name for column in card.columns] == ["column_1", "column_2"]


def test_a_header_row_chosen_before_that_now_looks_like_data_is_asked_again(tmp_path: Path):
    (tmp_path / "report.csv").write_text(REPORT, encoding="utf-8")
    [unsure] = read_cards(tmp_path / "report.csv", "report.csv", {"report.csv": Header(3)})
    assert isinstance(unsure, Unsure)
    assert unsure.held.detail.startswith("Row 3, chosen to hold its column names, now looks")
    assert "001001" not in json.dumps(unsure.held.to_json())


def test_an_unsure_single_sheet_workbook_is_named_by_its_file_as_a_held_one_is(tmp_path: Path):
    import xlsxwriter

    with xlsxwriter.Workbook(tmp_path / "book.xlsx") as book:
        sheet = book.add_worksheet("Codes")
        for index, row in enumerate([["E11", "AB12"], ["J4599", "CD345"], ["K210", "EF3"]]):
            sheet.write_row(index, 0, row)
    unsure = asked(tmp_path, "book.xlsx")
    assert unsure.label == "book.xlsx"
    assert unsure.noun == "file"
    assert unsure.held.path == "book.xlsx"
    assert unsure.take(Header(1)).sheet == "Codes"


def test_a_sheet_is_read_from_the_row_the_person_chooses_counted_as_the_sheet_does(
    tmp_path: Path,
):
    import xlsxwriter

    with xlsxwriter.Workbook(tmp_path / "book.xlsx") as book:
        data = book.add_worksheet("Data")
        data.write_row(0, 0, ["firm_id", "firm_name"])
        data.write_row(1, 0, ["A1", "Northwind"])
        sheet = book.add_worksheet("Report")
        # Rows 1 and 2 are blank; the day it was made is in row 3 and the names in row 4.
        sheet.write_row(2, 0, ["Made by hand", "2024-11-01"])
        sheet.write_row(3, 0, ["firm_id", "filed"])
        sheet.write_row(4, 0, ["001001", "2020-01-05"])
        sheet.write_row(5, 0, ["001002", "2021-03-01"])
    [_, unsure] = scanned(tmp_path, "book.xlsx")
    assert isinstance(unsure, Unsure)
    assert unsure.noun == "sheet"
    preview = unsure.preview()
    assert [number for number, _ in preview] == [3, 4, 5, 6]
    assert preview[1] == (4, ["firm_id", "filed"])
    card = unsure.take(Header(4))
    assert [column.name for column in card.columns] == ["firm_id", "filed"]
    assert card.row_count == 2
    named = unsure.take(Header(None))
    assert [column.name for column in named.columns] == ["column_1", "column_2"]
    assert named.row_count == 4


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
