"""The lexical matching stage: how alike two names are, word by word, and which names to compare.

It takes the place of the one close-name score (templates/fuzzy.py) for a name
match whose close-name step says `lexical`. It has five parts:

1. Standardize. Accents and other scripts are folded to plain letters, a
   person's "Last, First" is read as First Last, and words that carry no
   identity for the kind of name are set aside or marked weak: legal forms
   and abbreviations for companies, salts and doses for drugs, words such as
   County for places, titles and Jr. for people.
2. Find candidates. Far names that share one of the near name's rarest words,
   or its nickname, or that its acronym spells, or that today's score finds at
   least 0.6 alike.
3. Score. Words are paired one to one in any order; each pair earns credit,
   1 for the same word and a scorer's weight for an accent, a nickname, an
   initial or a typo, and each word counts by how rare it is among the far
   names. The share of credit both ways is combined as a harmonic mean.
4. Vetoes. Two names are never alike when their numbers, their Jr. and Sr.,
   or their North and South differ.
5. Clear winner, in match.py: a match only at the similarity asked for, and
   clearly ahead of the next name.

The score is never below today's score (`fuzzy.similarity` on the names the
step compares) unless a veto fires, so the stage only adds to what today's
step finds.

Nothing here learns from the data except how rare each word is among the far
names, and nothing is random: the same names give the same scores in any
order. Every name is a cell of the user's files, so nothing here leaves the
machine.
"""

from __future__ import annotations

import csv
import math
import re
import unicodedata
from collections import Counter, defaultdict
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, replace
from functools import cache
from itertools import pairwise
from pathlib import Path
from typing import Any

from anyascii import anyascii
from rapidfuzz.distance import OSA

from crosswalk_runtime.templates.fuzzy import overlap, pieces

SCORERS = ("accents", "wordOrder", "initials", "nicknames", "typos")

# A typo of two letters, allowed only in long words, earns this much less than
# one of one letter.
_SECOND_TYPO = 0.04
# How far ahead of the next name the closest must be to match on its own:
# this much in score, or this much in today's score when the scores are close.
MARGIN = 0.04
SPELLING_MARGIN = 0.1
# An acronym is offered to the AI with this score at most, never enough to match.
ACRONYM_SCORE = 0.7
# A far word shared by more than this share of far names is too common to find
# candidates by, unless it is the near name's rarest word.
COMMON_SHARE = 0.02
COMMON_LEAST = 50
# The credit for a first name missing on one side, or replaced by a middle name.
MISSING_FIRST = 0.8
MIDDLE_FOR_FIRST = 0.8
MIDDLE_CONFLICT = 0.05
# Weak words, such as "of", count this much of a word of the same rarity.
WEAK_SHARE = 0.1

ABBREVIATIONS = {
    "ST": "SAINT",
    "STE": "SAINTE",
    "MT": "MOUNT",
    "FT": "FORT",
    "UNIV": "UNIVERSITY",
    "DEPT": "DEPARTMENT",
    "INTL": "INTERNATIONAL",
    "NATL": "NATIONAL",
    "ASSN": "ASSOCIATION",
    "ASSOC": "ASSOCIATION",
    "CTR": "CENTER",
    "CENTRE": "CENTER",
    "INST": "INSTITUTE",
    "HOSP": "HOSPITAL",
    "MFG": "MANUFACTURING",
    "BROS": "BROTHERS",
    "SVCS": "SERVICES",
    "SVC": "SERVICE",
    "GOVT": "GOVERNMENT",
    "US": "UNITED STATES",
    "USA": "UNITED STATES",
    "UK": "UNITED KINGDOM",
    "AMER": "AMERICAN",
    "COLL": "COLLEGE",
    "TECH": "TECHNOLOGY",
    "TECHNOLOGIES": "TECHNOLOGY",
    "SYS": "SYSTEMS",
    "LABS": "LABORATORIES",
    "LAB": "LABORATORY",
    "PHARMA": "PHARMACEUTICALS",
    "PHARMACEUTICAL": "PHARMACEUTICALS",
    "COMMN": "COMMISSION",
    "ADMIN": "ADMINISTRATION",
    "MGMT": "MANAGEMENT",
    "INVT": "INVESTMENT",
    "FINL": "FINANCIAL",
    "BK": "BANK",
    "N": "NORTH",
    "S": "SOUTH",
    "E": "EAST",
    "W": "WEST",
}
# A single letter is read as a direction only in a place's name; elsewhere it is an initial.
PLACE_ONLY = frozenset({"N", "S", "E", "W"})
WEAK = frozenset(
    {
        "THE", "OF", "AND", "FOR", "AT", "IN", "ON", "DE", "DEL", "LA", "LE", "LES", "DES",
        "DU", "DI", "DA", "Y", "ET", "A", "AN", "TO",
    }
)  # fmt: skip
LEGAL_FORMS = frozenset(
    {
        "INC", "INCORPORATED", "CORP", "CORPORATION", "CO", "COMPANY", "LTD", "LIMITED",
        "LLC", "LLP", "LP", "PLC", "SA", "AG", "SE", "NV", "BV", "SPA", "AB", "ASA", "AS",
        "OYJ", "GMBH", "KK", "BHD", "TBK", "PT", "LTDA", "SRL", "SARL", "KGAA", "PJSC",
        "OJSC", "JSC", "NL", "PTY", "SAS", "SCA", "SPOLKA", "AKCYJNA", "AKTIENGESELLSCHAFT",
        "AKTIEBOLAG", "AKTIEBOLAGET", "AKTIESELSKAB", "AKSJESELSKAP", "OSAKEYHTIO",
        "SOCIETE", "ANONYME", "SOCIEDAD", "ANONIMA", "BERHAD", "KABUSHIKI", "KAISHA",
        "NAAMLOZE", "VENNOOTSCHAP", "CV", "SAB", "PCL", "OOO", "PAO", "AO", "ZAO", "OAO",
        "SPZOO", "ZOO", "KFT", "ZRT", "NYRT", "RT", "DD", "DOO", "AD", "EAD", "SL", "ULC",
        "PTE", "PVT", "PRIVATE", "SDN", "GK", "YK", "OY", "APS", "KG", "OHG", "EG", "SRO",
        "SAU", "SAPI", "SCS", "SNC", "LIMITADA", "COOP", "COOPERATIVE", "PLLC", "PC",
    }
)  # fmt: skip
ORGANIZATION_WEAK = frozenset(
    {"GROUP", "HOLDINGS", "HOLDING", "THE", "COMPANIES", "ENTERPRISES", "INDUSTRIES"}
)
PLACE_WEAK = frozenset(
    {
        "COUNTY", "PARISH", "BOROUGH", "CITY", "MUNICIPIO", "MUNICIPALITY", "CENSUS",
        "AREA", "TOWNSHIP", "TOWN", "VILLAGE", "REPUBLIC", "STATE", "STATES", "KINGDOM",
        "OF", "PEOPLES", "DEMOCRATIC", "FEDERAL", "ISLAMIC", "PLURINATIONAL", "BOLIVARIAN",
        "ARAB", "SAR", "REP", "SHI", "KEN", "GUN", "PROVINCE",
    }
)  # fmt: skip
SALTS = frozenset(
    {
        "HYDROCHLORIDE", "HCL", "HYDROBROMIDE", "HBR", "SODIUM", "POTASSIUM", "CALCIUM",
        "MAGNESIUM", "MALEATE", "MESYLATE", "BESYLATE", "SUCCINATE", "TARTRATE",
        "BITARTRATE", "CITRATE", "FUMARATE", "ACETATE", "SULFATE", "BISULFATE", "PHOSPHATE",
        "BROMIDE", "CHLORIDE", "DIHYDRATE", "MONOHYDRATE", "TRIHYDRATE", "HEMIHYDRATE",
        "ANHYDROUS", "MESILATE", "TOSYLATE", "LACTATE", "GLUCONATE", "NITRATE", "OXALATE",
        "PAMOATE", "STEARATE", "VALERATE", "PROPIONATE", "DIPROPIONATE", "FUROATE",
        "XINAFOATE", "HYCLATE", "DISODIUM", "MONOSODIUM", "TROMETHAMINE", "MEGLUMINE",
        "ESTOLATE", "ETHYLSUCCINATE", "DIHYDROCHLORIDE", "SALICYLATE", "BENZOATE",
        "ASPARTATE", "ARGININE", "LYSINE", "ERBUMINE", "MALATE", "SULFOSALICYLATE",
        "DIMESYLATE", "HYDROXIDE", "CARBONATE", "OXIDE", "BICARBONATE", "IODIDE",
        "FLUORIDE", "MONONITRATE", "DINITRATE", "PENTAHYDRATE", "SESQUIHYDRATE",
    }
)  # fmt: skip
DOSES = frozenset(
    {
        "ORAL", "TABLET", "TABLETS", "CAPSULE", "CAPSULES", "SOLUTION", "INJECTION",
        "INJECTABLE", "SUSPENSION", "TOPICAL", "CREAM", "OINTMENT", "GEL", "PATCH", "SPRAY",
        "NASAL", "OPHTHALMIC", "EXTENDED", "DELAYED", "RELEASE", "CHEWABLE",
        "DISINTEGRATING", "FILM", "COATED", "POWDER", "INHALATION", "AEROSOL", "PREFILLED",
        "SYRINGE", "AUTO", "INJECTOR", "PEN", "KIT", "VIAL", "LOTION", "SHAMPOO", "FOAM",
        "SUPPOSITORY", "RECTAL", "VAGINAL", "TRANSDERMAL", "SUBLINGUAL", "BUCCAL", "OTIC",
        "INTRAVENOUS", "INTRAMUSCULAR", "SUBCUTANEOUS", "FOR", "PACK", "DOSE", "METERED",
        "LIQUID", "DROPS", "ELIXIR", "SYRUP", "GRANULES", "PELLET", "IMPLANT", "INSERT",
        "MG", "ML", "MCG", "UNT", "HR", "ACTUAT", "MEQ", "PER", "PRODUCT", "IN",
    }
)  # fmt: skip
TITLES = frozenset(
    {
        "MR", "MRS", "MS", "MISS", "DR", "HON", "HONORABLE", "REP", "SEN", "SENATOR",
        "REPRESENTATIVE", "PROF", "REV", "GOV", "JUDGE", "SIR", "DAME", "MD", "PHD", "ESQ",
    }
)  # fmt: skip
# Words that tell two otherwise alike names apart, so they never earn typo credit
# and two names with different ones are never alike.
CONTRASTS = frozenset(
    {
        "NORTH", "SOUTH", "EAST", "WEST", "NORTHERN", "SOUTHERN", "EASTERN", "WESTERN",
        "NORTHEAST", "NORTHWEST", "SOUTHEAST", "SOUTHWEST", "NORTHEASTERN", "NORTHWESTERN",
        "SOUTHEASTERN", "SOUTHWESTERN", "CENTRAL", "UPPER", "LOWER", "NEW", "OLD",
        "GREATER", "MIDDLE", "INNER", "OUTER",
    }
)  # fmt: skip
GENERATIONS = {
    "JR": "JR",
    "JUNIOR": "JR",
    "SR": "SR",
    "SENIOR": "SR",
    "II": "II",
    "III": "III",
    "IV": "IV",
    "V": "V",
    "2ND": "II",
    "3RD": "III",
}

# The signals a score can rest on, in the words a reason uses, in the order it lists them.
SIGNAL_WORDS = {
    "same": "the same words after standardizing",
    "spacing": "the same letters spaced differently",
    "accents": "accents",
    "wordOrder": "word order",
    "nickname": "a nickname",
    "initial": "an initial",
    "typo": "a typo",
    "middle": "a middle name for the first",
    "noFirst": "a missing first name",
    "acronym": "an acronym",
    "spelling": "spelling",
}

_NICKNAMES = Path(__file__).parent / "data" / "nicknames.csv"
_DOTTED = re.compile(r"\b(?:[A-Za-z]\.)+[A-Za-z]\b\.?|\b(?:[A-Za-z]\.){2,}")
_SLASHED = re.compile(r"\b([A-Za-z])/([A-Za-z])\b")
_ROMAN = re.compile(r"[IVX]+")
_REPEATS = re.compile(r"(.)\1+")


@cache
def nicknames() -> Mapping[str, frozenset[str]]:
    """Each given name in upper case and the names it is a nickname of or has, itself included."""
    groups: dict[str, set[str]] = defaultdict(set)
    with _NICKNAMES.open(encoding="utf-8", newline="") as found:
        for row in csv.DictReader(found):
            first, second = row["name1"].upper(), row["name2"].upper()
            groups[first].update((first, second))
            groups[second].update((first, second))
    return {name: frozenset(alike) for name, alike in groups.items()}


@dataclass(frozen=True)
class Scorer:
    on: bool
    weight: float


@dataclass(frozen=True)
class Settings:
    """A plan's lexical settings: the kind of names, and each scorer's switch and weight."""

    kind: str
    accents: Scorer
    wordOrder: Scorer
    initials: Scorer
    nicknames: Scorer
    typos: Scorer

    @staticmethod
    def read(lexical: Mapping[str, Any]) -> Settings:
        scorers = lexical["scorers"]
        return Settings(
            kind=str(lexical["kind"]),
            **{
                name: Scorer(bool(scorers[name]["on"]), float(scorers[name]["weight"]))
                for name in SCORERS
            },
        )


@dataclass(frozen=True)
class Word:
    """A word of a name: its text after folding, and as written before folding."""

    text: str
    written: str


@dataclass(frozen=True)
class Name:
    """A name standardized for its kind.

    `words` are its words in order, weak ones included; `joined` its strong
    words joined by a space, which today's score compares for a spelling
    floor; `initials` the first letters of its words, legal forms included,
    for acronyms. A person's name also has its surname and given names, and
    whether it was written "Last, First".
    """

    words: tuple[Word, ...]
    weak: frozenset[str]
    joined: str
    numbers: frozenset[str]
    contrasts: frozenset[str]
    initials: frozenset[str]
    generation: str | None = None
    surname: tuple[Word, ...] = ()
    given: tuple[Word, ...] = ()
    lastFirst: bool = False

    @property
    def texts(self) -> tuple[str, ...]:
        return tuple(word.text for word in self.words)


def _fold(text: str, accents: bool) -> str:
    """A word in plain letters: other scripts written in Latin letters and accents dropped."""
    return anyascii(text) if accents else text


def _tokens(text: str) -> list[str]:
    """The words of a text in upper case, dotted initials such as I.B.M. joined, & read as AND."""
    text = _DOTTED.sub(lambda found: found.group(0).replace(".", ""), text)
    text = _SLASHED.sub(r"\1\2", text)
    text = text.upper().replace("&", " AND ").replace("'", "").replace("\u2019", "")
    return "".join(char if char.isalnum() else " " for char in text).split()


def _words(text: str, accents: bool) -> list[Word]:
    """The words of a text, each folded on its own so it keeps how it was written."""
    words: list[Word] = []
    for written in _tokens(text):
        for folded in _tokens(_fold(written, accents)) or [written]:
            words.append(Word(folded, written))
    return words


def standardize(raw: str, settings: Settings) -> Name | None:
    """A name standardized for its kind, or None when no word is left."""
    text = unicodedata.normalize("NFKC", raw)
    accents = settings.accents.on
    kind = settings.kind
    generation: str | None = None
    surname: tuple[Word, ...] = ()
    given: tuple[Word, ...] = ()
    last_first = False
    every: list[Word]
    if kind == "people":
        parts = [_words(part, accents) for part in text.replace("-", "").split(",")]
        flat = [word for part in parts for word in part]
        generations = [GENERATIONS[word.text] for word in flat if word.text in GENERATIONS]
        generation = generations[0] if generations else None

        def plain(words: list[Word]) -> list[Word]:
            return [w for w in words if w.text not in TITLES and w.text not in GENERATIONS]

        named = [plain(part) for part in parts]
        if len(parts) >= 2 and named[0] and settings.wordOrder.on:
            last_first = True
            surname = tuple(named[0])
            given = tuple(word for part in named[1:] for word in part)
        else:
            alone = [word for part in named for word in part]
            if len(alone) >= 2:
                surname, given = (alone[-1],), tuple(alone[:-1])
            else:
                surname = tuple(alone)
        every = list(given) + list(surname)
        words = every
    else:
        every = _words(text, accents)
        words = every
        if kind == "drugs":
            kept: list[Word] = []
            for part in text.split("/"):
                for word in _words(part, accents):
                    if any(char.isdigit() for char in word.text):
                        break
                    kept.append(word)
            undosed = [word for word in kept if word.text not in DOSES]
            words = [word for word in undosed if word.text not in SALTS] or undosed or kept[:1]
        expanded: list[Word] = []
        for word in words:
            if word.text in PLACE_ONLY and kind != "places":
                expanded.append(word)
                continue
            for part in ABBREVIATIONS.get(word.text, word.text).split():
                expanded.append(Word(part, word.written if part == word.text else part))
        words = expanded
        every = list(words)
        if kind in ("organizations", "other") and len(words) > 1:
            # A legal form is dropped anywhere after the first word.
            words = words[:1] + [word for word in words[1:] if word.text not in LEGAL_FORMS]
    if not words:
        return None
    texts = [word.text for word in words]
    weak = set(WEAK)
    if kind in ("organizations", "other"):
        weak |= ORGANIZATION_WEAK
    if kind == "places":
        weak |= PLACE_WEAK
    numbers = frozenset(
        text
        for text in texts
        if any(char.isdigit() for char in text)
        or (
            kind != "people"
            and len(text) >= 2
            and _ROMAN.fullmatch(text) is not None
            and text not in LEGAL_FORMS
        )
    )
    strong = [text for text in texts if text not in weak] or texts
    initials = {
        "".join(word.text[0] for word in every if word.text not in WEAK),
        "".join(text[0] for text in texts if text not in WEAK and text not in LEGAL_FORMS),
        "".join(text[0] for text in texts),
    }
    return Name(
        words=tuple(words),
        weak=frozenset(text for text in texts if text in weak),
        joined=" ".join(strong),
        numbers=numbers,
        contrasts=frozenset(texts) & CONTRASTS,
        initials=frozenset(found for found in initials if len(found) >= 2),
        generation=generation,
        surname=surname,
        given=given,
        lastFirst=last_first,
    )


class Rarity:
    """How rare each word is among the far names, as an inverse document frequency.

    `names` gives each far name's words once, however many ways its rows write
    it, so a word counts once per far name, as the candidate search counts it.
    """

    def __init__(self, names: Iterable[set[str]]):
        counted: Counter[str] = Counter()
        total = 0
        for texts in names:
            total += 1
            counted.update(texts)
        self.counts = counted
        self.total = max(total, 1)

    def weight(self, text: str, weak: frozenset[str]) -> float:
        base = math.log((self.total + 1) / (self.counts.get(text, 0) + 1)) + 1
        return base * (WEAK_SHARE if text in weak else 1.0)

    def known(self, text: str) -> bool:
        return text in self.counts


class Scoring:
    """How alike two standardized names are, under one plan's settings and one far file."""

    def __init__(self, settings: Settings, rarity: Rarity):
        self.settings = settings
        self.rarity = rarity
        self._words: dict[tuple[str, str], tuple[float, str]] = {}
        # Each name's pieces, kept for this step only: the same far names meet
        # many near names, and a cache on the module would outlive the step.
        self._pieces: dict[str, frozenset[str]] = {}

    def spelled(self, a: str, b: str) -> float:
        """Today's score of two names, `fuzzy.similarity`, from 0 to 1."""
        return overlap(self._cut(a), self._cut(b))

    def _cut(self, name: str) -> frozenset[str]:
        found = self._pieces.get(name)
        if found is None:
            found = pieces(name)
            self._pieces[name] = found
        return found

    def word(self, a: Word, b: Word) -> tuple[float, str]:
        """The credit two words earn, 0 to 1, and the signal it rests on."""
        if a.text == b.text:
            if a.written != b.written and a.written.upper() != b.written.upper():
                return self.settings.accents.weight, "accents"
            return 1.0, "same"
        key = (a.text, b.text)
        found = self._words.get(key)
        if found is None:
            found = self._word_texts(a.text, b.text)
            self._words[key] = found
        return found

    def _word_texts(self, a: str, b: str) -> tuple[float, str]:
        settings = self.settings
        kind = settings.kind
        if settings.nicknames.on and kind == "people" and b in nicknames().get(a, ()):
            return settings.nicknames.weight, "nickname"
        if (
            settings.initials.on
            and kind in ("people", "other")
            and (len(a) == 1 or len(b) == 1)
            and a[0] == b[0]
        ):
            return settings.initials.weight, "initial"
        typo = self._typo(a, b)
        return (typo, "typo") if typo > 0 else (0.0, "")

    def _typo(self, a: str, b: str) -> float:
        """The credit two different spellings earn as one word with a typo, or 0."""
        settings = self.settings
        if (
            not settings.typos.on
            or settings.kind == "drugs"
            or a in CONTRASTS
            or b in CONTRASTS
            # Two words both spelled as some far name spells them are two words, not a typo.
            or (self.rarity.known(a) and self.rarity.known(b))
        ):
            return 0.0
        shortest = min(len(a), len(b))
        weight = settings.typos.weight
        if (
            shortest == 4
            and abs(len(a) - len(b)) == 1
            and _REPEATS.sub(r"\1", a) == _REPEATS.sub(r"\1", b)
        ):
            return weight
        if shortest >= 5 and not any(char.isdigit() for char in a + b):
            apart = OSA.distance(a, b, score_cutoff=2)
            if apart <= 1:
                return weight
            if apart == 2 and shortest >= 12:
                return max(0.0, weight - _SECOND_TYPO)
        return 0.0

    def _aligned(self, a: Name, b: Name) -> tuple[float, set[str]]:
        """The rarity-weighted share of words that agree both ways, each word paired once."""
        pairs: list[tuple[float, int, int, str]] = []
        for at, first in enumerate(a.words):
            for to, second in enumerate(b.words):
                credit, signal = self.word(first, second)
                if credit > 0:
                    pairs.append((-credit, at, to, signal))
        pairs.sort()
        near_credit: dict[int, float] = {}
        far_credit: dict[int, float] = {}
        signals: set[str] = set()
        order: list[tuple[int, int]] = []
        for credit, at, to, signal in pairs:
            if at in near_credit or to in far_credit:
                continue
            near_credit[at] = far_credit[to] = -credit
            order.append((at, to))
            if signal != "same":
                signals.add(signal)
        if not order:
            return 0.0, set()
        order.sort()
        crossed = any(later[1] < earlier[1] for earlier, later in pairwise(order))
        word_order = self.settings.wordOrder
        if crossed and not word_order.on:
            return 0.0, set()
        rarity = self.rarity
        near_weights = [rarity.weight(word.text, a.weak) for word in a.words]
        far_weights = [rarity.weight(word.text, b.weak) for word in b.words]
        near_share = sum(w * near_credit.get(at, 0) for at, w in enumerate(near_weights)) / sum(
            near_weights
        )
        far_share = sum(w * far_credit.get(to, 0) for to, w in enumerate(far_weights)) / sum(
            far_weights
        )
        if near_share + far_share == 0:
            return 0.0, set()
        score = 2 * near_share * far_share / (near_share + far_share)
        if crossed:
            score *= word_order.weight
            signals.add("wordOrder")
        return score, signals

    def _person(self, a: Name, b: Name) -> tuple[float, set[str]]:
        """A person's names: surname, then first name; a conflicting middle name costs a little."""
        if not a.surname or not b.surname:
            return self._aligned(a, b)
        settings = self.settings
        near_surname = " ".join(word.text for word in a.surname)
        far_surname = " ".join(word.text for word in b.surname)
        signals: set[str] = set()
        if near_surname.replace(" ", "") == far_surname.replace(" ", ""):
            surname = 1.0
            written = [word.written.upper() for word in a.surname]
            if written != [word.written.upper() for word in b.surname]:
                surname = settings.accents.weight
                signals.add("accents")
        elif {word.text for word in a.surname} & {word.text for word in b.surname}:
            # One side's double surname holds the other's.
            surname = settings.typos.weight if settings.typos.on else MISSING_FIRST
            signals.add("typo")
        elif (typo := self._typo(near_surname.replace(" ", ""), far_surname.replace(" ", ""))) > 0:
            # A surname earns typo credit only as any word does, so Li and Lin are two surnames.
            surname = typo
            signals.add("typo")
        else:
            return 0.0, set()
        if a.lastFirst != b.lastFirst:
            surname *= settings.wordOrder.weight
            signals.add("wordOrder")
        if not a.given or not b.given:
            signals.add("noFirst")
            return MISSING_FIRST * surname, signals
        first, signal = self.word(a.given[0], b.given[0])
        if first == 0:
            # The first name may be left out for the middle one, as in J. Danforth Quayle.
            shared = any(x.text == y.text and len(x.text) > 1 for x in a.given for y in b.given)
            if shared:
                lead_initial = len(a.given[0].text) == 1 or len(b.given[0].text) == 1
                first = (
                    settings.initials.weight
                    if lead_initial and settings.initials.on
                    else MIDDLE_FOR_FIRST
                )
                signal = "middle"
        if first == 0:
            return 0.0, set()
        if signal != "same":
            signals.add(signal)
        conflicts = 0
        for x, y in zip(a.given[1:], b.given[1:], strict=False):
            credit, middle = self.word(x, y)
            if credit == 0:
                conflicts += 1
            elif middle != "same":
                # A middle initial counts, so John A Smith rests in part on an initial.
                signals.add(middle)
        return max(0.0, surname * (0.5 + 0.5 * first) - MIDDLE_CONFLICT * conflicts), signals

    def veto(self, a: Name, b: Name) -> str | None:
        """Why two names are never alike, or None."""
        if a.numbers and b.numbers and a.numbers != b.numbers:
            return "numbers differ"
        if a.generation and b.generation and a.generation != b.generation:
            return "Jr. and Sr. differ"
        if a.contrasts and b.contrasts and a.contrasts != b.contrasts:
            return "a word such as North or South differs"
        return None

    def score(self, a: Name, b: Name) -> tuple[float, frozenset[str]]:
        """The stage's own score of two names that no veto parts, 0 to 1, and its signals."""
        if a.joined.replace(" ", "") == b.joined.replace(" ", ""):
            written = [word.written.upper() for word in a.words]
            if written != [word.written.upper() for word in b.words] and any(
                x.text == y.text and x.written.upper() != y.written.upper()
                for x, y in zip(a.words, b.words, strict=False)
            ):
                return self.settings.accents.weight, frozenset({"accents"})
            return 1.0, frozenset({"spacing" if a.joined != b.joined else "same"})
        if self.settings.kind == "people":
            score, signals = self._person(a, b)
        else:
            score, signals = self._aligned(a, b)
        if self.settings.kind != "people" or score > 0:
            spelled = self.spelled(a.joined, b.joined)
            if spelled > score:
                return spelled, frozenset({"spelling"})
        return score, frozenset(signals)


def acronym_of(near: Name, far: Name, written: str) -> bool:
    """Whether a near name is a short all-capitals word that spells the far name's first letters."""
    if len(near.words) != 1 or not 2 <= len(near.words[0].text) <= 6:
        return False
    if not written.strip().isupper() or len(far.words) < 2:
        return False
    return near.words[0].text in far.initials


@dataclass(frozen=True)
class Found:
    """A far name the stage looked at for a near name.

    `score` is the stage's score, never below `spelled`, today's score of
    the two names as the step compares them, unless `veto` says why the two
    are never alike. `signals` are what the score rests on.
    """

    farKey: str
    score: float
    spelled: float
    signals: frozenset[str]
    veto: str | None


class Stage:
    """The lexical stage over one far file's names, as a name match's close-name step uses it.

    `far` maps each far key, the name as the step compares it, to every way the
    far file writes it, which the stage standardizes. A key written several
    ways is scored by its best way, so the order of the far rows never matters.
    """

    def __init__(self, lexical: Mapping[str, Any], far: Mapping[str, Iterable[str]]):
        self.settings = Settings.read(lexical)
        self.far: dict[str, tuple[Name, ...]] = {}
        for key in sorted(far):
            names = (standardize(written, self.settings) for written in sorted(set(far[key])))
            kept = tuple(name for name in names if name is not None)
            if kept:
                self.far[key] = kept
        self.scoring = Scoring(
            self.settings,
            Rarity({text for name in names for text in name.texts} for names in self.far.values()),
        )
        by_word: dict[str, list[str]] = defaultdict(list)
        by_initials: dict[str, list[str]] = defaultdict(list)
        people = self.settings.kind == "people" and self.settings.nicknames.on
        alike = nicknames()
        for key, names in self.far.items():
            texts = {text for name in names for text in name.texts}
            if people:
                texts |= {other for text in set(texts) for other in alike.get(text, ())}
            for text in texts:
                by_word[text].append(key)
            for initials in {
                initials for name in names if len(name.words) >= 2 for initials in name.initials
            }:
                by_initials[initials].append(key)
        self.byWord = by_word
        self.byInitials = by_initials
        self.common = max(COMMON_LEAST, int(COMMON_SHARE * len(self.far)))

    def candidates(self, near: Name) -> set[str]:
        """The far keys that share one of the near name's rarer strong words, or its acronym.

        Words are tried rarest first, by how many far names have them, then by
        text, so the same names always give the same candidates.
        """
        texts = sorted(set(near.texts), key=lambda text: (len(self.byWord.get(text, ())), text))
        strong = [text for text in texts if text not in near.weak and len(text) > 1] or texts
        found: set[str] = set()
        for at, text in enumerate(strong[:3]):
            keys = self.byWord.get(text, ())
            if len(keys) <= self.common or at == 0:
                found.update(keys[: 5 * self.common])
        if len(near.words) == 1:
            found.update(self.byInitials.get(near.words[0].text, ()))
        return found

    def _judge(self, near: Name, far: Name, written: str, today: float) -> Found:
        veto = self.scoring.veto(near, far)
        if veto is not None:
            return Found("", 0.0, today, frozenset(), veto)
        score, signals = self.scoring.score(near, far)
        if acronym_of(near, far, written) and score < ACRONYM_SCORE:
            score, signals = ACRONYM_SCORE, frozenset({"acronym"})
        if today > score:
            score, signals = today, frozenset({"spelling"})
        return Found("", score, today, signals, None)

    def look(
        self, written: str, near_key: str, spelled: Mapping[str, float], floor: float
    ) -> list[Found]:
        """The far names worth offering for a near name, best first.

        `written` is the near name as its file writes it, `near_key` as the
        step compares it, and `spelled` today's score for every far key today's
        step finds at least `floor` alike; any other far key's is worked out. A
        far name is offered when the stage scores it over a half, or today's
        step finds it, and no veto parts the two. Ties are broken by today's
        score, then by the far key's text.
        """
        near = standardize(written, self.settings)
        if near is None:
            return []
        keys = set(spelled)
        keys.update(self.candidates(near))
        found: list[Found] = []
        for key in keys:
            today = spelled[key] if key in spelled else self.scoring.spelled(near_key, key)
            ways = self.far.get(key)
            if ways is None:
                found.append(Found(key, today, today, frozenset({"spelling"}), None))
                continue
            judged = [self._judge(near, far, written, today) for far in ways]
            kept = [item for item in judged if item.veto is None]
            if not kept:
                found.append(replace(judged[0], farKey=key))
                continue
            # The ways are in text order, so the first of equal scores is the same on every run.
            best = max(kept, key=lambda item: item.score)
            if best.score > 0.5 or today >= floor:
                found.append(replace(best, farKey=key))
        found.sort(key=lambda item: (-item.score, -item.spelled, item.farKey))
        return found


def signal_words(signals: Iterable[str]) -> list[str]:
    """The signals a score rests on, in the words a reason uses, in a fixed order."""
    chosen = set(signals)
    return [words for signal, words in SIGNAL_WORDS.items() if signal in chosen]
