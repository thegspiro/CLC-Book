"""What a source may hold: named fields, whose names are those of CSL, the format Zotero uses.

Every field may stand in a source of any kind, so that changing the kind loses nothing.
"""

import re
import unicodedata
from datetime import date
from typing import Any

Json = dict[str, Any]

KINDS = (
    "book",
    "chapter",
    "journal",
    "magazine",
    "newspaper",
    "letter",
    "sermon",
    "interview",
    "church_record",
    "archive",
    "website",
    "other",
)
TEXTS = (
    "title",
    "container-title",  # the larger work: a journal, a newspaper, or the book of a chapter
    "collection-title",
    "publisher",
    "publisher-place",
    "edition",
    "volume",
    "issue",
    "page",
    "number",
    "number-of-volumes",
    "genre",
    "medium",
    "event-title",
    "event-place",
    "archive",
    "archive_collection",
    "archive_location",
    "archive-place",
    "DOI",
    "ISBN",
    "URL",
)
NAMES = ("author", "editor", "translator", "recipient", "interviewer")
DATES = ("issued", "accessed")
NAME_PARTS = ("family", "given", "suffix", "non-dropping-particle", "dropping-particle")

TEXT_LENGTH = 2_000
NOTE_LENGTH = 20_000
MOST_NAMES = 100  # in all of its fields together
# With something after it, as a bare "https://" leads nowhere, and without spaces.
_ADDRESS = re.compile(r"https?://[^\s/?#]\S*")


class FieldsError(ValueError):
    """These fields are not a source. The words never repeat what was typed."""


def clean(kind: str, fields: object) -> Json:
    """The fields as they are stored: trimmed, and without those that are empty."""
    if kind not in KINDS:
        raise FieldsError("not a kind of source")
    if not isinstance(fields, dict):
        raise FieldsError("fields need names")
    kept: Json = {}
    for field, value in fields.items():
        if found := clean_field(field, value):
            kept[field] = found
    if sum(len(kept.get(field, ())) for field in NAMES) > MOST_NAMES:
        raise FieldsError(f"at most {MOST_NAMES} names")
    if not any(field in kept for field in ("title", "container-title", "URL", *NAMES)):
        raise FieldsError("nothing could find it")
    return kept


def clean_field(field: str, value: object) -> Any:
    """One field as it is stored. It is empty if nothing is to be stored."""
    if field in TEXTS:
        text = _text(value)
        if field == "URL" and text and not _ADDRESS.fullmatch(text):
            raise FieldsError("an address begins with http:// or https:// and has no spaces")
        return text
    if field in NAMES:
        return _names(value)
    if field in DATES:
        return _date(value)
    raise FieldsError("not a field of a source")


def check_note(note: str, most: int = NOTE_LENGTH) -> None:
    """The note is stored as it was typed, so this only refuses what cannot be."""
    if len(note) > most:
        raise FieldsError(f"at most {most} characters")
    # Half a character, which the database cannot take.
    if "\0" in note or any("\ud800" <= char <= "\udfff" for char in note):
        raise FieldsError("a character that is not text")


def _text(value: object) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        raise FieldsError("not a text")
    value = value.strip()
    if len(value) > TEXT_LENGTH:
        raise FieldsError(f"at most {TEXT_LENGTH} characters")
    # Cs is half a character, which the database cannot take.
    if any(unicodedata.category(char) in ("Cc", "Cs") for char in value):
        raise FieldsError("a character that is not text")
    return value


def _names(value: object) -> list[Json]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise FieldsError("names are a list")
    return [name for name in map(_name, value) if name]


def _name(value: object) -> Json:
    if not isinstance(value, dict) or not value.keys() <= {*NAME_PARTS, "literal"}:
        raise FieldsError("not a name")
    name = {part: words for part, given in value.items() if (words := _text(given))}
    if "literal" in name:
        if len(name) > 1:
            raise FieldsError("the name of a group or of a person, not both")
    elif name and "family" not in name and "given" not in name:
        raise FieldsError("a name needs a first or a last name")
    return name


def _date(value: object) -> Json:
    if value is None:
        return {}
    if not isinstance(value, dict) or not value.keys() <= {
        "date-parts",
        "season",
        "circa",
        "literal",
    }:
        raise FieldsError("not a date")
    found: Json = {}
    if parts := _date_parts(value.get("date-parts")):
        found["date-parts"] = parts
    season, circa = value.get("season"), value.get("circa")
    if season is not None:
        if type(season) is not int or not 1 <= season <= 4:
            raise FieldsError("not a season")
        found["season"] = season
    if circa is not None and circa is not False:
        if circa is not True:
            raise FieldsError("about then, or not")
        found["circa"] = True
    if literal := _text(value.get("literal")):
        found["literal"] = literal
    if found and ("literal" in found) == ("date-parts" in found):
        raise FieldsError("a date in numbers or in words")
    if "literal" in found and len(found) > 1:
        raise FieldsError("words say the whole date")
    return found


def _date_parts(value: object) -> list[list[int]]:
    if value is None or value == [] or value == [[]]:
        return []
    if not isinstance(value, list) or len(value) > 2:
        raise FieldsError("a date, or a first and a last one")
    for parts in value:
        # type(), as True is an int too.
        if (
            not isinstance(parts, list)
            or not 1 <= len(parts) <= 3
            or any(type(part) is not int for part in parts)
        ):
            raise FieldsError("a year, a month, and a day")
        try:
            date(*parts, *[1] * (3 - len(parts)))  # its years are 1 to 9999
        except ValueError, OverflowError:
            raise FieldsError("there is no such day") from None
    if len(value) == 2:
        first, last = value
        # "May 1998 to 1998" ends in December, so only what both of them say is compared.
        shared = min(len(first), len(last))
        if last[:shared] < first[:shared]:
            raise FieldsError("it ends before it begins")
    return [list(parts) for parts in value]
