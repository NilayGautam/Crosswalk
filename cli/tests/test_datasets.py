from pathlib import Path

import polars as pl
import pytest
import xlwt

from conftest import HEADERS, ROWS, sample_frame
from crosswalk_cli import datasets
from crosswalk_cli.datasets import Header, NotRead, Unsure, find_files, read_cards, scan
from crosswalk_cli.workspace import Workspace


def cards_in(folder: Path):
    found = find_files(folder)
    result = []
    for _, outcome in scan(folder, found.files):
        for card in outcome:
            assert not isinstance(card, NotRead), card
            result.append(card)
    return result


def test_every_format_gives_the_same_card(data_folder: Path):
    cards = {card.format: card for card in cards_in(data_folder)}
    assert set(cards) == {"csv", "tsv", "parquet", "xlsx", "xls", "dta"}
    for card in cards.values():
        assert [column.name for column in card.columns] == HEADERS, card.format
        assert card.row_count == 3, card.format
        assert card.profiled_rows == 3, card.format
        by_name = {column.name: column for column in card.columns}
        assert by_name["firm_id"].type == "text", card.format
        assert "leading zeros" in by_name["firm_id"].shape, card.format
        assert by_name["firm_name"].type == "text", card.format
        assert by_name["year"].type == "integer", card.format
        assert by_name["score"].type == "number", card.format
        assert by_name["score"].null_rate == pytest.approx(1 / 3, abs=1e-6), card.format
        assert by_name["firm_name"].unique_rate == 1, card.format


def test_flat_file_identity(data_folder: Path):
    [card] = read_cards(data_folder / "firms.csv", "firms.csv")
    assert (card.key, card.name, card.path, card.sheet) == (
        "firms.csv",
        "firms.csv",
        "firms.csv",
        None,
    )


def test_workbook_with_one_sheet_is_named_after_the_file(data_folder: Path):
    [card] = read_cards(data_folder / "firms.xlsx", "firms.xlsx")
    assert card.key == "firms.xlsx#Firms"
    assert card.name == "firms.xlsx"
    assert card.sheet == "Firms"


def test_workbook_gives_one_card_per_sheet_and_skips_empty_ones(tmp_path: Path):
    path = tmp_path / "book.xls"
    # Two sheets with data, and a third with nothing in it, not even headers.
    book = xlwt.Workbook()
    for name, rows in {"First": ROWS, "Second": ROWS[:1]}.items():
        sheet = book.add_sheet(name)
        for column, header in enumerate(HEADERS):
            sheet.write(0, column, header)
        for row_number, row in enumerate(rows, start=1):
            for column, value in enumerate(row):
                if value is not None:
                    sheet.write(row_number, column, value)
    book.add_sheet("Blank")
    book.save(str(path))

    cards = read_cards(path, "sub/book.xls")
    assert [card.key for card in cards] == ["sub/book.xls#First", "sub/book.xls#Second"]
    assert [card.name for card in cards] == ["book.xls / First", "book.xls / Second"]
    assert [card.row_count for card in cards] == [3, 1]


def test_a_workbook_with_only_empty_sheets_is_listed_as_not_read(tmp_path: Path):
    path = tmp_path / "blank.xls"
    book = xlwt.Workbook()
    book.add_sheet("One")
    book.add_sheet("Two")
    book.save(str(path))

    [outcome] = read_cards(path, "blank.xls")
    assert outcome == NotRead("blank.xls", datasets.UNREADABLE, "Every sheet in it is empty.")


def test_headers_without_rows(tmp_path: Path):
    # A file whose schema holds its names is read with no rows; a CSV's only row could be data.
    pl.DataFrame({"a": [], "b": []}, schema={"a": pl.String, "b": pl.Int64}).write_parquet(
        tmp_path / "empty.parquet"
    )
    [card] = read_cards(tmp_path / "empty.parquet", "empty.parquet")
    assert card.row_count == 0
    assert [column.type for column in card.columns] == ["empty", "empty"]
    (tmp_path / "empty.csv").write_text("a,b\n", encoding="utf-8")
    [unsure] = read_cards(tmp_path / "empty.csv", "empty.csv")
    # It is left for the person to settle, and held back when nobody can be asked.
    assert isinstance(unsure, Unsure)
    assert unsure.held.reason == "header"
    # Said to have no column names, its only row is a row of data.
    card = unsure.take(Header(None))
    assert (card.row_count, [column.name for column in card.columns]) == (
        1,
        ["column_1", "column_2"],
    )


def test_large_file_is_profiled_from_a_sample_but_counted_in_full(tmp_path, monkeypatch):
    monkeypatch.setattr(datasets, "PROFILE_ROW_LIMIT", 50)
    frame = pl.DataFrame({"n": range(175), "label": [f"row {i}" for i in range(175)]})
    frame.write_csv(tmp_path / "big.csv")
    frame.write_parquet(tmp_path / "big.parquet")
    frame.write_excel(tmp_path / "big.xlsx")
    frame.to_pandas().to_stata(tmp_path / "big.dta", write_index=False)
    for card in cards_in(tmp_path):
        assert card.row_count == 175, card.format
        assert card.profiled_rows == 50, card.format


def test_csv_with_uneven_rows_and_odd_bytes(tmp_path: Path):
    (tmp_path / "messy.csv").write_bytes(b"a,b\n1,caf\xe9\n2,x,extra\n3\n")
    [card] = read_cards(tmp_path / "messy.csv", "messy.csv")
    assert [column.name for column in card.columns] == ["a", "b"]
    assert card.row_count == 3


def test_find_files_lists_everything_that_is_not_a_dataset(tmp_path: Path):
    sample_frame().write_csv(tmp_path / "keep.csv")
    (tmp_path / "notes.txt").write_text("hello", encoding="utf-8")
    (tmp_path / "~$keep.xlsx").write_text("lock", encoding="utf-8")
    (tmp_path / ".hidden.csv").write_text("a\n1\n", encoding="utf-8")
    for folder in (".git", "node_modules", "nested", "nested/__pycache__"):
        (tmp_path / folder).mkdir()
        (tmp_path / folder / "inner.CSV").write_text("a\n1\n", encoding="utf-8")
    found = find_files(tmp_path)
    assert [file.relative_to(tmp_path).as_posix() for file in found.files] == [
        "keep.csv",
        "nested/inner.CSV",
    ]
    # Every folder and file that was not read is named, so nothing is left out quietly,
    # not even a hidden file or the lock file of a workbook open in Excel.
    assert [(item.path, item.reason) for item in found.not_read] == [
        (".git", "folder"),
        (".hidden.csv", "hidden"),
        ("nested/__pycache__", "folder"),
        ("node_modules", "folder"),
        ("notes.txt", "format"),
        ("~$keep.xlsx", "locked"),
    ]
    details = {item.path: item.detail for item in found.not_read}
    assert details[".hidden.csv"] == "Hidden files are never read."
    assert "open in Excel" in details["~$keep.xlsx"]
    assert "Close it in Excel, then start crosswalk again." in details["~$keep.xlsx"]


def test_the_lock_file_of_another_office_document_says_to_close_it(tmp_path: Path):
    (tmp_path / "~$notes.docx").write_text("lock", encoding="utf-8")
    [item] = find_files(tmp_path).not_read
    assert (item.reason, item.detail) == (
        "locked",
        "Office keeps this lock file while a document is open. Close the document, then "
        "start crosswalk again.",
    )


def test_folders_named_env_and_venv_are_read(tmp_path: Path):
    # A folder of environmental data can be called env.
    for folder in ("env", "venv"):
        (tmp_path / folder).mkdir()
        (tmp_path / folder / "rain.csv").write_text("a\n1\n", encoding="utf-8")
    found = find_files(tmp_path)
    assert [file.relative_to(tmp_path).as_posix() for file in found.files] == [
        "env/rain.csv",
        "venv/rain.csv",
    ]
    assert found.not_read == []


def test_crosswalks_own_folder_is_never_scanned_or_listed(tmp_path: Path):
    Workspace(tmp_path).ensure()
    (tmp_path / "crosswalk" / "panel" / "runs" / "2026-11-27-140205").mkdir(parents=True)
    (tmp_path / "crosswalk" / "panel" / "runs" / "2026-11-27-140205" / "output.csv").write_text(
        "a\n1\n", encoding="utf-8"
    )
    (tmp_path / "keep.csv").write_text("a\n1\n", encoding="utf-8")
    found = find_files(tmp_path)
    assert [file.name for file in found.files] == ["keep.csv"]
    assert found.not_read == []


def test_a_folder_named_crosswalk_that_is_not_crosswalks_is_read_like_any_other(tmp_path: Path):
    # Deeper down, and at the top without the marker, it is the person's own data.
    for folder in ("crosswalk", "studies/crosswalk", "crosswalk_out"):
        (tmp_path / folder).mkdir(parents=True)
        (tmp_path / folder / "rows.csv").write_text("a\n1\n", encoding="utf-8")
    found = find_files(tmp_path)
    assert [file.relative_to(tmp_path).as_posix() for file in found.files] == [
        "crosswalk/rows.csv",
        "crosswalk_out/rows.csv",
        "studies/crosswalk/rows.csv",
    ]


def test_linked_folders_are_named_and_only_entered_when_asked(tmp_path: Path):
    inside = tmp_path / "inside"
    (inside / "real").mkdir(parents=True)
    (inside / "real" / "far.csv").write_text("a\n1\n", encoding="utf-8")
    (inside / "alias").symlink_to(inside / "real", target_is_directory=True)

    found = find_files(inside)
    assert [file.relative_to(inside).as_posix() for file in found.files] == ["real/far.csv"]
    assert [(item.path, item.reason) for item in found.not_read] == [("alias", "link")]

    # Followed, the link leads to a folder that is read already, so it is not read twice.
    followed = find_files(inside, follow_links=True)
    assert [file.relative_to(inside).as_posix() for file in followed.files] == ["real/far.csv"]
    assert [(item.path, item.reason) for item in followed.not_read] == [("alias", "link")]
    assert "already" in followed.not_read[0].detail


def test_linked_files_are_named_and_only_read_when_asked(tmp_path: Path):
    (tmp_path / "data").mkdir()
    (tmp_path / "data" / "far.csv").write_text("a\n1\n", encoding="utf-8")
    (tmp_path / "data" / "notes.txt").write_text("hello", encoding="utf-8")
    (tmp_path / "linked.csv").symlink_to(tmp_path / "data" / "far.csv")
    (tmp_path / "notes.txt").symlink_to(tmp_path / "data" / "notes.txt")

    found = find_files(tmp_path)
    assert [file.name for file in found.files] == ["far.csv"]
    # A link to a file Crosswalk does not read is named for its type, not for being a link.
    assert [(item.path, item.reason) for item in found.not_read] == [
        ("data/notes.txt", "format"),
        ("linked.csv", "link"),
        ("notes.txt", "format"),
    ]

    followed = find_files(tmp_path, follow_links=True)
    assert [file.relative_to(tmp_path).as_posix() for file in followed.files] == [
        "data/far.csv",
        "linked.csv",
    ]


def test_a_followed_link_inside_the_folder_is_read(tmp_path: Path):
    inside = tmp_path / "inside"
    (inside / ".hidden").mkdir(parents=True)
    (inside / ".hidden" / "far.csv").write_text("a\n1\n", encoding="utf-8")
    (inside / "shown").symlink_to(inside / ".hidden", target_is_directory=True)
    (inside / "near.csv").symlink_to(inside / ".hidden" / "far.csv")

    followed = find_files(inside, follow_links=True)
    assert [file.relative_to(inside).as_posix() for file in followed.files] == [
        "near.csv",
        "shown/far.csv",
    ]


def test_links_that_lead_outside_the_folder_are_never_read(tmp_path: Path):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "far.csv").write_text("a\n1\n", encoding="utf-8")
    inside = tmp_path / "inside"
    inside.mkdir()
    (inside / "near.csv").write_text("a\n1\n", encoding="utf-8")
    (inside / "linked.csv").symlink_to(outside / "far.csv")
    (inside / "linked").symlink_to(outside, target_is_directory=True)

    # A run reads only files inside the folder, so a card for one outside could never run.
    followed = find_files(inside, follow_links=True)
    assert [file.name for file in followed.files] == ["near.csv"]
    assert [(item.path, item.reason) for item in followed.not_read] == [
        ("linked", "link"),
        ("linked.csv", "link"),
    ]
    assert all("outside this folder" in item.detail for item in followed.not_read)


def test_a_link_back_up_the_folder_does_not_loop(tmp_path: Path):
    (tmp_path / "sub").mkdir()
    (tmp_path / "sub" / "a.csv").write_text("a\n1\n", encoding="utf-8")
    (tmp_path / "sub" / "up").symlink_to("..", target_is_directory=True)

    followed = find_files(tmp_path, follow_links=True)
    assert [file.relative_to(tmp_path).as_posix() for file in followed.files] == ["sub/a.csv"]
    assert [(item.path, item.reason) for item in followed.not_read] == [("sub/up", "link")]


def test_a_folder_that_cannot_be_listed_is_reported(tmp_path: Path):
    (tmp_path / "locked").mkdir()
    (tmp_path / "locked" / "a.csv").write_text("a\n1\n", encoding="utf-8")
    (tmp_path / "open.csv").write_text("a\n1\n", encoding="utf-8")
    (tmp_path / "locked").chmod(0)
    try:
        found = find_files(tmp_path)
    finally:
        (tmp_path / "locked").chmod(0o755)
    assert [file.name for file in found.files] == ["open.csv"]
    assert [(item.path, item.reason) for item in found.not_read] == [("locked", "unreadable")]
    assert found.not_read[0].detail == "This folder could not be opened, so nothing in it was read."


def test_an_unreadable_file_is_reported_and_the_rest_still_read(tmp_path: Path):
    sample_frame().write_csv(tmp_path / "good.csv")
    (tmp_path / "broken.parquet").write_text("this is not parquet", encoding="utf-8")
    outcomes = dict(scan(tmp_path, find_files(tmp_path).files))
    [broken] = outcomes[tmp_path / "broken.parquet"]
    assert isinstance(broken, NotRead)
    assert broken.path == "broken.parquet"
    assert broken.reason == "unreadable"
    assert broken.detail == "It could not be opened as a Parquet file."
    # What the reader said stays on this machine.
    assert broken.local
    assert "local" not in broken.to_json()
    assert len(outcomes[tmp_path / "good.csv"]) == 1


def test_card_json_uses_the_server_field_names(data_folder: Path):
    [card] = read_cards(data_folder / "firms.csv", "firms.csv")
    body = card.to_json()
    assert set(body) == {
        "key",
        "name",
        "path",
        "sheet",
        "format",
        "rowCount",
        "profiledRows",
        "columns",
    }
    assert set(body["columns"][0]) == {
        "name",
        "type",
        "nullRate",
        "distinctCount",
        "uniqueRate",
        "shape",
    }


def test_a_file_name_with_brackets_or_a_star_is_read_as_a_name(tmp_path: Path):
    frame = sample_frame()
    frame.write_csv(tmp_path / "survey[clean]*.csv")
    frame.write_parquet(tmp_path / "survey[clean]*.parquet")
    cards = cards_in(tmp_path)
    assert [card.key for card in cards] == ["survey[clean]*.csv", "survey[clean]*.parquet"]
    assert [card.row_count for card in cards] == [3, 3]
