"""Reads one citation as people type it: a footnote, or a line of a bibliography.

Nothing here decides what is right. A Reading holds what could be told from the words, and says
whether any of it was a guess. Words that fit nowhere are not in it, and matching.left_over()
finds them by comparing it with what was typed.

A note may have 10,000 characters, so every expression here has a limit on what it repeats, or
begins at a sign that ends the one before it.
"""

import re
import unicodedata
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from itertools import pairwise
from typing import Any

from clcbook.sources.fields import TEXT_LENGTH, FieldsError, Json, clean
from clcbook.transfer.addresses import addresses_in
from clcbook.transfer.dates import DATE, YEAR, date_of, dates_in, undated
from clcbook.transfer.names import (
    GROUP,
    SUFFIX,
    THE_AUTHOR,
    is_church,
    is_church_name,
    is_either_way,
    is_name,
    is_thing,
    name_in_front,
    names_in,
    words_of,
)
from clcbook.transfer.own_words import CITING, TO_DO, lowercase_words
from clcbook.transfer.places import NUMBERS, Place, last_number, place_in

# --- the words, with what was slanted


@dataclass(frozen=True)
class Typed:
    """Words on one line, with one space at most between two, and where they are in italics."""

    words: str
    italics: tuple[tuple[int, int], ...] = ()


# "_Holy Rain and The Harbor _Blessing" too: a sign may be in the wrong place.
_BY_HAND = re.compile(
    r"(?<![\w/])_(?=[^_\s])[^_]{1,500}(?:_(?![\w/])|(?<=\s)_(?=\w))|\*(?=[^*\s])[^*]{1,500}\*"
)


def typed(content: Iterable[Json]) -> Typed:
    """The text nodes of a footnote or of a line. _Title_ and *Title* count as italics too."""
    chars: list[str] = []
    slanted: list[bool] = []

    def add(char: str, is_slanted: bool) -> None:
        if char != " " or (chars and chars[-1] != " "):
            chars.append(char)
            slanted.append(is_slanted)

    for node in content:
        if node["type"] not in ("text", "hardBreak"):
            continue
        is_slanted = any(mark["type"] == "italic" for mark in node.get("marks", []))
        for char in node.get("text", " "):
            is_space = char.isspace() or unicodedata.category(char) in ("Cc", "Cs", "Cf")
            add(" " if is_space else char, is_slanted)
    words = "".join(chars)
    by_hand = [] if any(slanted) else list(_BY_HAND.finditer(words))
    if by_hand:
        chars, slanted = [], []
        done = 0
        for found in by_hand:
            for char in words[done : found.start()]:
                add(char, False)
            for char in f" {words[found.start() + 1 : found.end() - 1]}":
                add(char, True)
            done = found.end()
            add(" ", words[done - 2] == " ")
        for char in words[done:]:
            add(char, False)
        words = "".join(chars)
    return Typed(words, _spans(words, slanted))


def _spans(words: str, slanted: list[bool]) -> tuple[tuple[int, int], ...]:
    """The titles in italics. One that is broken off by a colon or a space is one title."""
    spans: list[tuple[int, int]] = []
    start: int | None = None
    for at, is_slanted in enumerate([*slanted, False]):
        if is_slanted and start is None:
            start = at
        elif not is_slanted and start is not None:
            if spans and not words[spans[-1][1] : start].strip(" :"):
                spans[-1] = (spans[-1][0], at)
            else:
                spans.append((start, at))
            start = None
    found = []
    for at, (start, end) in enumerate(spans):
        # The space after a title is in italics as well where only a part of it is.
        is_cut = words[end - 1] == " " and end < len(words)
        start, end = _trimmed(words, start, end)
        # If all of it is in italics, that says nothing.
        is_all = end - start >= 0.9 * len(words.strip())
        if end - start > 1 and words[start:end].lower() not in _NO_TITLE and not is_all:
            following = spans[at + 1][0] if at + 1 < len(spans) else len(words)
            found.append(_widened(words, start, end, following, is_cut))
    return tuple(found)


_NO_TITLE = ("ibid", "see", "see also", "in", "and", "by", "cf", "et al", "op. cit", "with")


def _trimmed(words: str, start: int, end: int) -> tuple[int, int]:
    """Without the spaces and points around it. A question mark is part of a title."""
    while start < end and words[start] in " .,;:([":
        start += 1
    while end > start and words[end - 1] in " .,;:([":
        end -= 1
    return start, end


_TO_NEXT_SIGN = re.compile(r"\s?([^,.(;:\"\u201c\u201d\[]{1,80})([,.(;:\"\u201c\u201d\[]|$)")


def _widened(words: str, start: int, end: int, following: int, is_cut: bool) -> tuple[int, int]:
    """A title whose italics begin too late or end too early, from sign to sign."""
    is_open = is_cut or words[start:end].split()[-1].lower() in ("the", "a", "an", "of", "and")
    if (after := _TO_NEXT_SIGN.match(words, end)) and after.end(1) <= following:
        # "The Mill Road Larkfield Press, 1987": a publisher.
        has_year = after[2] == "," and _YEAR_NEXT.match(words, after.end())
        if (after[2] == "(" or (is_open and not has_year)) and _is_rest(after[1], ("of", "the")):
            end += len(words[end : after.end(1)].rstrip())
    sign = max(words.rfind(sign, 0, start) for sign in ",.;:")
    before = words[sign + 1 : start].strip()
    # After "Lee, Ann" the words before the italics are still a name.
    is_after_names = sign >= 0 and len(words[:sign].split()) > 1
    if is_after_names and _is_rest(before, ("the", "a", "an")):
        start = words.index(before, sign)
    return start, end


_YEAR_NEXT = re.compile(rf"\s?{YEAR}\b")


def _is_rest(words: str, may_begin: Sequence[str]) -> bool:
    """Whether these few words could be the rest of a title."""
    parts = words.split()
    if not parts or len(parts) > 5 or re.search(r"[^\w\s'\u2019!?&-]|\d", words):
        return False
    first = parts[0].lower()
    return any(part[0].isupper() for part in parts) and (first not in CITING or first in may_begin)


# --- one citation


@dataclass(frozen=True)
class Reading:
    kind: str
    fields: Json  # passes fields.clean()
    place: Place | None
    is_full: bool  # it says enough to find the source with it
    sure: bool  # nothing in the fields is a guess
    end: int  # where the citation ends, and a remark may begin
    is_open: bool = False  # which of the first two names is the last name is still to be found out

    @property
    def locator(self) -> Json | None:
        return {"type": self.place.type, "value": self.place.value} if self.place else None


_ACCESSED = re.compile(
    r"[(\[]?\s?\b(?:date\s)?(?:last\s)?(?:accessed|retrieved|viewed|visited)\b(?:\son)?[:,]?\s?",
    re.IGNORECASE,
)
_ORDINALS = {
    **{"first": "1st", "second": "2nd", "third": "3rd", "fourth": "4th", "fifth": "5th"},
    **{"sixth": "6th", "seventh": "7th", "eighth": "8th", "ninth": "9th", "tenth": "10th"},
}
_REVISED = (
    r"(?:revised|rev\.|expanded|enlarged|updated|abridged|anniversary|kindle|illustrated|new)"
    r"(?:\s(?:and|&)\s(?:revised|expanded|enlarged|updated))?"
)
_EDITION = re.compile(
    rf"\b((?:\d{{1,3}}(?:st|nd|rd|th|d)|\d{{1,2}}(?=\s?ed)|{'|'.join(_ORDINALS)})(?:\s{_REVISED})?|{_REVISED})"
    r"\s?(?:ed\b\.?|edition\b)",
    re.IGNORECASE,
)
_ROLES = (
    ("editor", re.compile(r"\b(?:eds?\.|edited)(?:\sby\b)?\s", re.IGNORECASE)),
    ("translator", re.compile(r"\b(?:trans\.|translated)(?:\sby\b)?\s", re.IGNORECASE)),
)
_EDITED = re.compile(r",?\s?\(?\b(?:eds?\b\.?|editors?)\)?[\s,.]*$", re.IGNORECASE)
_TRANSLATED = re.compile(r",?\s?\(?\b(?:trans\b\.?|translators?)\)?[\s,.]*$", re.IGNORECASE)
_VOLUME = re.compile(r"\bvol(?:ume)?\b\.?\s?(\d{1,4}|[IVXLC]{1,7})\b", re.IGNORECASE)
_VOLUMES = re.compile(r"\b(\d{1,3})\svols?\b\.?", re.IGNORECASE)
_ISSUE = re.compile(r"\b(?:nos?|number|issue)\b\.?\s?(\d{1,5}(?:[-\u2013/]\d{1,5})?)", re.I)
# "12, no. 3", "12 (1990)", "12:3 (1990)", or "12(3) (1990)". "30:40" alone is a time.
_BARE_VOLUME = re.compile(
    r"[\s,]{0,4}(\d{1,4})(?::(\d{1,4})(?=\s?\()|\s?\((\d{1,3})\)(?=\s?\()"
    rf"|(?=,?\s?(?:no\b|issue\b|\([^()]{{0,80}}{YEAR})))",
    re.IGNORECASE,
)
# "In Fields, edited by Hob Vance, 45-60. Dunmere: ..."
_PAGES_LISTED = re.compile(rf"[\s,.:]{{0,99}}(?:pp?\.\s?)?({NUMBERS})\.(?=\s\w)")
_BRACKET = re.compile(r"\(([^()]{0,500})\)")
_NO_DATE = re.compile(r"\bn\.\s?d\b\.?", re.IGNORECASE)
_YEAR_AT_END = re.compile(rf"(?:^|[,;:.\s])\s?(c(?:a|irca)?\.?\s|\u00a9\s?|c)?({YEAR})[\s.,;]*$")
_IMPRINT = re.compile(
    rf"[\s.,;]{{0,9}}(?:([^:;()\d]{{2,80}}(?::\s[^:;()\d]{{2,40}})?):\s?)?"
    rf"([^:;()\d]{{2,120}}),\s?(c(?:a)?\.?\s?)?({YEAR})\b"
)
_PUBLISHER = re.compile(r"\b(?:books|press|publish\w{2,4}|inc|co)\b", re.IGNORECASE)
_MAGAZINE = re.compile(r"\bmagazine\b", re.IGNORECASE)
_NEWSPAPER = re.compile(
    r"\b(?:times|post|gazette|tribune|daily|courier|dispatch|examiner|sun|globe|observer|"
    r"telegraph|enquirer|inquirer|sentinel|press|star|newspaper|chronicle)\b",
    re.IGNORECASE,
)
_PERIODICAL = re.compile(r"\b(?:newsletter|magazine|bulletin|news|newspaper|gazette)\b", re.I)
_RECORD = re.compile(r"\b(?:minutes|register|bulletin|program|annual report)\b", re.IGNORECASE)
_SAID = re.compile(r"\b(sermon|talk|lecture|speech|message|teaching)\b", re.IGNORECASE)
# Between two signs, so that "Dunmere Video, 1995" stays a publisher.
_MEDIUM = re.compile(
    r"(?:^|(?<=[,.;:(\"\u201c\u201d]))\s?((?:DVD|CD|VHS|audio ?cassette|cassette|video ?tape|"
    r"audio ?tape|recording|video|audio|film|YouTube|podcast|MP3|transcript)"
    r"(?:\s(?:video|recording|set))?)"
    r"(?=\s?(?:[,.;:()]|$))",
    re.IGNORECASE,
)
# A video only in brackets, as "Friday Evening Video" may be all the name it has.
_MEDIUM_AT_END = re.compile(
    r"\s(?:\((DVD|CD|VHS|video|recording)\)|(DVD|CD|VHS))\W*$", re.IGNORECASE
)
_RANK = re.compile(
    r"(?:(?:Senior|Lead)\s)?(?:Pastor|Rev|Dr|Jr|Sr|II|III|Ph\.?D|M\.?D|D\.?D|Bishop|President)\.?"
)
_CITED_BEFORE = re.compile(r"\b(?:op|loc)\.\s?cit\b\.?", re.IGNORECASE)
_DAYS = words_of("sunday monday tuesday wednesday thursday friday saturday")
_OCCASION = re.compile(
    r"\b(?:conference|convention|retreat|camp|meeting|crusade|service|festival|congress|seminar)\b",
    re.IGNORECASE,
)
_LETTER = re.compile(
    r"\b(?:personal\s)?(letter|e-?mail(?: message)?|postcard|card|memo|memorandum|telegram|note|"
    r"text message)\b",
    re.IGNORECASE,
)
_INTERVIEW = re.compile(
    r"\b(?:(telephone|phone|video|personal|audio|oral history)\s)?"
    r"(?:interview(?:ed|s)?|(?:in\s)?(?:conversation|discussion))\b",
    re.IGNORECASE,
)
_BOX = re.compile(r"\bBox\s\w{1,9}(?:,?\s(?:Folder|File)\s\w{1,9})?|\bFolder\s\w{1,9}", re.I)
_KEEPER = re.compile(r"\b(?:archives?|library|museum|historical society)\b", re.IGNORECASE)
_COLLECTION = re.compile(r"\b(?:papers|collection|records)\b", re.IGNORECASE)

# Where a sentence of one's own begins after a citation: "45. He was wrong."
_REMARK = re.compile(
    r"[.?!][)\"\u201d\u2019]?\s(?!(?:Edited|Translated|Directed|Produced|Accessed|Retrieved|Viewed|"
    r"Available|Sermon|Lecture|Talk|Interview|Letter|Vol|Pages?|Revised|Second|Third|Foreword)\b)"
    r"(?=(?:[A-Z][\w'\u2019]*,?\s(?!and\b|of\b|the\b|de\b|van\b|von\b)[a-z]|I\s))"
)
_TITLE_END = re.compile(r"(?:(?<=[^\W\d_]{3})\.|[!?]\.?)\s")
_LEAD = re.compile(
    r"\b(?:see(?: also)?|cf\.?|quoted in|cited in|according to|from|also)\s", re.IGNORECASE
)
_SENTENCE = re.compile(r"[a-z0-9]{3}[)\"\u201d]?[.?!;:]\s")


def _edition(said: str) -> str:
    """ "2nd" for "Second" and "2", as the source prints "ed." itself."""
    first, _, rest = said.strip().partition(" ")
    first = _ORDINALS.get(first.lower(), first)
    if number := re.fullmatch(r"(\d+)(?:st|nd|rd|th|d)?", first, re.IGNORECASE):
        value = int(number[1])
        ending = (
            "th" if 10 < value % 100 < 14 else {1: "st", 2: "nd", 3: "rd"}.get(value % 10, "th")
        )
        first = f"{value}{ending}"
    return f"{first} {rest}".strip()


def _looks_like_title(words: str) -> bool:
    """Whether this can be a title, and cannot be names: "The Bridge", "Building on Hope"."""
    return (
        words[0].isupper()
        and (re.match(r"(?:The|An?)\s", words) is not None or not is_name(words))
        and lowercase_words(words) == 0
        and re.search(r"[\d(\[]", words) is None
        and not any(role.search(f"{words} ") for _, role in _ROLES)
        and not _EDITED.search(words)
        and not _TRANSLATED.search(words)
    )


def edition_in(words: str) -> tuple[int, int, str] | None:
    """Where an edition stands, and which."""
    found = _EDITION.search(words)
    return (*found.span(), _edition(found[1])) if found else None


@dataclass
class _Title:
    start: int
    end: int
    words: str


def read(text: Typed, is_entry: bool = False) -> Reading | None:
    """What this citation says, or None if it does not look like one.

    An entry of the bibliography always has a Reading, if it has any words.
    """
    if not re.search(r"\w", text.words):
        return None
    reader = _Reader(text, is_entry)
    reader.read()
    return reader.reading()


_HAS_TIMES = ("sermon", "interview", "website", "letter")


@dataclass
class _Reader:
    """Takes out of the words what it knows, and leaves spaces there, until nothing is left."""

    text: Typed
    is_entry: bool
    left: str = ""
    kind: str = "other"
    fields: dict[str, Any] = field(default_factory=dict)
    place: Place | None = None
    is_clear: bool = True
    is_full: bool = False
    is_open: bool = False
    unread: tuple[int, int] = (0, 0)  # what stands before the title and is no name
    begin: int = 0  # where the citation begins, after words of one's own
    limit: int = 0  # where a remark begins
    done: int = 0  # the end of what was taken

    def __post_init__(self) -> None:
        self.left = self.text.words
        self.limit = len(self.left)

    def take(self, start: int, end: int) -> None:
        self.left = self.left[:start] + " " * (end - start) + self.left[end:]
        self.done = max(self.done, end)

    def put(self, name: str, value: Any, guess: bool = False) -> None:
        if value and name not in self.fields:
            self.fields[name] = value
            self.is_clear = self.is_clear and not guess

    def read(self) -> None:
        self.addresses()
        quoted, slanted = self.titles()
        if quoted or slanted:
            self.titled(quoted, slanted)
            if self.is_sentence():
                self.fields = {}
        else:
            self.untitled()
        self.recorded()

    def recorded(self) -> None:
        """What a church has under a day, and with a time in it, is a talk or a recording."""
        if self.place is None or self.place.type != "time" or self.kind in _HAS_TIMES:
            return
        larger = self.fields.get("container-title", "")
        name = larger or self.fields.get("publisher") or self.fields.get("title", "")
        if len(self.fields.get("issued", {}).get("date-parts", [[]])[0]) < 3 or not is_church(name):
            return
        self.kind = "sermon"
        if larger:
            del self.fields["container-title"]
            if "title" in self.fields:
                self.put("publisher", larger)
            else:
                self.put("title", larger, guess=True)

    def is_sentence(self) -> bool:
        """Whether the title only stands in a sentence, as in: The word “mill” meant a farm."""
        if self.is_entry or self.fields.keys() & {"URL", "DOI", "publisher", "author", "editor"}:
            return False
        others = lowercase_words(self.left[self.begin : self.limit])
        return others > (3 if self.place else 1)

    def reading(self) -> Reading | None:
        cut = {
            name: re.sub(r" +", " ", value).strip(" _")[:TEXT_LENGTH].strip()
            if isinstance(value, str)
            else value
            for name, value in self.fields.items()
        }
        try:
            found = clean(self.kind, cut)
        except FieldsError:
            if not self.is_entry:
                return None
            words = self.text.words.strip()[:TEXT_LENGTH]
            return Reading("other", clean("other", {"title": words}), None, True, False, self.limit)
        end = self.limit if self.is_entry else self.done
        is_full = self.is_full or self.is_entry
        return Reading(
            self.kind,
            found,
            self.place,
            is_full,
            self.is_clear and is_full,
            end,
            self.is_open and not self.is_entry,
        )

    # --- what can stand anywhere

    def addresses(self) -> None:
        # "(Find)" is no part of a source, and is left over.
        self.left = TO_DO.sub(lambda found: " " * len(found[0]), self.left)
        for address in addresses_in(self.left):
            if address.field not in self.fields:
                self.put(address.field, address.value)
                self.take(address.start, address.end)
        done = self.done
        if accessed := _ACCESSED.search(self.left):
            date = DATE.match(self.left, accessed.end())
            if date:
                self.put("accessed", date_of(date))
                self.take(accessed.start(), date.end())
        self.is_full = "URL" in self.fields or "DOI" in self.fields
        self.done = done if self.is_full else self.done

    def titles(self) -> tuple[_Title | None, _Title | None]:
        """What stands in quotation marks, and what is in italics after or without it."""
        slanted = [_Title(*span, self.left[slice(*span)]) for span in self.text.italics]
        slanted = [each for each in slanted if each.words.strip()]
        quoted = self.quoted(slanted)
        if quoted and re.search(
            rf",\s?(?:pp?\.?\s?)?{NUMBERS}[,:.]?\s?$", self.left[: quoted.start]
        ):
            self.limit = quoted.start  # what is quoted after a page is words from there
            quoted = None
        if quoted:
            after = [each for each in slanted if each.start >= quoted.end - 1]
            return quoted, after[0] if after else None
        return None, slanted[0] if slanted else None

    def quoted(self, slanted: Sequence[_Title]) -> _Title | None:
        marks = [found.start() for found in re.finditer(r"[\"\u201c\u201d\u201e]", self.left)]
        if not marks:
            single = re.search(r"(?<!\w)\u2018([^\u2018\u2019]{3,300})\u2019(?!\w)", self.left)
            return self.title(single.start(), single.end()) if single else None
        first = marks[0]
        inside = [each for each in slanted if first < each.start]
        # A closing sign that comes only after the name of the larger work closes something else.
        if len(marks) > 1 and self.left[first] != "\u201d":
            return self.title(first, marks[1] + 1)
        self.is_clear = False
        if self.left[first] == "\u201d":
            comma = self.left.find(", ", 0, first)
            return self.title(max(comma, 0), first + 1)
        if inside:
            return self.title(first, inside[0].start)
        end = re.search(r"[,.?](?:\s|$)", self.left[first:])
        return self.title(first, first + end.start() if end else len(self.left))

    def title(self, start: int, end: int) -> _Title:
        words = self.left[start:end].strip(' "\u201c\u201d\u201e\u2018\u2019,.;:')
        return _Title(start, end, words)

    # --- a citation that shows which words are a title

    def titled(self, quoted: _Title | None, slanted: _Title | None) -> None:
        main = quoted or slanted
        last = slanted or quoted
        assert main and last
        if remark := _REMARK.search(self.left, last.end - 1):
            self.limit = remark.start() + 1
        self.take(main.start, main.end)
        between = self.left[main.end : last.start] if last is not main else ""
        before = self.left[: main.start]
        self.take(last.start, last.end)
        self.done = max(main.end, last.end)
        self.put("title", self.without_edition(main.words))
        if quoted and slanted:
            self.put("container-title", slanted.words)
        if quoted or not self.piece(before, main.words):
            self.author(before)
        if quoted and slanted:
            self.article(between, slanted)
        elif quoted:
            self.quoted_only(quoted)
        else:
            assert slanted
            self.work(slanted)
        self.written_by(last.end)
        self.find_place(last.end)

    def piece(self, before: str, larger: str) -> bool:
        """ "Ann Lee, Building on Hope, Harbor Church", with only the church in italics."""
        is_magazine = _MAGAZINE.search(larger) is not None
        is_weak = is_magazine or is_church_name(larger)
        lead = _LEAD.match(before) if not self.is_entry else None
        start = lead.end() if lead else 0
        people, _, title = before[start:].partition(", ")
        title = title.strip(" ,.;:")
        has_name = is_name(people) and not is_thing(people) and not GROUP.search(people)
        if not has_name:
            people, title = "", before[start:].strip(" ,.;:")
        elif len(people.split()) < 2 and is_name(title):
            return False  # "Lee, Ann"
        if _SAID.search(before) or _INTERVIEW.search(before) or _RANK.fullmatch(title):
            return False
        if len(title.split()) < (1 if is_weak and people else 2):
            return False
        if not is_magazine and re.search(r"[.;:]\s", title):
            return False
        # In a book it could be more names, or a remark.
        if not is_weak and (self.is_entry or not people or not _looks_like_title(title)):
            return False
        self.fields.pop("title")
        self.put("title", self.without_edition(title), guess=True)
        is_part = is_magazine or not is_weak
        self.put("container-title" if is_part else "publisher", larger)
        if people:
            self.put("author", names_in(people, self.is_entry)[0])
        self.begin = start
        self.take(start, len(before))
        return True

    def without_edition(self, title: str) -> str:
        """The title of "The Mill Road, 2nd Edition", of which the edition is noted."""
        found = edition_in(title)
        if not found or found[0] == 0 or re.search(r"\w", title[found[1] :]):
            return title
        self.put("edition", found[2])
        return title[: found[0]].rstrip(" ,.;:(")

    def written_by(self, start: int) -> None:
        """ "The Mill Road by Tilda Oren"."""
        end = self.sentence_end(start)
        by = re.compile(r"[\s,.\"\u201d]{0,4}by\s").match(self.left, start, end)
        if by and "author" not in self.fields:
            stop = self.names_end(by.end(), end)
            if is_name(self.left[by.end() : stop]):
                names, clear = names_in(self.left[by.end() : stop])
                self.put("author", names, guess=not clear)
                self.take(by.start(), stop)

    def author(self, before: str) -> None:
        """What stands before the title: who wrote it, or a letter, interview, or sermon."""
        start = 0
        if not self.is_entry:
            for lead in [
                *_SENTENCE.finditer(before.rstrip(" .,:;") + " "),
                *_LEAD.finditer(before),
            ]:
                start = max(start, min(lead.end(), len(before)))
        self.begin = start
        words = before[start:]
        if _INTERVIEW.search(words) and self.interview(start, len(before)):
            return
        if said := _SAID.search(words):
            by = re.search(r"\bby\s", words[said.end() :])
            self.kind = "sermon"
            self.put("genre", said[0].lower())
            self.take(start + said.start(), start + said.end())
            words = words[said.end() + by.end() :] if by else words[: said.start()]
        role = "author"
        for name, expression in (("editor", _EDITED), ("translator", _TRANSLATED)):
            if found := expression.search(words):
                role, words = name, words[: found.start()]
        if is_name(words) and not is_thing(words):
            names, clear = names_in(words, self.is_entry)
            self.put(role, names, guess=not clear)
            self.is_open = is_either_way(words)
            self.take(start, len(before))
        elif re.search(r"\w", words):
            self.is_clear = False
            if self.kind == "other":
                self.unread = start, start + len(words)
        self.done = max(self.done, len(before))

    def article(self, between: str, larger: _Title) -> None:
        """Something that came out in a larger work: an article, a chapter, or a page."""
        after = larger.end
        self.volume_and_issue(after)
        self.edition_and_people(after)
        if self.is_entry and (pages := _PAGES_LISTED.match(self.left, after)):
            self.put("page", pages[1])
            self.take(*pages.span())
        imprint = self.imprint(after)
        is_part = re.search(r"\bin:?\s?$", between, re.IGNORECASE) is not None
        if is_part or "publisher" in self.fields or "editor" in self.fields:
            self.kind = "chapter"
        elif ("volume" in self.fields or "issue" in self.fields) and not _MAGAZINE.search(
            larger.words
        ):
            self.kind = "journal"
        else:
            self.date(after)
            has_day = len(self.fields.get("issued", {}).get("date-parts", [[]])[0]) > 1
            if "URL" in self.fields and ("accessed" in self.fields or not has_day):
                self.kind = "website"
            elif _MAGAZINE.search(larger.words):
                self.kind = "magazine"
            elif _NEWSPAPER.search(larger.words):
                self.kind = "newspaper"
            elif has_day:
                self.kind = "magazine"
            else:
                self.kind = "journal" if "issued" in self.fields else "magazine"
                self.is_clear = self.is_clear and "issued" in self.fields
        self.is_full = self.is_full or imprint or "issued" in self.fields

    def quoted_only(self, title: _Title) -> None:
        """A page, a talk, or something whose larger work is not in italics."""
        after = title.end
        said = _SAID.search(self.left, after, self.limit)
        medium = _MEDIUM.search(self.left, after, self.limit)
        if said or medium or self.kind == "sermon":
            self.recording(after, said, medium)
            return
        if self.kind == "interview":
            self.date(after)
            return
        if re.match(r"[\s,.]{0,4}in:?\s", self.left[after:], re.IGNORECASE):
            self.kind = "chapter"
            self.is_clear = False
        self.volume_and_issue(after)
        imprint = self.imprint(after)
        self.date(after)
        chunk = self.next_chunk(after)
        if "URL" in self.fields:
            self.kind = "website"
            self.put("container-title", chunk)
        elif chunk and "issued" in self.fields:
            self.put("container-title", chunk, guess=True)
            self.kind = "newspaper" if _NEWSPAPER.search(chunk) else "magazine"
            is_numbered = "volume" in self.fields or "issue" in self.fields
            if is_numbered and not _MAGAZINE.search(chunk):
                self.kind = "journal"
        elif not imprint and not self.is_full:
            self.is_clear = False
        self.is_full = self.is_full or imprint or "issued" in self.fields

    def recording(
        self, after: int, said: re.Match[str] | None, medium: re.Match[str] | None
    ) -> None:
        """A talk, or a recording: “Title” (sermon, First Church, Town, May 4, 1950)."""
        if said or self.kind == "sermon":
            self.kind = "sermon"
        if said:
            self.put("genre", said[0].lower())
            self.take(*said.span())
        if medium:
            self.put("medium", medium[1])
            self.take(*medium.span())
        self.imprint(after, only_with_place=True)
        self.date(after)
        if self.kind == "sermon":
            end = self.sentence_end(after)
            chunks = [
                (found.start(), found[0].strip())
                for found in re.finditer(r"[^,;()]+", self.left[after:end])
                if found[0].strip().lower() not in _DAYS
                and is_name(
                    re.sub(r"^\s?(?:at|preached at|given at|delivered at|in)\s", "", found[0])
                )
            ]
            places = []
            for start, chunk in chunks[:4]:
                said_at = re.sub(r"^(?:at|preached at|given at|delivered at|in)\s", "", chunk)
                if _OCCASION.search(chunk) and "event-title" not in self.fields:
                    self.put("event-title", said_at)
                else:
                    places.append(said_at.strip(" ."))
                self.take(after + start, after + start + len(chunk) + 1)
            self.put("event-place", ", ".join(places))
        self.is_full = self.is_full or "issued" in self.fields or "publisher" in self.fields

    def work(self, title: _Title) -> None:
        """Only a title in italics: a book, a film, or a whole issue of a magazine."""
        after = title.end
        medium = _MEDIUM.search(self.left, after, self.limit)
        self.volume_and_issue(after)
        self.edition_and_people(after)
        if medium:
            self.put("medium", medium[1])
            self.take(*medium.span())
        imprint = self.imprint(after)
        if medium and medium[1].lower() not in ("audio", "transcript"):
            self.kind = "other"
        elif "container-title" in self.fields:
            self.kind = "magazine" if _MAGAZINE.search(title.words) else "chapter"
        elif is_church(self.fields.get("publisher", "")) and not imprint:
            self.kind = "other"
        elif "publisher" in self.fields:
            self.kind = "book"
        else:
            self.date(after)
            issued = self.fields.get("issued", {})
            is_issue = "issue" in self.fields or "season" in issued
            if is_issue or len(issued.get("date-parts", [[]])[0]) > 1:
                self.kind = "newspaper" if _NEWSPAPER.search(title.words) else "magazine"
                self.fields["container-title"] = self.fields.pop("title")
                start, end = self.unread
                # "Rules for All, Harbor Magazine, May 1994": a piece without an author.
                self.put("title", self.left[start:end].strip(" ,.;:"))
                self.take(start, end)
                self.is_clear = self.is_clear and "author" not in self.fields
            elif "URL" in self.fields and "author" not in self.fields:
                self.kind = "website"
            else:
                self.kind = "book"
        self.date(after)
        self.is_full = self.is_full or imprint or "issued" in self.fields

    # --- the parts of it

    def sentence_end(self, start: int) -> int:
        return max(start, self.limit)

    def next_chunk(self, start: int) -> str:
        """The first words up to a comma that could be the name of something."""
        # What was taken out left more than one space, and ends it too.
        chunk = r"[^,;()\s\"\u201c\u201d](?:[^,;()\s\"\u201c\u201d]|\s(?!\s))*"
        for found in re.finditer(chunk, self.left[start : self.sentence_end(start)]):
            words = found[0].strip(" .:")
            if words.lower().startswith("in "):
                words = words[3:]
            is_number = re.fullmatch(r"[\dIVXLC.\s-]+", words)
            if words and words[0].isupper() and not is_number and words.lower() not in _DAYS:
                self.take(start + found.start(), start + found.end())
                return words
        return ""

    def volume_and_issue(self, start: int) -> None:
        end = self.sentence_end(start)
        if volumes := _VOLUMES.search(self.left, start, end):
            self.put("number-of-volumes", volumes[1])
            self.take(*volumes.span())
        if volume := _VOLUME.search(self.left, start, end):
            self.put("volume", volume[1])
            self.take(*volume.span())
        elif bare := _BARE_VOLUME.match(self.left, start, end):
            self.put("volume", bare[1])
            self.put("issue", bare[2] or bare[3])
            self.take(*bare.span())
        if issue := _ISSUE.search(self.left, start, end):
            self.put("issue", issue[1])
            self.take(*issue.span())

    def edition_and_people(self, start: int) -> None:
        end = self.sentence_end(start)
        if edition := _EDITION.search(self.left, start, end):
            self.put("edition", _edition(edition[1]))
            self.take(*edition.span())
        for role, expression in _ROLES:
            if found := expression.search(self.left, start, end):
                stop = self.names_end(found.end(), end)
                words = self.left[found.end() : stop]
                if is_name(words):
                    names, clear = names_in(words)
                    self.put(role, names, guess=not clear)
                    self.take(found.start(), stop)

    def names_end(self, start: int, end: int) -> int:
        """Where names end that stand among other things: "ed. Ann Lee, Max Poe, and Jo Ray, 45"."""
        for sign in re.finditer(r"[(;:\d\[]|\.(?=\s)|,", self.left[start:end]):
            at = start + sign.start()
            if sign[0] == "." and re.search(r"(?:\b\w|\b(?:Jr|Sr))$", self.left[start:at]):
                continue
            following = self.left[at + 1 : at + 100]
            if sign[0] == "," and re.match(
                r"\s?(?:and|&|Jr|Sr)\b|(?:\s[A-Z][\w.'\u2019-]*){1,4},?\s(?:and|&)\s", following
            ):
                continue
            return at
        return end

    def imprint(self, start: int, only_with_place: bool = False) -> bool:
        """The publisher and the year, in brackets or, as in a bibliography, without."""
        end = self.sentence_end(start)
        for bracket in _BRACKET.finditer(self.left, start, end):
            if self.bracketed(bracket[1], only_with_place):
                self.take(*bracket.span())
                return True
        # Not where an article came out on a certain day: "Town Gazette, May 4, 1950".
        blanked = undated(self.left[start:end])
        begin = len(blanked) - len(blanked.lstrip(" .,;"))
        found = _IMPRINT.match(blanked, begin)
        if not found or "\0" in found[0] or (only_with_place and not found[1]):
            return False
        place, publisher = (found[1] or "").strip(" .,"), found[2].strip(" .,")
        place, _, again = place.partition(": ")
        if again and again not in place:
            return False  # "Florida: Florida:" is a slip, and any other is not a place
        if not is_name(publisher) or (place and not is_name(place)):
            return False
        self.put("publisher-place", place)
        self.put("publisher", publisher, guess="," in publisher and not place)
        self.year(found[4], bool(found[3]))
        self.take(start + begin, start + found.end())
        return True

    def bracketed(self, words: str, only_with_place: bool) -> bool:
        dates = dates_in(words)
        year = _YEAR_AT_END.search(words)
        place, colon, publisher = words.partition(":")
        if only_with_place and not colon:
            return False
        if dates and not re.search(r"\w", words[: dates[0].start] + words[dates[0].end :]):
            self.put("issued", dates[0].value)
            return True
        undated = _NO_DATE.search(words)
        if dates or not (year or colon or undated):
            return False
        rest = publisher if colon else words
        if year:
            rest = rest[: len(rest) - (len(words) - year.start())]
            self.year(year[2], bool(year[1]) and "\u00a9" not in year[1] and year[1] != "c")
        elif undated:
            rest = _NO_DATE.sub("", rest)
        rest, place = rest.strip(" ,.;"), place.strip(" ,.;") if colon else ""
        for name, value in (("publisher-place", place), ("publisher", rest)):
            if value and not re.search(r"\d", value):
                self.put(name, value, guess=bool(place and _PUBLISHER.search(place)))
            elif value:
                self.is_clear = False
        return True

    def year(self, year: str, is_about: bool) -> None:
        self.put("issued", {"date-parts": [[int(year)]]} | ({"circa": True} if is_about else {}))

    def date(self, start: int) -> None:
        """A date, or only a year if nothing else stands with it."""
        if "issued" in self.fields:
            return
        end = self.sentence_end(start)
        dates = dates_in(self.left[start:end])
        if dates:
            self.put("issued", dates[0].value)
            self.take(start + dates[0].start, start + dates[0].end)
        elif year := re.search(
            rf"(?<!p\.\s)(?<!pp\.\s)(?:^|[\s,(])(c(?:a|irca)?\.?\s)?({YEAR})(?=[\s,.);:]|$)",
            self.left[start:end],
        ):
            self.year(year[2], bool(year[1]))
            self.take(start + year.start(), start + year.end())

    def find_place(self, start: int) -> None:
        """The page, after everything that is known of the source."""
        end = self.sentence_end(start)
        after = min(max(start, self.core_end(start)), end)
        found = place_in(self.left, after, end, "issued" in self.fields)
        if found is None and after > start:
            found = place_in(self.left, start, end, "issued" in self.fields)
        if found is None:
            found = last_number(self.left, start, end)
            # "location 455" is no page.
            if found and self.left[: found.start].rstrip()[-1:] not in (",", ")", ":"):
                found = None
        if found is None:
            return
        self.take(found.start, found.end)
        if self.is_entry:
            # Here it says which pages of the larger work it has.
            if found.type == "page" and self.kind in (
                "journal",
                "chapter",
                "magazine",
                "newspaper",
            ):
                self.put("page", found.value)
            else:
                self.is_clear = False
        else:
            self.place = found

    def core_end(self, start: int) -> int:
        """The end of what was taken, addresses left out, as a page may stand before one."""
        first = min((each.start for each in addresses_in(self.text.words)), default=len(self.left))
        accessed = _ACCESSED.search(self.text.words)
        if accessed:
            first = min(first, accessed.start())
        taken = [
            at + 1
            for at, (now, was) in enumerate(zip(self.left[:first], self.text.words, strict=False))
            if now != was
        ]
        return max([start, *taken[-1:]])

    # --- a citation that does not show which words are a title

    def untitled(self) -> None:
        # First, as "Clap your drum" after "Tarn, Peter." looks like a remark.
        if self.is_entry and not _INTERVIEW.search(self.left) and self.listed():
            return
        if remark := _REMARK.search(self.left, 0, self.limit):
            self.limit = remark.start() + 1
        lead = _LEAD.match(self.left.lstrip(" .(")) if not self.is_entry else None
        start = len(self.left) - len(self.left.lstrip(" .(")) + lead.end() if lead else 0
        head = self.left[start : self.limit]
        if _INTERVIEW.search(head) and self.interview(start, self.limit):
            self.take_date_and_archive(start)
            return
        if self.letter(start):
            self.take_date_and_archive(start)
            return
        if self.printed(start) or self.issue_or_record(start):
            self.find_place(self.done)
            return
        if _BOX.search(head) and self.paper(start):
            return
        if lowercase_words(head) > 1 and not self.is_full and not self.is_entry:
            return  # a sentence
        self.short(start)

    def take_date_and_archive(self, start: int) -> None:
        self.date(start)
        end = self.sentence_end(start)
        if box := _BOX.search(self.left, start, end):
            self.put("archive_location", box[0])
            self.take(*box.span())
        for name, expression in (("archive_collection", _COLLECTION), ("archive", _KEEPER)):
            for chunk in re.finditer(r"[^,;()]+", self.left[start:end]):
                if expression.search(chunk[0]) and is_name(chunk[0]) and name not in self.fields:
                    self.put(name, chunk[0].strip(" ."))
                    self.take(start + chunk.start(), start + chunk.end())
        self.is_full = self.is_full or "issued" in self.fields
        self.find_place(start)

    def interview(self, start: int, end: int) -> bool:
        """ "Ann Lee, interview by Max Poe", "Interview with Ann Lee", or "Ann Lee Interview"."""
        words = self.left[start:end]
        word = _INTERVIEW.search(words)
        assert word
        before = words[: word.start()].strip(" ,.;:(")
        after = re.match(
            r"\s?(?:(by|with|of|,)\s)?([^,;.()\d]{0,80}(?:\b[A-Z]\.[^,;.()\d]{1,60}){0,3})",
            words[word.end() :],
        )
        assert after
        link, other = after[1] or "", after[2].strip(" ,.")
        by = re.split(r"\sby\s", other, maxsplit=1)
        by_author = re.fullmatch(r"(?:the\s)?author(?:['\u2019]s)?", before, re.IGNORECASE)
        fields: dict[str, Any] = {}
        clear = True

        def person(role: str, name: str) -> bool:
            nonlocal clear
            if re.fullmatch(r"(?:the\s)?author", name, re.IGNORECASE):
                fields[role] = [{"literal": THE_AUTHOR}]
                return True
            if not is_name(name) or is_thing(name):
                return False
            fields[role], is_clear = names_in(name)
            clear = clear and is_clear
            return True

        if before and not by_author:
            if not person("author", before):
                return False
            if link not in ("", ",") and other and not person("interviewer", other):
                return False
        elif link in ("with", "of", ",") and other:
            if not person("author", by[0]) or (len(by) > 1 and not person("interviewer", by[1])):
                return False
            if by_author:
                fields["interviewer"] = [{"literal": THE_AUTHOR}]
        else:
            return False
        self.kind = "interview"
        for name, value in fields.items():
            self.put(name, value, guess=not clear)
        if word[1]:
            self.put("medium", word[1].lower())
        self.is_full = self.is_full or "interviewer" in fields
        self.take(
            start, start + word.end() + (after.end() if link not in ("", ",") or not before else 0)
        )
        return True

    def letter(self, start: int) -> bool:
        """ "Ann Lee to Max Poe, May 4, 1950", with or without saying that it is a letter."""
        words = self.left[start : self.limit]
        dates = dates_in(words)
        until = min([len(words), *(each.start for each in dates)])
        head = words[:until]
        word = _LETTER.search(head)
        to = re.search(r"\bto\s", head)
        by = re.search(r"\bfrom\s", head)
        if not (word or (to and dates)) or (not to and not by and not dates):
            return False
        ends = [found.start() for found in (word, to, by) if found]
        names = {"author": head[: min(ends)]}
        if word and to and not names["author"].strip(" ,(") and word.end() < to.start():
            names["author"] = head[word.end() : to.start()]  # "Letter, Hob Vance to ..."
        for role, link in (("recipient", to), ("author", by)):
            if link:
                stop = min([len(head), *(end for end in ends if end > link.start())])
                names[role] = re.split(r"[,;(]", head[link.end() : stop])[0]
        found = {}
        for role, name in names.items():
            name = name.strip(" ,.;:(")
            if re.fullmatch(r"(?:the\s)?author", name, re.IGNORECASE):
                found[role] = ([{"literal": THE_AUTHOR}], True)
            elif name and is_name(name) and not is_thing(name):
                found[role] = names_in(name)
            elif name:
                return False
        if not found:
            return False
        self.kind = "letter"
        for role, (people, clear) in found.items():
            self.put(role, people, guess=not clear)
        if word and word[1].lower() != "letter":
            self.put("genre", word[1].lower())
        last = max(
            [word.end() if word else 0]
            + [
                link.end() + len(re.split(r"[,;(]", head[link.end() :])[0])
                for link in (to, by)
                if link
            ]
        )
        self.take(start, start + last)
        return True

    def listed(self) -> bool:
        """ "Oren, Tilda. The Mill Road. Dunmere: Larkfield Press, 1987." without any italics."""
        ends = [found.end() for found in _TITLE_END.finditer(self.left)]
        start = name_in_front(self.left)
        if not start and ends and is_name(self.left[: ends[0]]):
            start = ends[0]  # a group
        for end in [end for end in ends if start and end > start][:6]:
            if not self.imprint_after(end):
                continue
            self.put("author", names_in(self.left[:start], self.is_entry)[0])
            title = self.left[start:end].strip(" .,;:")
            self.put("title", self.without_edition(title), guess=True)
            self.kind = "book"
            self.take(0, end)
            return True
        return False

    def imprint_after(self, end: int) -> bool:
        """Takes the edition, people, and publisher that stand here, or nothing at all."""
        left, fields, is_clear = self.left, dict(self.fields), self.is_clear
        self.edition_and_people(end)
        if self.imprint(end):
            return True
        self.left, self.fields, self.is_clear = left, fields, is_clear
        return False

    def printed(self, start: int) -> bool:
        """A book whose title has no italics. Its brackets show where the title ends."""
        end = self.limit
        brackets = [
            each
            for each in _BRACKET.finditer(self.left, start, end)
            if _YEAR_AT_END.search(each[1]) and ("," in each[1] or ":" in each[1])
        ]
        if not brackets:
            return False
        head = self.left[start : brackets[0].start()]
        people, comma, title = head.partition(", ")
        if at := name_in_front(head):
            people, title = head[:at], head[at:]
            self.is_open = is_either_way(people)
        elif not comma or not is_name(people) or not re.search(r"\w", title):
            people, title = "", head
        self.kind = "book"
        self.is_clear = False
        self.edition_and_people(start)
        if edition := _EDITION.search(title):
            title = title[: edition.start()]
        if people:
            self.put("author", names_in(people, self.is_entry)[0])
        self.put("title", title.strip(" ,.;:"))
        self.bracketed(brackets[0][1], False)
        self.take(start, brackets[0].end())
        self.is_full = True
        return True

    def issue_or_record(self, start: int) -> bool:
        """An issue of a newsletter, or minutes, by its date."""
        dates = dates_in(self.left[start : self.limit])
        if not dates:
            return False
        head = self.left[start : start + dates[0].start].strip(" ,.;:(")
        if not is_name(re.sub(r"\b(?:minutes|register|bulletin|program|newsletter)\b", "A", head)):
            return False
        if _PERIODICAL.search(head) and not re.search(r"\bbulletin\b", head):
            self.kind = "magazine"
            self.put("container-title", head, guess=True)
        elif _RECORD.search(head):
            self.kind = "church_record"
            self.put("title", head, guess=True)
        else:
            return False
        self.take(start, start + dates[0].start)
        self.date(start)
        self.is_full = True
        self.take_date_and_archive(start)
        return True

    def paper(self, start: int) -> bool:
        """ "Ada Finch, Diary, Box 4, Folder 1, Oren Papers, Dunmere Archives"."""
        self.take_date_and_archive(start)
        self.kind = "archive"
        chunks = [each.strip(" .") for each in re.split(r"[,;()]", self.left[start : self.limit])]
        chunks = [each for each in chunks if re.search(r"[^\W\d_]", each)]
        if len(chunks) > 1 and is_name(chunks[0]) and not GROUP.search(chunks[0]):
            self.put("author", names_in(chunks.pop(0))[0])
        # Without a name of its own it is all that is kept there.
        whole = self.fields.get("archive_collection") or self.fields.get("archive", "")
        self.put("title", chunks[0] if chunks else whole, guess=True)
        self.is_full = "title" in self.fields
        self.done = max(self.done, self.limit)
        return self.is_full

    def short(self, start: int) -> None:
        """ "Lee, 45", "Lee, History, 45", or a page on the web with its name before it."""
        self.is_clear = self.is_clear and self.is_full
        if self.is_full:
            self.date(start)
        end = self.limit
        # Without a comma too, as in "Lee 45".
        name = re.match(r"[^,;:.(\d]{1,80}", self.left[start:end])
        place = None
        if not self.is_entry:
            place = self.short_place(start + (len(name[0].rstrip()) if name else 0), end)
        if place:
            self.place = place
            self.take(place.start, place.end)
            end = place.start
        if edition := _EDITION.search(self.left, start, end):
            self.put("edition", _edition(edition[1]))
            self.take(*edition.span())
        if not self.is_full:
            self.date(start)
        if medium := _MEDIUM_AT_END.search(self.left[start:end]):
            self.put("medium", medium[1] or medium[2])
            self.take(start + medium.start(), start + medium.end())
        if cited := _CITED_BEFORE.search(self.left, start, end):
            self.take(*cited.span())
        chunks = [
            each.strip(" .;:()")
            for each in re.split(r",\s?|(?<=[a-z]{3})\.\s", self.left[start:end])
        ]
        chunks = [each for each in chunks if re.search(r"[^\W\d_]", each)]
        if "URL" in self.fields:
            chunks = [each for each in chunks if not each[0].islower()]  # "posted by"
        self.done = max(self.done, end)
        if not chunks:
            self.kind = "website" if "URL" in self.fields else "other"
            return
        self.is_clear = False
        if self.is_entry and (at := name_in_front(self.left[start:end])):
            chunks = [self.left[start:][:at].strip(" ,"), self.left[start + at : end].strip(" .,")]
        first, *rest = chunks
        suffixed = [each for each in rest if not SUFFIX.fullmatch(each)]
        is_person = is_name(first) and not is_thing(first) and not GROUP.search(first)
        if is_person and len(first.split()) < 5:
            if len(chunks) == 1 and "URL" in self.fields:
                self.put("title", first)
            else:
                self.put("author", names_in(first)[0])
                self.put("title", ", ".join(suffixed[:1]))
                if len(suffixed) > 1 and is_church_name(suffixed[1]):
                    self.put("publisher", suffixed[1])
        else:
            self.put("title", first)
            if "URL" in self.fields and suffixed:
                self.put("container-title", suffixed[0])
            elif suffixed and is_church(suffixed[0]):
                self.put("publisher", suffixed[0])
        is_page = place is not None and place.type == "page"
        self.kind = "website" if "URL" in self.fields else "book" if is_page else "other"

    def short_place(self, start: int, end: int) -> Place | None:
        """The last thing that could be a place, as a title may hold numbers of its own."""
        found = None
        for comma in re.finditer(r"[,\s]", self.left[start:end]):
            at = start + comma.start()
            if at + 1 < end and self.left[at + 1] not in " ,":
                rest = place_in(self.left, at, end, may_be_year=False)
                if rest and (
                    rest.type != "page" or not re.search(r"\w", self.left[rest.end : end])
                ):
                    found = rest
                break
        if found:
            return found
        return last_number(self.left, start, end)


# --- several in one note

_NEXT = re.compile(r";\s|[.]\s(?=(?:see|cf\.|also|quoted in)\s)", re.IGNORECASE)


def split(text: Typed) -> list[tuple[int, Typed]]:
    """The parts of a note that could each be a citation, and where each begins."""
    cuts = [0]
    quotes = 0
    depth = 0
    after = {found.end() for found in _NEXT.finditer(text.words)}
    for at, char in enumerate(text.words):
        if at in after and quotes % 2 == 0 and depth <= 0:
            cuts.append(at)
        quotes += char in '"\u201c\u201d'
        depth += (char in "([") - (char in ")]")
    cuts.append(len(text.words))
    return [(start, part(text, start, end)) for start, end in pairwise(cuts)]


def part(text: Typed, start: int, end: int) -> Typed:
    spans = [(max(a, start) - start, min(b, end) - start) for a, b in text.italics]
    return Typed(text.words[start:end], tuple((a, b) for a, b in spans if a < b))
