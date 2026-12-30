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

# How Zotero says what a part of a title looks like. Any other "<" is a sign of the title.
_TAG = re.compile(r'</?(?:i|b|sup|sub|sc|span)>|<span (?:class|style)="[^"<>]*">')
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


def _plain(value: object) -> str:
    """A text, also from a number."""
    if _is_empty(value):
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, int | float) and not isinstance(value, bool) and abs(value) < math.inf:
        try:
            return str(value)
        except ValueError:  # it has thousands of digits
            raise FieldsError("not a text") from None
    raise FieldsError("not a text")


def _line(value: object) -> str:
    return _NEW_LINE.sub(" ", _plain(value)).strip()


def _field(field: str, value: object) -> tuple[Any, bool]:
    """What is kept of a text, and whether that is all of it."""
    try:
        text = _line(value)
        if field not in ("URL", "DOI"):
            text = _TAG.sub("", text)
        return clean_field(field, text), True
    except FieldsError:
        return "", False


def _names(value: object, room: int) -> tuple[list[Json], bool]:
    """The names that can be kept, at most so many, and whether those are all."""
    if _is_empty(value):
        return [], True
    if not isinstance(value, list):
        return [], False
    found: list[Json] = []
    whole = True
    for name in value:
        try:
            found += clean_field("author", [_name(name)])
        except FieldsError:
            whole = False
    return found[:room], whole and len(found) <= room


def _name(value: object) -> Json:
    if not isinstance(value, dict):
        raise FieldsError("not a name")
    name = {part: words for part in NAME_PARTS if (words := _line(value.get(part)))}
    if "family" not in name and "given" not in name and (words := _line(value.get("literal"))):
        return {"literal": words}
    return name


def _date(value: object) -> tuple[Json, bool]:
    """What can be kept of a date, and whether that is all of it."""
    if _is_empty(value):
        return {}, True
    given = value if isinstance(value, dict) else {"raw": value}
    parts, whole = _date_parts(given.get("date-parts"))
    try:
        raw = _line(given.get("raw"))
        words = _line(given.get("literal")) or raw
        if not parts and _RAW_DATE.fullmatch(raw):
            parts, _ = _date_parts([day.split("-") for day in raw.split("/")])
        season = _line(given.get("season")).lower()
    except FieldsError:
        # One of these is no text. What the numbers say is still a date.
        words = season = ""
        whole = False
    circa = given.get("circa") in (True, "1", "true")
    if parts:
        found: Json = {"date-parts": parts}
        if season in _SEASONS:
            found["season"] = _SEASONS[season]
        elif season:
            whole = False
        if circa:
            found["circa"] = True
    else:
        found = {"literal": words}
        whole = whole and not season and not circa
    try:
        return clean_field("issued", found), whole
    except FieldsError:
        return {}, False


def _date_parts(value: object) -> tuple[list[list[int]], bool]:
    """The first day and perhaps the last one, and whether that is all that was said."""
    if _is_empty(value):
        return [], True
    if not isinstance(value, list) or not all(isinstance(parts, list) for parts in value):
        return [], False
    days = [_numbers(parts) for parts in value]
    if not any(days):
        return [], True
    whole = True
    if len(days) == 2 and not days[1]:  # it has no end
        del days[1]
        whole = False
    try:
        return clean_field("issued", {"date-parts": days})["date-parts"], whole
    except FieldsError:
        return [], False


def _numbers(parts: list[Any]) -> list[Any]:
    """A year, month, and day as numbers. What is none stays, and is refused with the date."""
    # At most four digits, as Python refuses to read thousands of them.
    found = [
        int(part) if isinstance(part, str) and re.fullmatch(r"\s*[0-9]{1,4}\s*", part) else part
        for part in parts
    ]
    while found and (_is_empty(found[-1]) or found[-1] == 0):
        found.pop()
    return found


def _note(value: object) -> tuple[str, bool]:
    try:
        note = _plain(value)
        check_note(note)
    except FieldsError:
        return "", False
    return note, True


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
    texts = [_shown(given.get(name)) for name in _CALLED_BY]
    rest = [_shown(given.get(name)) for name in TEXTS]
    return next((words for words in (*texts, _first_name(fields), *rest) if words), "")[
        :TITLE_LENGTH
    ].strip()


def _shown(value: object) -> str:
    """A text without the characters for which it may not have been kept."""
    try:
        text = _TAG.sub("", _line(value))
    except FieldsError:
        return ""
    return "".join(char for char in text if unicodedata.category(char) not in ("Cc", "Cs")).strip()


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


def known_by(fields: Json) -> tuple[str, str, str] | None:
    """Title, first name, and year, without letter case and signs. None if it has no title, as two
    letters that one person wrote in one year are not the same."""
    title = _bare(fields.get("title", ""))
    return (title, _bare(_first_name(fields)), _year(fields.get("issued"))) if title else None


def _bare(words: str) -> str:
    # Taken apart, a letter and the mark on it are two characters, and the mark is no letter.
    return "".join(filter(str.isalnum, unicodedata.normalize("NFKD", words.casefold())))


def _first_name(fields: Json) -> str:
    name: Json = next((fields[field][0] for field in NAMES if fields.get(field)), {})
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
    for field in DATES:
        if "season" in item.get(field, {}):
            item[field] = item[field] | {"season": _SEASON_WORDS[item[field]["season"]]}
    if source.note:
        item["note"] = source.note
    return item


def written(sources: Iterable[Source]) -> bytes:
    """The file for Zotero, in the form that Zotero gives its own."""
    return json.dumps(to_items(sources), ensure_ascii=False, indent="\t").encode()
