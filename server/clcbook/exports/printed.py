"""Which fields of a source are printed. The others stay with it from another kind it once was."""

from collections.abc import Iterator

from clcbook.sources.fields import DATES, NAMES, TEXTS, Json

_ALL = frozenset((*TEXTS, *NAMES, *DATES))
# Those that a source of each kind does not print. FIELDS_OF in citations/src/kinds.ts decides it,
# and a test compares the two.
_NOT_PRINTED = {
    "book": {
        "container-title",
        "issue",
        "page",
        "number",
        "event-title",
        "event-place",
        "archive",
        "archive_collection",
        "archive_location",
        "archive-place",
        "recipient",
        "interviewer",
    },
    "chapter": {
        "issue",
        "number",
        "event-title",
        "event-place",
        "archive",
        "archive_collection",
        "archive_location",
        "archive-place",
        "recipient",
        "interviewer",
    },
    "journal": {
        "collection-title",
        "publisher",
        "publisher-place",
        "edition",
        "number",
        "number-of-volumes",
        "event-title",
        "event-place",
        "archive",
        "archive_collection",
        "archive_location",
        "archive-place",
        "ISBN",
        "recipient",
        "interviewer",
    },
    "magazine": {
        "collection-title",
        "publisher",
        "publisher-place",
        "edition",
        "number",
        "number-of-volumes",
        "event-title",
        "event-place",
        "ISBN",
        "recipient",
        "interviewer",
    },
    "newspaper": {
        "collection-title",
        "publisher",
        "volume",
        "issue",
        "number",
        "number-of-volumes",
        "event-title",
        "event-place",
        "ISBN",
        "recipient",
        "interviewer",
    },
    "letter": {
        "collection-title",
        "edition",
        "volume",
        "issue",
        "page",
        "number",
        "number-of-volumes",
        "event-title",
        "event-place",
        "DOI",
        "ISBN",
        "interviewer",
    },
    "sermon": {
        "edition",
        "volume",
        "issue",
        "page",
        "number",
        "number-of-volumes",
        "ISBN",
        "recipient",
        "interviewer",
    },
    "interview": {
        "collection-title",
        "publisher-place",
        "edition",
        "volume",
        "issue",
        "page",
        "number",
        "number-of-volumes",
        "event-title",
        "event-place",
        "ISBN",
        "recipient",
    },
    "church_record": {
        "edition",
        "issue",
        "number-of-volumes",
        "event-title",
        "event-place",
        "DOI",
        "ISBN",
        "recipient",
        "interviewer",
    },
    "archive": {
        "container-title",
        "publisher",
        "publisher-place",
        "edition",
        "issue",
        "page",
        "number-of-volumes",
        "event-title",
        "event-place",
        "ISBN",
        "interviewer",
    },
    "website": {
        "collection-title",
        "publisher-place",
        "edition",
        "volume",
        "issue",
        "page",
        "number",
        "number-of-volumes",
        "event-title",
        "event-place",
        "archive",
        "archive_collection",
        "archive_location",
        "archive-place",
        "ISBN",
        "recipient",
        "interviewer",
    },
    "other": {
        "issue",
        "page",
        "ISBN",
        "recipient",
        "interviewer",
    },
}

# What giveTitle() in citations/src/item.ts can name a source by, among those that are printed.
# A letter can also be named by whom it went to.
_NAMING = {
    *("title", "author", "editor", "translator", "genre", "interviewer"),
    *("container-title", "collection-title", "event-title"),
    *("publisher", "archive", "archive_collection"),
}


def printed_strings(kind: str, fields: Json) -> list[str]:
    """Every string in the fields that a source of this kind prints."""
    printed = {name: fields[name] for name in fields if name in _ALL - _NOT_PRINTED[kind]}
    # With nothing to name it by, the formatter takes a name from any of the others.
    naming = _NAMING | {"recipient"} if kind == "letter" else _NAMING
    return list(strings(printed if naming & printed.keys() else fields))


def strings(value: object) -> Iterator[str]:
    """Every string in the fields of a source, or in a part of a footnote, however deep."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict | list):
        for inner in value.values() if isinstance(value, dict) else value:
            yield from strings(inner)
