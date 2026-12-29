"""Finds out which source each footnote of a book means, for a person to confirm.

It claims no more than the words say. A note is `matched` only if no other source could be meant
and every word of it would still be there: in the source, or in the place in it. Whatever would
go is in `left_over`.

First the bibliography and every note that gives its source in full make the works. Only then are
the short notes read, as one may stand before the note that explains it.
"""

import hashlib
import json
import re
import unicodedata
from collections import Counter
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass, field, replace
from difflib import SequenceMatcher
from functools import cached_property
from typing import Literal

from clcbook.sources.fields import DATES, NAMES, TEXTS, Json
from clcbook.transfer.addresses import addresses_in
from clcbook.transfer.bible import is_only_bible
from clcbook.transfer.citation import Reading, Typed, edition_in, read, split, typed
from clcbook.transfer.dates import dates_in
from clcbook.transfer.names import is_church_name, words_of
from clcbook.transfer.own_words import has_page, is_to_do, lowercase_words, sends_to_this_book
from clcbook.transfer.places import Place, place_in
from clcbook.word.model import Book
from clcbook.writing import document

Group = Literal["matched", "probable", "unmatched", "own_words"]
Origin = Literal["bibliography", "footnote"]


@dataclass(frozen=True)
class Known:
    """A source that is in the library and not removed."""

    id: int
    kind: str
    fields: Json


@dataclass(frozen=True)
class Work:
    """A source that the file speaks of."""

    key: str  # 12 of a-z and 0-9: the made_key if it is added
    source_id: int | None  # it is in the library already
    kind: str
    fields: Json  # passes fields.clean()
    origin: Origin
    words: str  # as typed, where it was first given in full
    sure: bool  # whether its fields were read without a guess


@dataclass(frozen=True)
class Proposal:
    note: str  # the id of the footnote
    piece: int
    group: Group
    work: str | None
    locator: Json | None  # as in a footnote part
    # Words that neither the source nor the locator has. Without a work: all of an unmatched
    # note, and nothing of one's own words, as these stay.
    left_over: str


def match(book: Book, known: Sequence[Known]) -> tuple[list[Work], list[Proposal]]:
    """A work for every entry of the bibliography, and a proposal for every unsure footnote."""
    shelf = _Shelf(known)
    _read_bibliography(shelf, book)
    notes = list(_notes(book, _titles(shelf)))
    names = _Names(shelf, notes)
    for note in notes:
        for cited in note.cited:
            cited.reading = names.settled(cited.reading)
    for note in notes:
        for cited in note.cited:
            if cited.reading.is_full and not _is_thin(cited.reading):
                cited.found = shelf.add(cited, "footnote", note.position)
    for note in notes:
        for cited in note.cited:
            if cited.found is None and cited.reading.is_full:
                # "Lee, History, 1950" may be short for a book that is given in full elsewhere.
                there = shelf.search(cited, shelf.held)
                cited.found = there or shelf.add(cited, "footnote", note.position)
    proposals = []
    before: _Note | None = None
    for note in notes:
        if before is not None and before.piece != note.piece:
            before = None
        proposal = _propose(shelf, note, before)
        if note.is_unsure:
            proposals.append(proposal)
        before = note
    return shelf.works(), proposals


def _is_thin(reading: Reading) -> bool:
    """Whether it says enough for a source, and yet may stand for one that is given better."""
    fields = reading.fields
    more = {"publisher", "URL", "DOI", "container-title"}
    is_dated = reading.kind in ("book", "other") and not fields.keys() & more
    return is_dated or _is_bare(fields)


# --- words that can be compared

_WORD = re.compile(r"[^\W_]+(?:['\u2019][^\W_]+)*|##+|[\u00a7\u00b6]")
_SMALL = words_of("a an and at by for from in of on or the to via with")
_ORDINALS = {
    **{"first": "1st", "second": "2nd", "third": "3rd", "fourth": "4th", "fifth": "5th"},
    **{"sixth": "6th", "seventh": "7th", "eighth": "8th", "ninth": "9th", "tenth": "10th"},
}


# Two or three capital letters that are no word in a title typed in capitals.
_INITIALS = re.compile(
    r"(?!(?:AN|AS|AT|BE|BY|DO|GO|HE|IF|IN|IS|IT|ME|MY|NO|OF|ON|OR|SO|TO|UP|US|WE)$)[A-Z]{1,2}|"
    r"[B-DF-HJ-NP-TV-Z]{3}"
)


def _parts(word: str) -> list[str]:
    """A word in the form in which it is compared. "CJ" is two letters, as "C.J." is."""
    if word.isalpha() and word.isupper() and _INITIALS.fullmatch(word):
        return list(word.lower())
    flat = unicodedata.normalize("NFKD", word.casefold())
    flat = "".join(char for char in flat if not unicodedata.combining(char))
    flat = re.sub(r"['\u2019]s$|['\u2019]", "", flat)
    return [_ORDINALS.get(flat, flat)]


def _compared(words: str) -> list[str]:
    return [part for word in _WORD.findall(words) for part in _parts(word)]


def _telling(words: str) -> list[str]:
    """Those that tell one title from another."""
    every = _compared(words)
    return [word for word in every if word not in _SMALL] or every


def _near(one: str, other: str, shortest: int = 4) -> bool:
    """Whether they are one letter apart, or two that stand in the wrong order."""
    if one == other:
        return True
    if min(len(one), len(other)) < shortest or abs(len(one) - len(other)) > 1:
        return False
    start = 0
    while start < min(len(one), len(other)) and one[start] == other[start]:
        start += 1
    a, b = one[start:], other[start:]
    return a[1:] == b[1:] or a[1:] == b or a == b[1:] or (a[:2] == b[1::-1] and a[2:] == b[2:])


# A number, also a Roman one, or a word so short that one letter makes it another.
_EXACT = re.compile(r".{1,2}|[ivxl]+|.*\d.*")


def _alike(one: list[str], other: list[str]) -> bool:
    """Whether two titles are the same but for a slip. "Part 1" and "Part 2" are not."""
    if one == other:
        return True
    exact = [{word for word in words if _EXACT.fullmatch(word)} for words in (one, other)]
    if exact[0] != exact[1] or not one or not other:
        return False
    if len(one) == len(other):
        return all(_near(a, b, 3) for a, b in zip(one, other, strict=True))
    if 2 * len(set(one) & set(other)) < max(len(one), len(other)):
        return False  # far quicker to see than what follows
    a, b = " ".join(one)[:300], " ".join(other)[:300]
    if 2 * min(len(a), len(b)) <= 0.92 * (len(a) + len(b)):
        return False  # nor can these be alike enough
    return SequenceMatcher(None, a, b, autojunk=False).ratio() > 0.92


# --- what would be lost

# What only says what a word or number beside it is. The fields print their own.
_BEFORE_NUMBER = words_of(
    "p pp pg pgs page pages no nos number issue vol volume chap chapter sec section"
)
_LOOKED_AT = words_of("accessed retrieved viewed visited online available")
_CITED_BEFORE = words_of("op loc cit")
_FOR_FIELD = {
    "edition": words_of("ed edition"),
    "editor": words_of("ed eds edited editor editors"),
    "translator": words_of("trans translated translator translators"),
    "number-of-volumes": words_of("vol vols volumes"),
    "DOI": frozenset(["doi"]),
}
_FOR_KIND = {
    "interview": words_of("interview interviewed"),
    "letter": frozenset(["letter"]),
    "sermon": frozenset(["sermon"]),
}
_ACCESSED_BEFORE = re.compile(r"\b(?:accessed|retrieved|viewed|visited)\b(?: on)?[:,]? ?$", re.I)
# What says that the place is still to be checked, or to be filled in: "45 (?)", or "p. ____".
_UNSURE = re.compile(r"\s?(\(\?+\))")
_BLANK = re.compile(r"(?<!^)_{2,}")
_NO_DATE = re.compile(r"\bn\. ?d\b\.?", re.IGNORECASE)


def left_over(words: str, kind: str, fields: Json, place: Place | None) -> str:
    """The words of a note that neither the source has nor the place in it."""
    lost: list[tuple[int, int]] = []
    left = words

    def settle(start: int, end: int, is_there: bool) -> None:
        nonlocal left
        left = left[:start] + " " * (end - start) + left[end:]
        if not is_there:
            lost.append((start, end))

    if place:
        settle(place.start, place.end, True)
        if unsure := _UNSURE.match(left, place.end):
            settle(*unsure.span(1), False)
    for blank in _BLANK.finditer(left):
        settle(*blank.span(), False)
    for address in addresses_in(left):
        mine = fields.get(address.field, "")
        settle(address.start, address.end, _address(mine) == _address(address.value))
    for date in dates_in(left):
        was_seen = _ACCESSED_BEFORE.search(left[max(0, date.start - 20) : date.start])
        mine = fields.get("accessed" if was_seen else "issued")
        settle(date.start, date.end, mine is not None and _says(mine, date.value))
    if "issued" not in fields and (undated := _NO_DATE.search(left)):
        settle(*undated.span(), True)
    edition = edition_in(left)
    if edition and "edition" in fields and edition[2] == _edition_of(fields["edition"]):
        settle(edition[0], edition[1], True)
    has = _Holding(kind, fields)
    found = list(_WORD.finditer(left))
    for at, word in enumerate(found):
        follows = found[at + 1][0] if at + 1 < len(found) else ""
        if has.label(word[0], follows) or has.word(word[0], left[word.end() :][:1] == "."):
            continue
        # With what says which number it is, as in "vol. 2".
        is_labelled = at > 0 and found[at - 1][0].lower() in _BEFORE_NUMBER and word[0][0].isdigit()
        lost.append((found[at - 1 if is_labelled else at].start(), word.end()))
    return _shown(words, left, sorted(lost))


def _shown(words: str, left: str, lost: list[tuple[int, int]]) -> str:
    """The lost words as they were typed, with a word or two between them to make sense."""
    spans: list[tuple[int, int]] = []
    for start, end in lost:
        if spans:
            last = spans[-1][1]
            between = words[last:start]
            if between == left[last:start] and len(_WORD.findall(between)) < 3:
                spans[-1] = (spans[-1][0], end)
                continue
        spans.append((start, end))
    return " \u2026 ".join(words[start:end] for start, end in spans)


def _edition_of(value: str) -> str:
    """ "2nd" and "Second ed." in one form."""
    found = edition_in(value) or edition_in(f"{value} ed.")
    return found[2] if found else value


def _address(value: str) -> str:
    return re.sub(r"^https?://(?:www\.)?", "", value.lower()).rstrip("/")


def _says(mine: Json, said: Json) -> bool:
    """Whether a date says all that this one does."""
    if "date-parts" not in mine or "date-parts" not in said:
        return mine == said
    ours, theirs = mine["date-parts"], said["date-parts"]
    return (
        len(ours) == len(theirs)
        and all(a[: len(b)] == b for a, b in zip(ours, theirs, strict=True))
        and said.get("season") in (None, mine.get("season"))
    )


class _Holding:
    """The words of a source. Each is there as often as the source has it, and no more."""

    def __init__(self, kind: str, fields: Json) -> None:
        texts = [
            str(fields[name]) for name in TEXTS if name in fields and name not in ("URL", "DOI")
        ]
        people = [_name_words(name) for role in NAMES for name in fields.get(role, ())]
        dates = [
            str(date.get("literal") or " ".join(str(parts[0]) for parts in date["date-parts"][:1]))
            for date in (fields[name] for name in DATES if name in fields)
        ]
        every = _compared(" ".join(texts + people + dates))
        self.words = set(every)
        self.unused = Counter(every)
        self.initials = {word[0] for name in people for word in _compared(name)}
        self.labels = set(_LOOKED_AT | _CITED_BEFORE)
        for name, labels in _FOR_FIELD.items():
            if name in fields:
                self.labels |= labels
        if "genre" not in fields:
            self.labels |= _FOR_KIND.get(kind, frozenset())
        if any(len(fields.get(role, ())) > 2 for role in NAMES):
            self.labels |= {"et", "al"}

    def label(self, word: str, follows: str) -> bool:
        flat = word.lower()
        if flat in _BEFORE_NUMBER and (follows[:1].isdigit() or follows in self.words):
            return True
        return flat in _SMALL or (flat in self.labels and flat not in self.words)

    def word(self, word: str, is_cut: bool) -> bool:
        for part in _parts(word):
            self.unused[part] -= 1
            if self.unused[part] >= 0:
                continue
            if part in self.initials:
                continue
            is_word = is_cut and len(part) > 1 and part.isalpha() and part not in self.words
            if not is_word or not any(mine.startswith(part) for mine in self.words):
                return False
        return True


def _name_words(name: Json) -> str:
    return " ".join(str(words) for words in name.values())


# --- the works

_SUBTITLE = re.compile(r"\s?[:;(\u2013\u2014]|[.,?!]\s|\s-\s")


@dataclass
class _Held:
    """A work, and what it is compared by."""

    kind: str
    fields: Json
    source_id: int | None = None
    origin: Origin = "footnote"
    words: str = ""
    sure: bool = True
    is_given: bool = True  # in full, and not only in a short note
    is_open: bool = False  # the order of a name in it was not found out
    order: int = -1  # of the note that first gave it
    key: str = ""

    @cached_property
    def title(self) -> list[str]:
        return _telling(self.fields.get("title", ""))

    @cached_property
    def main_title(self) -> list[str]:
        return _telling(_SUBTITLE.split(self.fields.get("title", ""), maxsplit=1)[0])

    @cached_property
    def title_words(self) -> list[str]:
        return _compared(self.fields.get("title", ""))

    @cached_property
    def main(self) -> list[str]:
        return _compared(_SUBTITLE.split(self.fields.get("title", ""), maxsplit=1)[0])

    @cached_property
    def larger(self) -> list[str]:
        return _telling(self.fields.get("container-title", ""))

    @cached_property
    def people(self) -> list[_Person]:
        roles = (self.fields.get(role) for role in ("author", "editor", "translator"))
        return [_Person.of(name) for name in next(filter(None, roles), [])]


_HONORS = words_of("dr rev reverend pastor bishop elder brother sister mr mrs ms fr")


@dataclass(frozen=True)
class _Person:
    family: str
    given: tuple[str, ...]

    @classmethod
    def of(cls, name: Json) -> _Person:
        given = [word for word in _compared(name.get("given", "")) if word not in _HONORS]
        family = name.get("literal") or name.get("family") or name.get("given", "")
        return cls(" ".join(_compared(family)), tuple(given))

    def could_be(self, other: _Person) -> bool:
        """Whether their first names agree, as "J." and "John" do, but not "Jo" and "Joan"."""
        few, many = sorted((self.given, other.given), key=len)
        if few and len(few[0]) > 1 and len(few) < len(many) and all(len(a) == 1 for a in many):
            return False  # "Carol" and "C. J."
        return all(
            _is_short_for(a, b) or _is_short_for(b, a) or _near(a, b, 5)
            for a, b in zip(self.given, other.given, strict=False)
        )


def _is_short_for(one: str, other: str) -> bool:
    """Whether it is the first letter of a name, or "Rob" for "Robert"."""
    return one == other or (len(one) != 2 and other.startswith(one))


def _agree(one: Json | None, other: Json | None) -> bool:
    """Whether two dates can be the same, as "1950" and "May 1950" can."""
    if not one or not other:
        return True
    if "date-parts" not in one or "date-parts" not in other:
        return one == other
    if None not in (a := one.get("season"), b := other.get("season")) and a != b:
        return False
    pairs = zip(one["date-parts"][0], other["date-parts"][0], strict=False)
    return all(a == b for a, b in pairs)


def _same_text(name: str, one: Json, other: Json) -> bool:
    if name not in one or name not in other:
        return True
    if name == "edition":
        return _edition_of(one[name]).lower() == _edition_of(other[name]).lower()
    return _compared(one[name]) == _compared(other[name])


def _same(one: _Held, other: _Held) -> bool:
    """Whether two that were given in full are one work, typed in two ways."""
    a, b = one.fields, other.fields
    if not _agree(a.get("issued"), b.get("issued")):
        return False
    if not all(_same_text(name, a, b) for name in ("edition", "volume", "issue")):
        return False
    is_dated = "issued" in a and "issued" in b
    if ("edition" in a) != ("edition" in b) and not is_dated:
        return False
    if _same_address(a, b) and (_is_bare(a) or _is_bare(b) or one.title == other.title):
        return True
    if ("title" in a) != ("title" in b):
        return False
    if not _same_people(one, other):
        return False
    if one.larger and other.larger and not _alike(one.larger, other.larger):
        return False
    if "title" in a:
        if one.people and other.people:
            return _alike(one.title, other.title) or _has_subtitle(one, other)
        if one.title != other.title:
            return False
        if bool(one.people) != bool(other.people):
            return is_dated
        # Many pages are called "Home", and many articles "Editorial".
        return is_dated and not ("URL" in a and "URL" in b)
    if one.kind != other.kind:
        return False
    if one.kind in ("letter", "interview"):
        return bool(one.people) and is_dated and _same_role("recipient", a, b)
    if "container-title" in a and "container-title" in b:
        return is_dated and a["issued"] == b["issued"]
    return False


def _same_address(one: Json, other: Json) -> bool:
    return "URL" in one and "URL" in other and _address(one["URL"]) == _address(other["URL"])


def _has_subtitle(one: _Held, other: _Held) -> bool:
    """Whether only one of them was typed with its subtitle. "Part 2" is none."""
    short, whole = sorted((one, other), key=lambda each: len(each.title))
    return (
        1 < len(short.title) < len(whole.title)
        and _alike(short.title, whole.main_title)
        and not any(_EXACT.fullmatch(word) for word in whole.title[len(short.title) :])
    )


def _is_bare(fields: Json) -> bool:
    """Whether it is an address and at most a day."""
    return not fields.keys() - {"URL", "accessed", "issued"}


def _same_role(role: str, one: Json, other: Json) -> bool:
    if role not in one or role not in other:
        return role not in one and role not in other
    a, b = _Person.of(one[role][0]), _Person.of(other[role][0])
    return a.family == b.family and a.could_be(b)


def _same_people(one: _Held, other: _Held) -> bool:
    if not one.people or not other.people:
        return True
    a, b = one.people[0], other.people[0]
    return _near(a.family, b.family) and a.could_be(b)


@dataclass
class _Cited:
    """One citation in a note."""

    text: Typed
    reading: Reading
    at: int = 0  # where it begins in the note
    found: _Held | None = None
    is_certain: bool = True  # that no other work is meant


class _Names:
    """Which names are last names, to read "Lee, Ann" and a slip like "Ann, Lee" alike."""

    def __init__(self, shelf: _Shelf, notes: list[_Note]) -> None:
        readings = [
            _Held(cited.reading.kind, cited.reading.fields)
            for note in notes
            for cited in note.cited
            if not cited.reading.is_open
        ]
        people = [
            person for each in [*shelf.held, *shelf.known, *readings] for person in each.people
        ]
        self.pairs = {(each.family, each.given[0]) for each in people if each.given}
        self.families = {each.family for each in people}
        self.given = {given for _, given in self.pairs}

    def settled(self, reading: Reading) -> Reading:
        """The reading with its first name the right way round, if anything tells which it is."""
        role = next((role for role in NAMES if role in reading.fields), "")
        if not reading.is_open or not role:
            return reading
        first, *others = reading.fields[role]
        name = _Person.of(first)
        if not name.given:
            return reading
        as_typed, turned = (name.family, name.given[0]), (name.given[0], name.family)
        found = self.tells(*as_typed) - self.tells(*turned)
        if found:
            if found < 0:
                first = first | {"family": first["given"], "given": first["family"]}
            fields = reading.fields | {role: [first, *others]}
            return replace(reading, fields=fields, is_open=False)
        return replace(reading, sure=False)

    def tells(self, family: str, given: str) -> int:
        """How much speaks for this order: most of all the whole name, then the last name."""
        return (
            4 * ((family, given) in self.pairs)
            + 2 * (family in self.families)
            + (given in self.given)
        )


class _Shelf:
    """The works of the book, and the sources of the library that it may mean."""

    def __init__(self, known: Sequence[Known]) -> None:
        self.held: list[_Held] = []
        self.known = [_Held(each.kind, each.fields, each.id) for each in known]
        self.last_cited: dict[int, int] = {}  # by the id of the object, when it was
        self.clock = 0

    def add(self, cited: _Cited, origin: Origin, order: int = -1) -> _Held:
        """The work that was given in full here, which may be there already."""
        reading = cited.reading
        words = cited.text.words.strip()
        new = _Held(reading.kind, reading.fields, None, origin, words, reading.sure)
        new.order, new.is_open = order, reading.is_open
        same = [each for each in self.held if _same(each, new)]
        if same:
            exact = [each for each in same if each.fields == new.fields]
            cited.is_certain = len(same) == 1 or len(exact) == 1
            return (exact or same)[0]
        head = cited.text.words[: reading.end]
        if left_over(head, reading.kind, reading.fields, reading.place):
            new.sure = False  # some of it was not understood
        library = [each for each in self.known if _same(each, new)]
        if library:
            mine = library[0]
            new = replace(new, kind=mine.kind, fields=mine.fields, source_id=mine.source_id)
            new.sure = cited.is_certain = len(library) == 1
        return self.put(new)

    def put(self, new: _Held) -> _Held:
        there = {each.key for each in self.held}
        content = json.dumps([new.source_id, new.kind, new.fields], sort_keys=True)
        # The same file gives the same keys, so that bringing it in again makes nothing twice.
        turn = 0
        while not new.key or new.key in there:
            new.key = _key(f"{turn} {content}")
            turn += 1
        self.held.append(new)
        return new

    def cite(self, work: _Held) -> None:
        self.clock += 1
        self.last_cited[id(work)] = self.clock

    def has_rival(self, work: _Held) -> bool:
        """Whether another differs from it in little more than its year, which may be a slip."""
        return any(
            each is not work
            and each.people
            and work.people
            and (work.title == each.title != [] or _has_subtitle(work, each))
            and _same_people(each, work)
            and each.larger == work.larger
            for each in self.held
        )

    def find(self, cited: _Cited, order: int) -> _Held:
        """The work that a short note means. If there is none, what it says becomes one."""
        found = self.search(cited, self.held)
        if found:
            return found
        if found := self.search(cited, self.known):
            # A last name alone may well be somebody whom the library does not know yet.
            cited.is_certain = cited.is_certain and "title" in cited.reading.fields
            words = cited.text.words.strip()
            new = replace(found, words=words, order=order)
            return self.put(new)
        cited.is_certain = False
        reading = cited.reading
        words = cited.text.words.strip()
        new = _Held(reading.kind, reading.fields, None, "footnote", words, False, False)
        new.order, new.is_open = order, reading.is_open
        return self.put(new)

    def search(self, cited: _Cited, works: list[_Held]) -> _Held | None:
        said = _Held(cited.reading.kind, cited.reading.fields)
        fields = said.fields
        by_name = [each for each in works if self.is_by(said, each)]
        if said.people:
            pool, is_certain = by_name, True
            if not pool:
                near = [each for each in works if self.is_by(said, each, is_near=True)]
                pool, is_certain = near, False
            if "title" in fields:
                pool, fits = _by_title(said, pool)
                is_certain = is_certain and fits
                if not pool and len(said.title) > 1 and not said.people[0].given:
                    # The right title under another last name.
                    pool = [each for each in works if each.title == said.title]
                    is_certain = False
            elif not pool and len(said.people) == 1:
                # "Mill Road, 45" looks like a name.
                name = _name_words(fields["author"][0])
                pool, _ = _by_title(replace(said, fields={"title": name}), works)
                is_certain = False
        elif "title" in fields:
            pool, is_certain = _by_title(said, works)
            if len(said.title) == 1:
                # One word may stand in the title of anything.
                pool = [each for each in pool if said.title in (each.title, each.larger)]
        else:
            return None
        if said.kind == "interview":
            pool = [each for each in pool if each.kind == "interview"]
        if place := cited.reading.place:
            fitting = [each for each in pool if _can_have(each, place)]
            is_certain = is_certain and bool(fitting)
            pool = fitting or pool
        for name in ("edition", "issued"):
            if name in fields:
                agree = [each for each in pool if _fits(name, said, each)]
                is_exact = len(fields.get("issued", {}).get("date-parts", [[]])[0]) > 1
                if name == "issued" and (is_exact or said.kind in _BY_DATE):
                    pool = [each for each in pool if _agree(fields[name], each.fields.get(name))]
                # Another edition is another book. Another year may be a slip.
                pool = agree if name == "edition" else agree or pool
        if not pool:
            return None
        cited.is_certain = is_certain and len(pool) == 1
        return max(pool, key=lambda each: self.last_cited.get(id(each), 0))

    @staticmethod
    def is_by(said: _Held, work: _Held, is_near: bool = False) -> bool:
        if not said.people:
            return False
        name = said.people[0]
        return any(
            (_near(name.family, each.family) if is_near else name.family == each.family)
            and name.could_be(each)
            for each in work.people
        )

    def works(self) -> list[Work]:
        """The bibliography, and then the others in the order of the text."""
        return [
            Work(
                each.key,
                each.source_id,
                each.kind,
                each.fields,
                each.origin,
                each.words,
                each.sure,
            )
            for each in sorted(self.held, key=lambda each: each.order)
        ]


def _key(content: str) -> str:
    number = int.from_bytes(hashlib.sha256(content.encode()).digest()[:16])
    signs = "abcdefghijklmnopqrstuvwxyz0123456789"
    key = ""
    for _ in range(12):
        number, at = divmod(number, len(signs))
        key += signs[at]
    return key


_BY_DATE = ("interview", "magazine", "newspaper")
_IN_PRINT = ("book", "chapter", "journal", "magazine", "newspaper", "letter", "archive")


def _can_have(work: _Held, place: Place) -> bool:
    """Whether a page, or a time, can be a place in it."""
    if place.type == "time":
        return work.kind not in _IN_PRINT
    return place.type != "page" or (
        work.kind not in ("interview", "sermon") and "medium" not in work.fields
    )


def _fits(name: str, said: _Held, work: _Held) -> bool:
    if name not in work.fields:
        return False
    if name == "issued":
        return _agree(said.fields[name], work.fields[name])
    return _same_text(name, said.fields, work.fields)


def _by_title(said: _Held, works: Iterable[_Held]) -> tuple[list[_Held], bool]:
    """The works that this title, or the beginning of one, can mean, and whether it is certain."""
    works = list(works)
    short = said.title
    for fits in (
        lambda each: short in (each.title, each.main_title),
        lambda each: bool(each.larger) and "title" not in each.fields and short == each.larger,
        lambda each: _is_in_order(short, each.title),
    ):
        if found := [each for each in works if fits(each)]:
            return found, True
    if is_church_name(said.fields["title"]):
        return [], False  # it has many talks
    larger = [each for each in works if short == each.larger != []]
    if larger:
        return larger, False
    slips = [each for each in works if _alike(short, each.title[: len(short)])]
    return slips, False


def _is_in_order(short: list[str], whole: list[str]) -> bool:
    rest = iter(whole)
    return bool(short) and all(word in rest for word in short)


# --- the bibliography

_SAME_AUTHOR = re.compile(r"^\s?(?:[\u2014\u2013_-]\s?){2,12}[.,]?\s?")


def _read_bibliography(shelf: _Shelf, book: Book) -> None:
    author: Json = {}
    for line in book.bibliography:
        text = typed(line.content)
        reading = read(text, is_entry=True)
        if reading is None:
            continue
        people = {role: reading.fields[role] for role in NAMES[:3] if role in reading.fields}
        if _SAME_AUTHOR.match(text.words):
            reading = replace(reading, fields=author | reading.fields)
        elif people:
            author = dict(list(people.items())[:1])
        shelf.add(_Cited(text, reading), "bibliography")


# --- the notes

_IBID = re.compile(r"^\W*(?:ibid|ibidem|same as above)\b\.?", re.IGNORECASE)


@dataclass
class _Note:
    id: str
    piece: int
    position: int
    is_unsure: bool
    text: Typed
    cited: list[_Cited] = field(default_factory=list)
    is_ibid: bool = False
    is_own: bool = False
    # What a note after it means by "Ibid."
    work: _Held | None = None
    is_certain: bool = False
    locator: Json | None = None


def _titles(shelf: _Shelf) -> list[list[str]]:
    """The titles of the bibliography and the library, the longest first."""
    every = [title for each in shelf.held + shelf.known for title in (each.title_words, each.main)]
    return sorted((title for title in every if len(title) > 1), key=len, reverse=True)


def _read_with(text: Typed, titles: list[list[str]]) -> Reading | None:
    """Reads it with a title that is known, where nothing in the words shows one.

    "Ann Lee, Full Moon, Low Tide (...)" could as well be by two people.
    """
    reading = read(text)
    if reading is None or text.italics or re.search(r"[\"\u201c\u201d]", text.words):
        return reading
    found = [(part, word.span()) for word in _WORD.finditer(text.words) for part in _parts(word[0])]
    said = f" {' '.join(part for part, _ in found)} "
    for title in titles:
        at = said.find(f" {' '.join(title)} ")
        if at < 0:
            continue
        first = said[: at + 1].count(" ") - 1
        start, end = found[first][1][0], found[first + len(title) - 1][1][1]
        # Not a part of a longer name.
        before, after = text.words[:start].rstrip(), text.words[end:].lstrip("!?")
        if before[-1:] in ("", ",", ".", ";") and re.match(r"\s?(?:[,.;(]|$)", after):
            return read(Typed(text.words, ((start, end),))) or reading
    return reading


def _notes(book: Book, titles: list[list[str]]) -> Iterator[_Note]:
    position = 0
    for number, piece in enumerate(book.pieces):
        for node in document.notes(piece.text["content"]):
            position += 1
            attrs = node["attrs"]
            if node["type"] != "footnote":
                # It was a note in Word, so an "Ibid." after it does not mean the one before it.
                yield _Note(attrs["id"], number, position, False, Typed(""))
                continue
            content = [
                each
                for part in attrs["parts"]
                if part["type"] == "words"
                for each in part["content"]
            ]
            note = _Note(attrs["id"], number, position, attrs["unsure"], typed(content))
            _look(note, titles)
            yield note


def _look(note: _Note, titles: list[list[str]]) -> None:
    words = note.text.words
    if not words.strip() or sends_to_this_book(words) or is_only_bible(words):
        note.is_own = True
        return
    if _IBID.match(words):
        note.is_ibid = True
        return
    if is_to_do(words):
        return
    parts = [(at, text, _read_with(text, titles)) for at, text in split(note.text)]
    whole = _read_with(note.text, titles)
    # "Lee, 45; 47" is one citation, and so is one with a remark after the semicolon.
    several = [_Cited(text, each, at) for at, text, each in parts if each and _is_citing(each)]
    if len(several) > 1 or (several and not whole):
        note.cited = several
    elif whole:
        note.cited = [_Cited(note.text, whole)]
    else:
        note.is_own = not note.text.italics and _is_sentence(words)


def _is_citing(reading: Reading) -> bool:
    return reading.is_full or reading.place is not None or "title" in reading.fields


def _is_sentence(words: str) -> bool:
    if addresses_in(words) or has_page(words):
        return False
    return lowercase_words(words) > 1


def _propose(shelf: _Shelf, note: _Note, before: _Note | None) -> Proposal:
    words = note.text.words.strip()
    if note.is_own:
        return Proposal(note.id, note.piece, "own_words", None, None, "")
    if note.is_ibid:
        return _propose_ibid(shelf, note, before)
    for cited in note.cited:
        cited.found = cited.found or shelf.find(cited, note.position)
        shelf.cite(cited.found)
    if len(note.cited) != 1:
        # A proposal has room for one source, and the others would be lost.
        return Proposal(note.id, note.piece, "unmatched", None, None, words)
    [cited] = note.cited
    work = cited.found
    assert work
    place = cited.reading.place
    if place:
        place = replace(place, start=place.start + cited.at, end=place.end + cited.at)
    lost = left_over(note.text.words, work.kind, work.fields, place)
    is_new = work.origin == "footnote" and "edition" not in work.fields
    is_certain = (
        cited.is_certain
        and not work.is_open
        and not cited.reading.is_open
        and not (is_new and shelf.has_rival(work))
        and _is_given(work, cited, note)
    )
    note.work, note.is_certain, note.locator = work, is_certain, cited.reading.locator
    group: Group = "matched" if is_certain and not lost else "probable"
    return Proposal(note.id, note.piece, group, work.key, cited.reading.locator, lost)


def _is_given(work: _Held, cited: _Cited, note: _Note) -> bool:
    """Whether something else than this note tells which work it is, or the note has no guess.

    The fields of a work may hold a guess, and it may still be the only one that can be meant.
    """
    if work.sure:
        return True
    is_same_guess = cited.reading.is_full and work.origin == "footnote"
    return work.is_given and work.order != note.position and not is_same_guess


def _propose_ibid(shelf: _Shelf, note: _Note, before: _Note | None) -> Proposal:
    words = note.text.words
    if before is None or before.work is None:
        return Proposal(note.id, note.piece, "unmatched", None, None, words.strip())
    work = before.work
    found = _IBID.match(words)
    assert found
    place = place_in(words, found.end(), len(words))
    # "Ibid." alone means the same page as well.
    note.locator = {"type": place.type, "value": place.value} if place else before.locator
    note.work, note.is_certain = work, before.is_certain
    shelf.cite(work)
    rest = " " * found.end() + words[found.end() :]
    lost = left_over(rest, work.kind, work.fields, place)
    group: Group = "matched" if note.is_certain and not lost else "probable"
    return Proposal(note.id, note.piece, group, work.key, note.locator, lost)
