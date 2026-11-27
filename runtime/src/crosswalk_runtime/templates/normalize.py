"""Clean a key before it is compared: trim, strip punctuation, change case, pad with zeros."""

from __future__ import annotations

import polars as pl

from crosswalk_runtime.plan import Normalize

# Everything that is not a letter or a digit, in any script.
_PUNCTUATION = r"[^\p{L}\p{N}]"


def normalize(key: pl.Expr, settings: Normalize) -> pl.Expr:
    """The key cleaned in the order PLAN.md gives.

    Padding adds zeros on the left up to the width and never shortens a key.
    """
    if settings.trim:
        key = key.str.strip_chars()
    if settings.strip_punctuation:
        key = key.str.replace_all(_PUNCTUATION, "")
    if settings.case == "upper":
        key = key.str.to_uppercase()
    elif settings.case == "lower":
        key = key.str.to_lowercase()
    # A key with nothing left is blank, before padding could turn it into zeros.
    key = pl.when(key != "").then(key)
    if settings.pad_zeros_to is not None:
        key = key.str.pad_start(settings.pad_zeros_to, "0")
    return key
