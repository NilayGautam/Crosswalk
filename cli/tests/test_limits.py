"""A scan is cut to what the server takes in one request, and nothing is cut quietly."""

import json

from crosswalk_cli import limits
from crosswalk_cli.datasets import DatasetCard, NotRead
from crosswalk_cli.profile import ColumnProfile

# What the server takes, read from packages/contract/src/folder.ts and the body
# limit in apps/api/src/app.ts, written here rather than taken from the code under test.
SERVER_DATASETS = 500
SERVER_NOT_READ = 5000
SERVER_PATH = 1000
SERVER_DETAIL = 500
SERVER_BODY_BYTES = 16 * 1024 * 1024


def sent_bytes(value: object) -> int:
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


def card(key: str, column_name: str = "id") -> DatasetCard:
    column = ColumnProfile(column_name, "text", 0.0, 1, 1.0, "text, 2 characters")
    return DatasetCard(key, key, key, None, "csv", 1, 1, [column])


def test_cards_past_the_most_one_folder_sends_are_reported_as_not_read():
    cards = [card(f"{number:03}.csv") for number in range(SERVER_DATASETS + 2)]
    fitted = limits.fit(cards, [])
    assert [item.key for item in fitted.cards] == [item.key for item in cards[:SERVER_DATASETS]]
    assert [(item.path, item.reason) for item in fitted.not_read] == [
        ("500.csv", "limits"),
        ("501.csv", "limits"),
    ]
    assert fitted.dropped == 0


def test_heavy_cards_stop_before_the_size_limit():
    # Each card takes more than a third of what the cards of one request may weigh.
    heavy = [
        DatasetCard(
            f"{number}.csv",
            f"{number}.csv",
            f"{number}.csv",
            None,
            "csv",
            1,
            1,
            [
                ColumnProfile(f"c{index:04}{'x' * 395}", "text", 0.0, 1, 1.0, "")
                for index in range(4800)
            ],
        )
        for number in range(4)
    ]
    fitted = limits.fit(heavy, [])
    body = {
        "datasets": [item.to_json() for item in fitted.cards],
        "notRead": [item.to_json() for item in fitted.not_read],
    }
    assert sent_bytes(body) <= SERVER_BODY_BYTES
    assert fitted.cards
    assert len(fitted.cards) + len(fitted.not_read) == 4
    assert fitted.not_read
    assert {item.reason for item in fitted.not_read} == {"limits"}


def test_the_not_read_list_is_cut_to_what_the_server_takes():
    many = [NotRead(f"{number:05}.txt", "format", "x") for number in range(SERVER_NOT_READ + 3)]
    long = NotRead("deep/" * 300 + "file.txt", "format", "y" * 900)
    fitted = limits.fit([], [long, *many])
    assert len(fitted.not_read) == SERVER_NOT_READ
    assert fitted.dropped == 4
    first = fitted.not_read[0]
    assert len(first.path) == SERVER_PATH
    assert first.path.startswith("deep/deep/")
    assert first.path.endswith("...")
    assert len(first.detail) == SERVER_DETAIL
    assert first.detail.startswith("yyy")
    assert sent_bytes([item.to_json() for item in fitted.not_read]) <= SERVER_BODY_BYTES


def utf16(text: str) -> int:
    """How the server counts the length of text: in UTF-16 code units, as JavaScript does."""
    return len(text.encode("utf-16-le")) // 2


def test_text_is_cut_by_utf16_units_without_splitting_a_character():
    # Each of these takes two UTF-16 units, so 400 of them are 800 units.
    cut = limits.shorten("\U0001f600" * 400, SERVER_DETAIL)
    assert utf16(cut) <= SERVER_DETAIL
    assert cut == "\U0001f600" * 248 + "..."
    odd = limits.shorten("a" + "\U0001f600" * 400, SERVER_DETAIL)
    assert odd == "a" + "\U0001f600" * 248 + "..."
    assert limits.shorten("\U0001f600" * 250, SERVER_DETAIL) == "\U0001f600" * 250
