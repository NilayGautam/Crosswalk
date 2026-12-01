"""Close names: the far names most like a near name, for a name match's fuzzy step.

How alike two names are is the Sorensen-Dice coefficient of their sets of
three-letter pieces: each name, padded with a space at each end, is cut into
every run of three characters, and the similarity is twice the pieces the two
share over the pieces they have between them, from 0 (none shared) to 1 (the
same pieces). "ACME HOLDINGS" and "ACME HOLDING" are 0.88 alike.

Why this measure:
- An edit distance or Jaro-Winkler would have to compare every pair of names
  it is asked about, which is too slow for tens of thousands of names.
- It is a set measure, so an inverted index of pieces can block the search
  exactly. With the pieces of every name put in one order, rarest first, two
  names at least `floor` alike must share a piece among the first few of
  each (prefix filtering), and their sizes must be close enough (the size
  filter). Only far names that pass both are scored, so the search never
  compares all pairs, and it finds exactly the names that comparing all
  pairs would.
- The score is a ratio of whole numbers, so the same two names always score
  the same, and two scores are equal exactly when their ratios are.
- It is symmetric, ignores word order only as far as pieces do, and forgives
  a typo in a long name more than in a short one, which is the cautious way
  round for a step that can make matches.

Every name here is a cell of the user's files, so nothing here leaves the machine.
"""

from __future__ import annotations

import functools
import math
from collections import Counter, defaultdict
from collections.abc import Iterable

# Names less alike than this are never candidates, unless a match is asked for at less.
FLOOR = 0.6
# How far below an exact bound a float may fall and still count as reaching it.
_SLACK = 1e-9


# The lexical stage compares each far name with many near names, so a name's
# pieces are kept rather than rebuilt for every pair.
@functools.lru_cache(maxsize=1 << 17)
def pieces(name: str) -> frozenset[str]:
    """The three-letter pieces of a name padded with a space at each end."""
    padded = f" {name} "
    return frozenset(padded[at : at + 3] for at in range(len(padded) - 2))


def similarity(a: str, b: str) -> float:
    """How alike two names are, from 0 to 1."""
    first, second = pieces(a), pieces(b)
    return 2 * len(first & second) / (len(first) + len(second))


def _least_overlap(size: int, floor: float) -> int:
    """The fewest pieces a name of `size` pieces must share with one at least `floor` alike.

    It is never less than one, so two names that share nothing are never candidates.
    """
    return max(1, math.ceil(floor * size / (2 - floor) - _SLACK))


def close_names(
    near: Iterable[str], far: Iterable[str], floor: float
) -> dict[str, list[tuple[str, float]]]:
    """For each near name, every far name at least `floor` alike, the closest first.

    Names that score the same are in the order of their text, so the same
    names always give the same list, in whatever order they were given.
    Names are compared as given; cleaning them is the caller's.
    """
    far_names = sorted(set(far))
    near_names = sorted(set(near))
    far_pieces = [pieces(name) for name in far_names]
    seen = Counter(piece for found in far_pieces for piece in found)
    # One order for every name's pieces: the rarest among the far names first, then by text.
    # A piece no far name has comes first, as it can never be shared.

    def ordered(found: frozenset[str]) -> list[str]:
        return sorted(found, key=lambda piece: (seen.get(piece, 0), piece))

    index: dict[str, list[int]] = defaultdict(list)
    for at, found in enumerate(far_pieces):
        size = len(found)
        for piece in ordered(found)[: size - _least_overlap(size, floor) + 1]:
            index[piece].append(at)
    sizes = [len(found) for found in far_pieces]
    closest: dict[str, list[tuple[str, float]]] = {}
    for name in near_names:
        found = pieces(name)
        size = len(found)
        smallest = floor * size / (2 - floor) - _SLACK
        largest = math.inf if floor <= 0 else (2 - floor) * size / floor + _SLACK
        tried: set[int] = set()
        scored: list[tuple[str, float]] = []
        for piece in ordered(found)[: size - _least_overlap(size, floor) + 1]:
            for at in index.get(piece, ()):
                if at in tried:
                    continue
                tried.add(at)
                other = sizes[at]
                if other < smallest or other > largest:
                    continue
                shared = len(found & far_pieces[at])
                score = 2 * shared / (size + other)
                if shared and score >= floor:
                    scored.append((far_names[at], score))
        scored.sort(key=lambda item: (-item[1], item[0]))
        closest[name] = scored
    return closest


def shown(score: float) -> str:
    """A score as the person reads it, two decimals, never rounded up past a threshold."""
    return f"{math.floor(score * 100 + _SLACK) / 100:.2f}"


def candidates_found(count: int) -> str:
    """The reason for a row whose candidates wait for an AI step."""
    return f"{count} candidate{'' if count == 1 else 's'} found for the AI step"
