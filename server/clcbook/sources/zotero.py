"""Sources from Zotero's CSL JSON, and back into it.

What comes in was written by another program or by hand, so anything may stand anywhere in it.
What a source can hold is kept, and the fields that it cannot hold are named.
"""

import json
import math
import re
import unicodedata
from base64 import b32encode
from collections.abc import Iterable
from dataclasses import asdict, dataclass
from datetime import date
from hashlib import sha256
from typing import Any

from clcbook.models import Source
from clcbook.sources.fields import (
    DATES,
    MOST_NAMES,
    NAME_PARTS,
    NAMES,
    TEXTS,
    FieldsError,
    Json,
    check_note,
    clean,
    clean_field,
)
from clcbook.sources.store import Content

TITLE_LENGTH = 200

# Any other type becomes "other".
_KINDS = {
    "book": "book",
    "chapter": "chapter",
    "entry": "chapter",
    "entry-dictionary": "chapter",
    "entry-encyclopedia": "chapter",
    "paper-conference": "chapter",
    "article-journal": "journal",
    "article-magazine": "magazine",
    "article-newspaper": "newspaper",
    "personal_communication": "letter",
    "speech": "sermon",
    "interview": "interview",
    "manuscript": "archive",
    "webpage": "website",
    "post": "website",
    "post-weblog": "website",
}
# As in citations/src/item.ts.
_TYPES = {
    "book": "book",
    "chapter": "chapter",
    "journal": "article-journal",
    "magazine": "article-magazine",
    "newspaper": "article-newspaper",
    "letter": "personal_communication",
    "sermon": "speech",
    "interview": "interview",
    "church_record": "document",
    "archive": "manuscript",
    "website": "webpage",
    "other": "document",
}
_SEASONS = {"spring": 1, "summer": 2, "autumn": 3, "fall": 3, "winter": 4}
_SEASONS |= {str(number): number for number in range(1, 5)}
_SEASON_WORDS = {1: "Spring", 2: "Summer", 3: "Autumn", 4: "Winter"}  # as Zotero writes them

_MONTHS = (
    *("January", "February", "March", "April", "May", "June", "July"),
    *("August", "September", "October", "November", "December"),
)
_ABOUT = {"circa", "ca", "c", "about", "around", "approximately"}
_TO = {"to", "until", "through"}
_ERA = re.compile(r"\b(?:(b\.?\s?c(?:\.?\s?e)?)|a\.?\s?d|c\.?\s?e)\b")
_WORD = re.compile(r"[^\W_]+")

# What follows the last comma of a given name, if it is a suffix. Zotero has no field for one.
_SUFFIX = re.compile(r"(?:(?i:jr|sr|junior|senior|esq)|2nd|3rd|4th|II|III|IV|V|VI|VII|VIII|IX)\.?")

# How Zotero says what a part of a title looks like. Any other "<" is a sign of the title.
_TAG = re.compile(r"<(/?)(i|b|sup|sub|sc|span)(?:\s[^<>]*)?>", re.IGNORECASE)
_NEW_LINE = re.compile(r"[\t\n\v\f\r\x85]\s*")
_DAY = r"\d{4}(?:-\d{1,2}){0,2}"
_RAW_DATE = re.compile(rf"{_DAY}(?:/{_DAY})?", re.ASCII)

# What a source is called, the best first. The short title is never kept.
_CALLED_BY = ("title", "title-short", "shortTitle", "container-title", "event-title", "event")


@dataclass(frozen=True)
class Read:
    """What an item of Zotero is as a source."""

    content: Content | None  # None if nothing could find it
    key: str | None
    title: str  # what to call it, also when it has no content
    left_out: list[str]  # the fields whose value could not be kept, and "note"


# --- from Zotero


def read(item: object) -> Read:
    """Never raises, whatever the item is."""
    if not isinstance(item, dict):
        return Read(None, None, "", [])
    given = dict(item)
    if _is_empty(given.get("event-title")):
        given["event-title"] = given.get("event")  # its name before CSL 1.0.2
    fields: Json = {}
    left_out: list[str] = []
    room = MOST_NAMES
    for field in (*TEXTS, *NAMES, *DATES):
        value = given.get(field)
        found: Any
        if field in NAMES:
            found, whole = _names(value, room)
            room -= len(found)
        elif field in DATES:
            found, whole = _date(value)
        else:
            found, whole = _field(field, value)
        if found:
            fields[field] = found
        if not whole:
            left_out.append(field)
    note, whole = _note(given.get("note"))
    if not whole:
        left_out.append("note")

    kind = _kind(given.get("type"), fields)
    # Zotero writes the one place of a book under both names.
    if kind != "sermon" and fields.get("event-place") == fields.get("publisher-place"):
        fields.pop("event-place", None)
    title = _title(given, fields)
    try:
        content = Content(kind, clean(kind, fields), note, always_listed=False)
    except FieldsError:
        return Read(None, None, title, left_out)
    return Read(content, _key(content), title, left_out)


def _is_empty(value: object) -> bool:
    return value is None or value == "" or value == [] or value == {}


def _plain(value: object, refused: tuple[str, ...]) -> tuple[str, bool]:
    """A text, also from a number, without the characters of these categories, and whether that
    is all of it."""
    if _is_empty(value):
        return "", True
    if isinstance(value, int | float) and not isinstance(value, bool) and abs(value) < math.inf:
        try:
            value = str(value)
        except ValueError:  # it has thousands of digits
            return "", False
    if not isinstance(value, str):
        return "", False
    text = "".join(char for char in value if unicodedata.category(char) not in refused)
    return text, text == value


def _line(value: object) -> tuple[str, bool]:
    if isinstance(value, str):
        value = _NEW_LINE.sub(" ", value)
    text, whole = _plain(value, ("Cc", "Cs"))
    return text.strip(), whole


def _untagged(text: str) -> str:
    """Without the tags that are in pairs. One without its other half may be a word of a title."""
    opened: dict[str, list[re.Match[str]]] = {}
    paired: list[tuple[int, int]] = []
    for tag in _TAG.finditer(text):
        before = opened.setdefault(tag[2].lower(), [])
        if not tag[1]:
            before.append(tag)
        elif before:
            paired += [before.pop().span(), tag.span()]
    kept, at = [], 0
    for start, end in sorted(paired):
        kept.append(text[at:start])
        at = end
    return "".join([*kept, text[at:]]).strip()


def _field(field: str, value: object) -> tuple[Any, bool]:
    """What is kept of a text, and whether that is all of it."""
    text, whole = _line(value)
    if field not in ("URL", "DOI"):
        text = _untagged(text)
    try:
        return clean_field(field, text), whole
    except FieldsError:
        return "", False


def _words(text: str) -> list[str]:
    return _WORD.findall(text.casefold())


# --- names from Zotero


def _names(value: object, room: int) -> tuple[list[Json], bool]:
    """The names that can be kept, at most so many, and whether those are all."""
    if _is_empty(value):
        return [], True
    if not isinstance(value, list):
        return [], False
    found: list[Json] = []
    whole = True
    for one in value:
        name, is_all = _name(one)
        whole = whole and is_all
        try:
            found += clean_field("author", [name])
        except FieldsError:
            whole = False
    return found[:room], whole and len(found) <= room


def _name(value: object) -> tuple[Json, bool]:
    if not isinstance(value, dict):
        return {}, False
    lines = {part: _line(value.get(part)) for part in (*NAME_PARTS, "literal")}
    whole = all(is_all for _, is_all in lines.values())
    name = {part: words for part, (line, _) in lines.items() if (words := _untagged(line))}
    literal = name.pop("literal", "")
    if "family" not in name and "given" not in name and literal:
        return {"literal": literal}, whole and not name
    if not set(_words(literal)) <= set(_words(" ".join(name.values()))):
        whole = False
    last = "given" if "given" in name else "family"
    words, _, suffix = (part.strip() for part in name.get(last, "").rpartition(","))
    if words and "suffix" not in name and _SUFFIX.fullmatch(suffix):
        name |= {last: words, "suffix": suffix}
    return name, whole


# --- dates from Zotero


def _date(value: object) -> tuple[Json, bool]:
    """What can be kept of a date, and whether that is all of it."""
    if _is_empty(value):
        return {}, True
    given = value if isinstance(value, dict) else {"raw": value}
    days, whole = _days(given.get("date-parts"))
    lines = [_line(given.get(name)) for name in ("season", "literal", "raw")]
    (season, _), (literal, _), (raw, _) = lines
    words = literal or raw
    if words and not whole:
        days = []  # the words say all of it
    if not days and _RAW_DATE.fullmatch(raw):
        read, is_all = _days([day.split("-") for day in raw.split("/")])
        if is_all:
            days, words = read, literal
    circa = given.get("circa") in (True, "1", "true")
    if days:
        found, is_all = _with_words(days, season, words, circa)
    else:
        found, said = {"literal": words}, set(_words(words))
        is_all = set(_words(season)) <= said and not (circa and said.isdisjoint(_ABOUT))
    try:
        return clean_field("issued", found), whole and is_all and all(line[1] for line in lines)
    except FieldsError:
        return {}, False


def _with_words(days: list[list[int]], season: str, words: str, circa: bool) -> tuple[Json, bool]:
    """A date in numbers with what the words beside it say. Zotero puts into `season` whatever is
    left over from a date: "circa", or the end of a range."""
    more: Json = {}
    if season in _SEASONS:  # also a number, which is none of the date
        more["season"] = _SEASONS[season]
        season = ""
    beside = f"{season} {words}".casefold()
    whole = "?" not in beside and "~" not in beside
    is_before_christ = any(era[1] for era in _ERA.finditer(beside))
    said = {str(abs(number)) for day in days for number in day}
    for month in (_MONTHS[day[1] - 1].lower() for day in days if len(day) > 1):
        said |= {month, month[:3]}
    left = _words(_ERA.sub(" ", beside))
    # "reprinted 1987" is not the end of anything.
    may_end = all(
        word.isdigit() or word in said | _ABOUT | _TO or word in _SEASONS for word in left
    )
    for word in left:
        if word.lstrip("0") in said:
            continue
        if word in _ABOUT:
            circa = True
        elif word.isalpha() and more.get("season", _SEASONS.get(word)) == _SEASONS.get(word, 0):
            more["season"] = _SEASONS[word]
        elif word in _TO and may_end:
            continue
        elif (
            may_end
            and len(days) == 1
            and re.fullmatch("[1-9][0-9]{3}", word)
            and int(word) > days[0][0]
        ):
            days = [*days, [int(word)]]
            said.add(word)
        else:
            whole = False
    if is_before_christ:
        days = [[-abs(day[0]), *day[1:]] for day in days]
    if days[0][0] < 0:
        start = [*(["about"] if circa else []), *(_SEASON_WORDS[n] for n in more.values())]
        return {"literal": " ".join([*start, " to ".join(map(_day_words, days))])}, whole
    return {"date-parts": days, **more, **({"circa": True} if circa else {})}, whole


def _day_words(day: list[int]) -> str:
    """For a date before Christ, which the numbers of a source cannot say."""
    year, *rest = day
    said = f"{-year} BC" if year < 0 else f"AD {year}"
    if not rest:
        return said
    month = _MONTHS[rest[0] - 1]
    return f"{month} {rest[1]}, {said}" if len(rest) > 1 else f"{month} {said}"


def _days(value: object) -> tuple[list[list[int]], bool]:
    """The first day and perhaps the last one, and whether that is all that was said."""
    if _is_empty(value):
        return [], True
    if not isinstance(value, list):
        return [], False
    read = [_day(parts) for parts in value]
    whole = all(is_all for _, is_all in read)
    days = [day for day, _ in read]
    if not any(days):
        return [], whole
    if not days[0]:  # it has no beginning
        return [], False
    if len(days) == 1:
        return days, whole
    first, last = days[:2]
    shared = min(len(first), len(last))
    if not last or last[:shared] < first[:shared]:  # it has no end, or one before its beginning
        return [first], False
    return [first, last], whole and len(days) == 2


def _day(parts: object) -> tuple[list[int], bool]:
    """As much of a year, month, and day as there is, and whether that is all that was said."""
    if not isinstance(parts, list):
        return [], False
    # At most four digits, as Python refuses to read thousands of them.
    numbers = [
        int(part) if isinstance(part, str) and re.fullmatch(r"\s*-?[0-9]{1,4}\s*", part) else part
        for part in parts
    ]
    while numbers and (_is_empty(numbers[-1]) or numbers[-1] == 0):
        numbers.pop()
    for length in range(min(len(numbers), 3), 0, -1):
        if _is_day(numbers[:length]):
            return numbers[:length], length == len(numbers)
    return [], not numbers


def _is_day(numbers: list[Any]) -> bool:
    if any(type(number) is not int for number in numbers):
        return False
    year, *rest = numbers
    try:
        # Python has no years before 1. In 2000 there was a 29th of February.
        date(2000 if -10_000 < year < 0 else year, *rest, *[1] * (2 - len(rest)))
    except ValueError, OverflowError:
        return False
    return True


# --- the rest of an item


def _note(value: object) -> tuple[str, bool]:
    note, whole = _plain(value, ("Cs",))
    kept = note.replace("\0", "")
    try:
        check_note(kept)
    except FieldsError:
        return "", False
    return kept, whole and kept == note


def _kind(csl_type: object, fields: Json) -> str:
    """The kind for a type. One that has none here is told in `genre`, unless that says more."""
    if not isinstance(csl_type, str):
        return "other"
    if csl_type in _KINDS:
        return _KINDS[csl_type]
    if csl_type != "document" and "genre" not in fields:
        name = "book review" if csl_type == "review-book" else re.sub("[_-]", " ", csl_type)
        genre, _ = _field("genre", name)
        if genre:
            fields["genre"] = genre
    return "other"


def _title(given: Json, fields: Json) -> str:
    """What to call it, for a person who looks for it in Zotero."""
    texts = [_untagged(_line(given.get(name))[0]) for name in (*_CALLED_BY, "", *TEXTS)]
    texts[len(_CALLED_BY)] = _first_name(fields)
    return next(filter(None, texts), "")[:TITLE_LENGTH].strip()


def _key(content: Content) -> str:
    """Made from what it says, so that the same source has the same key in every file."""
    said = json.dumps(asdict(content), sort_keys=True)
    return b32encode(sha256(said.encode()).digest())[:12].decode().lower()


# --- the same source


def already_there(
    found: Iterable[Read], sources: Iterable[tuple[int, str, Json]]
) -> list[int | None]:
    """For each, the source that has its key, or else the first that is known by the same."""
    by_key: dict[str, int] = {}
    by_words: dict[object, int] = {}
    for source_id, key, fields in sources:
        by_key[key] = source_id
        if (known := known_by(fields)) is not None:
            by_words.setdefault(known, source_id)
    return [
        None
        if one.content is None or one.key is None
        else by_key.get(one.key) or by_words.get(known_by(one.content.fields))
        for one in found
    ]


def known_by(fields: Json) -> tuple[str, ...] | None:
    """Title, first name, and year, without letter case and signs. A letter often has no title: then
    who wrote it, to whom, and the whole date, as two letters of one year are not the same. None if
    that is not enough to know it by."""
    name, issued = _bare(_first_name(fields)), fields.get("issued")
    if title := _bare(fields.get("title", "")):
        return title, name, _year(issued)
    if not name or not issued:
        return None
    others = [_bare(_first_name(fields, field)) for field in ("recipient", "interviewer")]
    whole_date = [str(issued.get(part)) for part in ("date-parts", "season", "circa")]
    return "", name, *others, *whole_date, _bare(issued.get("literal", ""))


def _bare(words: str) -> str:
    # Taken apart, a letter and the mark on it are two characters, and the mark is no letter.
    return "".join(filter(str.isalnum, unicodedata.normalize("NFKD", words.casefold())))


def _first_name(fields: Json, *among: str) -> str:
    name: Json = next((fields[field][0] for field in among or NAMES if fields.get(field)), {})
    parts = ("literal", "given", "dropping-particle", "non-dropping-particle", "family", "suffix")
    return " ".join(name[part] for part in parts if part in name)


def _year(date: Json | None) -> str:
    if not date:
        return ""
    if "date-parts" in date:
        return str(date["date-parts"][0][0])
    year = re.search(r"\d{4}", date["literal"])
    return year[0] if year else _bare(date["literal"])


# --- to Zotero


def to_items(sources: Iterable[Source]) -> list[Json]:
    """The sources as Zotero reads them, without those that were removed."""
    return [_item(source) for source in sources if source.removed_at is None]


def _item(source: Source) -> Json:
    item: Json = {"id": str(source.id), "type": _TYPES[source.kind], **source.fields}
    for field in NAMES:
        if field in item:
            item[field] = [_sent_name(name) for name in item[field]]
    for field in DATES:
        if "season" in item.get(field, {}):
            item[field] = item[field] | {"season": _SEASON_WORDS[item[field]["season"]]}
    if source.note:
        item["note"] = source.note
    return item


def _sent_name(name: Json) -> Json:
    """As Zotero holds a name. It reads `family` and `given`, or `literal`, and nothing else."""
    if "literal" in name:
        return name
    particles = ("dropping-particle", "non-dropping-particle", "family")
    sent = {
        "family": " ".join(name[part] for part in particles if part in name),
        "given": name.get("given", ""),
    }
    if "suffix" in name:
        sent["given" if sent["given"] else "family"] += f", {name['suffix']}"
    return {part: words for part, words in sent.items() if words}


def written(sources: Iterable[Source]) -> bytes:
    """The file for Zotero, in the form that Zotero gives its own."""
    return json.dumps(to_items(sources), ensure_ascii=False, indent="\t").encode()
