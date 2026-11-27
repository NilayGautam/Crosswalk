"""What the server accepts, as written in packages/contract/src/index.ts and folder.ts.

A card outside these limits is left out and reported as not read, so it never
makes the server refuse the scan it is part of.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, replace

from crosswalk_cli.datasets import LIMITS, DatasetCard, NotRead

MAX_DATASETS_PER_REQUEST = 500
# The server refuses a body over 16 MB. The cards and the not-read list each
# stay well under half of that, which leaves room for the difference between
# how they are measured here and how they are encoded.
MAX_CARD_BYTES = 6 * 1024 * 1024
MAX_NOT_READ_BYTES = 2 * 1024 * 1024
MAX_NOT_READ = 5000
MAX_NOT_READ_PATH_LENGTH = 1000
MAX_NOT_READ_DETAIL_LENGTH = 500
MAX_COLUMNS = 5000
MAX_KEY_LENGTH = 1000
MAX_PATH_LENGTH = 1000
MAX_NAME_LENGTH = 500
MAX_SHEET_LENGTH = 500
MAX_COLUMN_NAME_LENGTH = 500
MAX_ROW_COUNT = 2_147_483_647


def length(text: str) -> int:
    """Length the way the server counts it, in UTF-16 code units."""
    return len(text.encode("utf-16-le")) // 2


def shorten(text: str, limit: int) -> str:
    """Text cut to the server's limit, ending in an ellipsis when it was cut.

    The limit counts UTF-16 code units, as the server does. A character that
    takes two units is never split: half of one is dropped whole.
    """
    if length(text) <= limit:
        return text
    kept = text.encode("utf-16-le")[: (limit - 3) * 2].decode("utf-16-le", errors="ignore")
    return f"{kept}..."


def card_bytes(card: dict) -> int:
    """An upper bound on the bytes this card takes in a request."""
    return len(json.dumps(card))


def problem(card: dict) -> str | None:
    """Why the server would refuse this card, or None when it would not."""
    columns = card["columns"]
    names = [card["key"], card["name"], card["path"], card["sheet"] or ""]
    names += [column["name"] for column in columns]
    if any("\x00" in name for name in names):
        return (
            "A name in it holds a character that cannot be stored, "
            "so the file may be saved as UTF-16 rather than UTF-8."
        )
    if card["rowCount"] > MAX_ROW_COUNT:
        return f"It has more than {MAX_ROW_COUNT:,} rows."
    if len(columns) > MAX_COLUMNS:
        return f"It has {len(columns):,} columns, and the most Crosswalk takes is {MAX_COLUMNS:,}."
    if any(length(column["name"]) > MAX_COLUMN_NAME_LENGTH for column in columns):
        return (
            f"A column name is longer than {MAX_COLUMN_NAME_LENGTH} characters, "
            "so its first line may not be a header."
        )
    if length(card["key"]) > MAX_KEY_LENGTH or length(card["path"]) > MAX_PATH_LENGTH:
        return f"Its path is longer than {MAX_PATH_LENGTH:,} characters."
    if length(card["name"]) > MAX_NAME_LENGTH:
        return f"Its name is longer than {MAX_NAME_LENGTH} characters."
    if card["sheet"] is not None and length(card["sheet"]) > MAX_SHEET_LENGTH:
        return f"Its sheet name is longer than {MAX_SHEET_LENGTH} characters."
    if card_bytes(card) > MAX_CARD_BYTES:
        return "Its column names are too long to send together."
    return None


@dataclass(frozen=True)
class Fitted:
    """The scan cut to what one request can carry."""

    cards: list[DatasetCard]
    not_read: list[NotRead]
    # Not-read entries left out of the request. They are still printed.
    dropped: int


def fit(cards: list[DatasetCard], not_read: list[NotRead]) -> Fitted:
    """Keep the cards the server takes, in order, and report the rest as not read."""
    kept: list[DatasetCard] = []
    refused: list[NotRead] = []
    size = 0
    for card in cards:
        body = card.to_json()
        reason = problem(body)
        if reason is None and len(kept) == MAX_DATASETS_PER_REQUEST:
            reason = f"Crosswalk takes at most {MAX_DATASETS_PER_REQUEST} datasets from one folder."
        if reason is None and size + card_bytes(body) > MAX_CARD_BYTES:
            reason = "The datasets before it already fill what Crosswalk takes from one folder."
        if reason is None:
            kept.append(card)
            size += card_bytes(body)
        else:
            refused.append(NotRead(card.label, LIMITS, reason))

    entries: list[NotRead] = []
    weight = 0
    everything = [*not_read, *refused]
    for item in everything:
        entry = replace(
            item,
            path=shorten(item.path, MAX_NOT_READ_PATH_LENGTH),
            detail=shorten(item.detail, MAX_NOT_READ_DETAIL_LENGTH),
        )
        weight += len(json.dumps(entry.to_json()))
        if len(entries) == MAX_NOT_READ or weight > MAX_NOT_READ_BYTES:
            break
        entries.append(entry)
    return Fitted(kept, entries, len(everything) - len(entries))
