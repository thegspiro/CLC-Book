"""Where a real name can show that no tag settles: in the name of another record, and in what a
source says. What stands in a text is for exports/stand_ins.py, which calls a name settled that is
inside the longer name of somebody else.
"""

import re
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass

from clcbook.exports import stand_ins
from clcbook.exports.printed import printed_strings
from clcbook.models import Subject
from clcbook.sources.fields import NAMES, Json
from clcbook.subjects.names import parts
from clcbook.subjects.published import forms, has_one, names_said
from clcbook.writing.mentions import Names, evened


def plain(words: str) -> str:
    """Words as they are compared, with one space between them and no signs."""
    return " ".join(re.findall(r"\w+", evened(words)[0].lower()))


def every_name(subject: Subject) -> list[str]:
    return [subject.name, *(other["name"] for other in subject.others)]


def last_names(subject: Subject) -> set[str]:
    """In plain words. One name of somebody can have another last name than the others."""
    return {plain(parts(name)[1]) for name in every_name(subject)} - {""}


# --- the names of other records


@dataclass(frozen=True)
class Holder:
    """A record without a published name that has the real last name of others in its own."""

    subject: Subject
    of: tuple[str, ...]  # their real names, sorted

    @property
    def words(self) -> str:
        return "; ".join(self.of)


def holders(
    subjects: Iterable[Subject],
    lines: Iterable[str],
    sources: Iterable[Json],
    tagged: Mapping[int, Iterable[str]],
) -> list[Holder]:
    """Those that are named in these lines or sources, or tagged. `tagged` has the words that
    readers see at the tags of each: these too can have such a name in them."""
    subjects = list(subjects)
    in_use = [one for one in subjects if one.merged_into is None and one.removed_at is None]
    lasts: dict[str, list[tuple[str, str]]] = {}  # by the first word: all of it, and whose it is
    for one in subjects:
        for last in last_names(one) if has_one(one) else ():
            for way in (last, f"{last}s", f"{last}es"):
                lasts.setdefault(way.split()[0], []).append((way, one.name))
    could: dict[int, Holder] = {}
    for one in in_use:
        if has_one(one):
            continue
        found: set[str] = set()
        for said in map(plain, [*every_name(one), *tagged.get(one.id, ())]):
            for word in said.split():
                found |= {name for last, name in lasts.get(word, ()) if _is_in(last, said)}
        if found:
            could[one.id] = Holder(one, tuple(sorted(found)))
    ways = {one.subject.id: _ways(one.subject) for one in could.values()}
    here = set(tagged)
    names = Names(ways, {})
    for line in lines:
        here.update(one for ids, _ in names.places(line) for one in ids)
    # A source is often all in small letters, or all in capitals.
    in_sources = [plain(words) for source in sources for words in said_in(source)]
    for subject_id, its in ways.items():
        if any(_is_in(plain(way), words) for way in its for words in in_sources):
            here.add(subject_id)
    return [could[subject_id] for subject_id in sorted(could.keys() & here)]


def _is_in(some: str, words: str) -> bool:
    return bool(some) and f" {some} " in f" {words} "


def _ways(subject: Subject) -> list[str]:
    """How a record can be named so that nobody else is meant. A last name alone could be anyone's,
    and so could a first name."""
    if subject.kind != "person":
        return names_said(subject)
    # As if they had a published name, which is the same one.
    same = Subject(name=subject.name, published=subject.name, others=subject.others)
    lasts = {parts(name)[1] for name in every_name(subject)} - {""}
    whole = [way for way in forms(same) if any(way.endswith(f" {last}") for last in lasts)]
    return [*names_said(subject), *whole]


# --- sources


def said_in(source: Json) -> list[str]:
    """All that it prints, and each name of somebody in it as it is said."""
    whole = (said for said, _, _ in _printed_names(source))
    return [*printed_strings(source["kind"], source["fields"]), *whole]


def in_names_of_sources(
    subjects: Iterable[Subject], sources: Iterable[Json], told: set[tuple[int | None, int]]
) -> Iterator[stand_ins.Left]:
    """Who made a source and could be somebody with a published name: the last name is the same,
    and one of the first names begins with the same letter, as "T. J. Avery" for Thomas.
    stand_ins.beside() tells only of a name that is one of theirs. `told` has what it told."""
    known = {
        one.id: [parts(name) for name in (one.name, *(other["name"] for other in one.others))]
        for one in subjects
        if has_one(one)
    }
    for source in sources:
        for said, given, last in _printed_names(source):
            for subject_id, theirs in known.items():
                if (source["id"], subject_id) not in told and any(
                    its_last and _could_be(its_first, its_last, given, last)
                    for its_first, its_last, _ in theirs
                ):
                    told.add((source["id"], subject_id))
                    yield stand_ins.Left(
                        "source_names_person", subject_id, said, source_id=source["id"]
                    )


def _printed_names(source: Json) -> Iterator[tuple[str, str, str]]:
    """Each name of a person or a group that it prints, as it is said, then the first names, and
    what has the last one in it. The first names are "" if it does not say which these are."""
    printed = set(printed_strings(source["kind"], source["fields"]))
    order = ("literal", "given", "dropping-particle", "non-dropping-particle", "family")
    for field in NAMES:
        for one in source["fields"].get(field, []):
            if printed.isdisjoint(one.values()):
                continue
            said = " ".join(one[part] for part in order if part in one)
            if "literal" in one:
                given, last, _ = parts(said)
                yield said, given, last
                yield said, "", given  # as "The Avery" in "The Avery Family"
            else:
                last = " ".join(one[part] for part in order[2:] if part in one)
                yield said, one.get("given", ""), last


def _could_be(its_first: str, its_last: str, given: str, last: str) -> bool:
    """Whether this can be somebody with these names. A last name can be a part of a longer one,
    or have "Jr." after it. Without a first name nothing says that it is another person."""
    mine, other = f" {plain(its_last)} ", f" {plain(last)} "
    if not other.strip() or (mine not in other and other not in mine):
        return False
    begin = {word[0] for word in plain(its_first).split()}
    said = plain(given).split()
    return not said or any(word[0] in begin for word in said)
