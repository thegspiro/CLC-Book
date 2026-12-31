"""The records of people, places, and things as a plain text, for whoever has no site to look at."""

import unicodedata
from collections.abc import Iterable, Mapping, Sequence
from types import MappingProxyType

from clcbook.models import Source, Subject
from clcbook.sources.fields import NAMES, Json
from clcbook.subjects.links import Link

_MONTHS = (
    *("January", "February", "March", "April", "May", "June", "July", "August"),
    *("September", "October", "November", "December"),
)
_SEASONS = ("Spring", "Summer", "Autumn", "Winter")
_LINE = "\n" + "-" * 40 + "\n\n"
# The words are those of web/src/subjects/words.ts and facts.ts.
_KINDS = {
    "person": ("PEOPLE", "Biography"),
    "place": ("PLACES", "History"),
    "thing": ("THINGS", "Description"),
}
_THINGS = {
    **{"organization": "Organization", "event": "Event", "ministry": "Ministry"},
    **{"publication": "Publication", "subject": "Subject", "other": "Something else"},
}
_FACTS = {
    **{"born": "Born", "died": "Died", "role": "Role", "address": "Address", "in_use": "In use"},
    **{"used_for": "Used for", "date": "Date", "place_now": "Where it is now"},
    "other": "Something else",
}
# What one is to the other, and the other to the one.
_FAMILY = {
    "parent": ("Parent of", "Child of"),
    "spouse": ("Married to", "Married to"),
    "sibling": ("Brother or sister of", "Brother or sister of"),
}
# What lasts: with only a first date it is "from 1950".
_LASTING = ("role", "address", "in_use", "used_for")


def written(
    subjects: Iterable[Subject],
    sources: Iterable[Source],
    links: Iterable[Link] = (),
    photos: Mapping[int, int] = MappingProxyType({}),
) -> bytes | None:
    """All that are in the list, or None if there are none. `photos` says how many there are of
    each."""
    subjects = list(subjects)
    listed = [one for one in subjects if one.removed_at is None and one.merged_into is None]
    if not listed:
        return None
    every = {one.id: one for one in subjects}
    family: dict[int, list[str]] = {}
    for link in links:
        first, second = _names(every[link.from_id]), _names(every[link.to_id])
        if link.kind == "other":
            one, other = f"{link.words} {second}", f"{first} is {link.words} this person"
        else:
            of, back = _FAMILY[link.kind]
            one, other = f"{of} {second}", f"{back} {first}"
        family.setdefault(link.from_id, []).append(f"Family: {one}")
        family.setdefault(link.to_id, []).append(f"Family: {other}")
    library = {source.id: source_in_words(source) for source in sources}
    parts = [
        "People and places\n\nThese are the people, places, and things of the book, with what is "
        "known of them, and with your private notes about them. They are never printed.\n"
    ]
    for kind, (title, story) in _KINDS.items():
        some = sorted((one for one in listed if one.kind == kind), key=_order)
        if some:
            said = (
                _record(one, story, library, family.get(one.id, []), photos.get(one.id, 0))
                for one in some
            )
            parts.append(f"{title}\n\n" + _LINE.join(said))
    return "\n\n".join(parts).encode()


def _names(relative: Subject) -> str:
    return relative.name + (" (removed)" if relative.removed_at is not None else "")


def _order(subject: Subject) -> tuple[str, int]:
    plain = unicodedata.normalize("NFKD", subject.name)
    return "".join(c for c in plain if not unicodedata.combining(c)).casefold(), subject.id


def _record(
    subject: Subject, story: str, library: dict[int, str], family: list[str], photos: int
) -> str:
    lines = [subject.name]
    if subject.thing is not None:
        lines.append(_THINGS[subject.thing])
    if subject.published:
        lines.append(f"Published name: {subject.published}")
    if subject.others:
        names = (
            other["name"]
            + (f" (published as {other['published']})" if other.get("published") else "")
            + (" (with a pointer in the index)" if other["points"] else "")
            for other in subject.others
        )
        lines.append("Other names: " + "; ".join(names))
    lines += [_fact(row, library) for row in subject.facts.get("rows", [])]
    lines += family
    if photos:
        lines.append(f"Photos: {photos}, listed in Photos.csv")
    for title, text in ((story, subject.facts.get("story", "")), ("Private notes", subject.note)):
        if text.strip():
            lines.append(f"\n{title}:\n{text.strip()}")
    return "\n".join(lines) + "\n"


def _fact(row: Json, library: dict[int, str]) -> str:
    said = ", ".join(part for part in (_when(row), row["words"]) if part)
    if row["source_id"] is not None:
        source = library.get(row["source_id"], "one that is no longer in the library")
        source += f", {row['pages']}" if row["pages"] else ""
        said = f"{said} (Source: {source})".strip()
    return f"{_FACTS[row['kind']]}: {said}"


def _when(row: Json) -> str:
    first, last = (date_words(row[end]) if row[end] else "" for end in ("from", "to"))
    if first and last:
        return f"{first} to {last}"
    if last:
        return f"until {last}"
    return f"from {first}" if first and row["kind"] in _LASTING else first


def source_in_words(source: Source) -> str:
    """Who, what, and when, as far as it says so."""
    fields = source.fields
    names: list[Json] = next((fields[field] for field in NAMES if field in fields), [])
    titles = ("title", "container-title", "event-title", "genre", "URL")
    title = next((fields[field] for field in titles if field in fields), "")
    when = date_words(fields["issued"]) if "issued" in fields else ""
    return ", ".join(part for part in ("; ".join(map(_name, names)), title, when) if part)


def _name(name: Json) -> str:
    parts = ("literal", "given", "dropping-particle", "non-dropping-particle", "family", "suffix")
    return " ".join(name[part] for part in parts if part in name)


# --- dates, in the words of citations/src/dates.ts


def date_words(date: Json) -> str:
    if "literal" in date:
        return str(date["literal"])
    first, *more = date["date-parts"]
    if more:
        # Two ends that are not as exact as each other are said as the one that is less so.
        shared = min(len(first), len(more[0]))
        first, last = first[:shared], more[0][:shared]
        words = _day(first) if first == last else _span(first, last)
    elif "season" in date:
        words = f"{_SEASONS[date['season'] - 1]} {first[0]}"
    else:
        words = _day(first)
    return f"about {words}" if date.get("circa") else words


def _span(first: Sequence[int], last: Sequence[int]) -> str:
    if len(first) == 1 or first[0] != last[0]:
        dash = " \u2013 " if len(first) == 3 else "\u2013"
        return f"{_day(first)}{dash}{_day(last)}"
    if len(first) == 3 and first[1] == last[1]:
        return f"{_MONTHS[first[1] - 1]} {first[2]}\u2013{last[2]}, {last[0]}"
    if len(first) == 3:
        return f"{_MONTHS[first[1] - 1]} {first[2]} \u2013 {_day(last)}"
    return f"{_MONTHS[first[1] - 1]}\u2013{_day(last)}"


def _day(parts: Sequence[int]) -> str:
    year, *rest = parts
    if not rest:
        return str(year)
    month = _MONTHS[rest[0] - 1]
    return f"{month} {year}" if len(rest) == 1 else f"{month} {rest[1]}, {year}"
