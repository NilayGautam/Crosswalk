"""A scan is cut to what the server takes in one request, and nothing is cut quietly."""

import json

from crosswalk_cli import limits
from crosswalk_cli.datasets import DatasetCard, NotRead
from crosswalk_cli.profile import ColumnProfile


def card(key: str, column_name: str = "id") -> DatasetCard:
    column = ColumnProfile(column_name, "text", 0.0, 1, 1.0, "text, 2 characters")
    return DatasetCard(key, key, key, None, "csv", 1, 1, [column])


def test_cards_past_the_most_one_folder_sends_are_reported_as_not_read():
    cards = [card(f"{number:03}.csv") for number in range(limits.MAX_DATASETS_PER_REQUEST + 2)]
    fitted = limits.fit(cards, [])
    assert [item.key for item in fitted.cards] == [item.key for item in cards[:500]]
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
    size = sum(limits.card_bytes(item.to_json()) for item in fitted.cards)
    assert size <= limits.MAX_CARD_BYTES
    assert len(fitted.cards) + len(fitted.not_read) == 4
    assert fitted.not_read
    assert {item.reason for item in fitted.not_read} == {"limits"}


def test_the_not_read_list_is_cut_to_what_the_server_takes():
    many = [NotRead(f"{number:05}.txt", "format", "x") for number in range(limits.MAX_NOT_READ + 3)]
    long = NotRead("deep/" * 300 + "file.txt", "format", "y" * 900)
    fitted = limits.fit([], [long, *many])
    assert len(fitted.not_read) == limits.MAX_NOT_READ
    assert fitted.dropped == 4
    first = fitted.not_read[0]
    assert len(first.path) == limits.MAX_NOT_READ_PATH_LENGTH
    assert first.path.endswith("...")
    assert len(first.detail) == limits.MAX_NOT_READ_DETAIL_LENGTH
    body = json.dumps([item.to_json() for item in fitted.not_read])
    assert len(body) <= limits.MAX_NOT_READ_BYTES
