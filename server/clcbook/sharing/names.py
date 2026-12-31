"""Where a real name can show that no tag settles: in the name of another record, and in what a
source says. What stands in a text is for exports/stand_ins.py, which calls a name settled that is
inside the longer name of somebody else.
"""

import re
from collections.abc import Collection, Iterable, Iterator
from dataclasses import dataclass
from functools import cached_property

from clcbook.exports import stand_ins
from clcbook.exports.printed import printed_strings
from clcbook.models import Subject
from clcbook.sharing.harmless import Harmless, is_building, is_other_word
from clcbook.sharing.plain import every_name, is_in, last_names, plain
from clcbook.sources.fields import NAMES, Json
from clcbook.subjects.names import parts, spoken
from clcbook.subjects.published import forms, has_one, has_stand_in, names_said
from clcbook.subjects.store import follow
from clcbook.writing.mentions import Names, evened

# --- addresses

# As a mail address, a web address, or what is one without its beginning.
_ADDRESS = re.compile(r"@|://|www\.|[^\W\d_]\.[^\W\d_]", re.IGNORECASE)
_LONG = 4  # letters of a last name that is not in another word by chance
_SHORT = 3


@dataclass(frozen=True)
class _Joined:
    """The names of somebody with nothing between them, as an address has them."""

    last: str
    firsts: frozenset[str]

    @property
    def _alone(self) -> set[str]:
        """What says it with no other letter beside it: "lee" and "alee"."""
        return {self.last, *(one[0] + self.last for one in self.firsts)}

    def is_in(self, words: str) -> bool:
        runs = re.findall(r"[^\W\d_]+", evened(words)[0].lower())
        letters = "".join(runs)
        return (
            (len(self.last) >= _LONG and self.last in letters and not is_building(self.last))
            or (len(self.last) >= _SHORT and not self._alone.isdisjoint(runs))
            or any(one + self.last in letters or self.last + one in letters for one in self.firsts)
        )


class Addresses:
    """Finds whoever has a published name by the letters alone, in small ones too."""

    def __init__(self, subjects: Iterable[Subject]) -> None:
        self._joined = {one.id: _joined(one) for one in subjects if has_one(one)}

    def whose(self, address: str) -> list[int]:
        return [
            subject_id
            for subject_id, joined in self._joined.items()
            if any(one.is_in(address) for one in joined)
        ]

    def places(self, line: str) -> Iterator[tuple[int, int, int]]:
        """Where each address with a name in it begins and ends, and whose name it is."""
        for word in re.finditer(r"\S+", line) if _ADDRESS.search(line) else ():
            if _ADDRESS.search(word[0]):
                yield from ((*word.span(), subject_id) for subject_id in self.whose(word[0]))


def _joined(subject: Subject) -> list[_Joined]:
    found = []
    for name in every_name(subject):
        given, last, _ = parts(name)
        firsts = frozenset(one for one in plain(given).split() if len(one) > 1)
        if last:
            words = plain(last).split()  # "Dyke" says as much as "van Dyke"
            found += [_Joined(one, firsts) for one in {"".join(words), words[-1]}]
    return found


# --- the list


class People:
    """The records, and all that is made of them to look for names. Each is made when it is needed
    first, and once for all parts that are looked at."""

    def __init__(self, subjects: Iterable[Subject]) -> None:
        self.all = list(subjects)
        self.by_id = {one.id: one for one in self.all}
        self.hidden = {one.id: one for one in self.all if has_one(one)}
        self.in_use = [
            one for one in self.all if one.merged_into is None and one.removed_at is None
        ]
        self._ends = follow({one.id: one.merged_into for one in self.all if one.merged_into})

    def end(self, subject_id: int) -> int:
        """The record that a tag for this one stands for now."""
        return self._ends.get(subject_id, subject_id)

    @cached_property
    def harmless(self) -> Harmless:
        return Harmless(self.all)

    @cached_property
    def names(self) -> Names:
        """The real names of whoever has a published one."""
        return Names({one.id: names_said(one) for one in self.hidden.values()}, {})

    @cached_property
    def every_name(self) -> Names:
        """Those of all others too."""
        said = {one.id: every_name(one) for one in self.in_use}
        return Names(said | {one.id: names_said(one) for one in self.hidden.values()}, {})

    @cached_property
    def addresses(self) -> Addresses:
        return Addresses(self.all)

    @cached_property
    def others(self) -> Others:
        return Others(self.all)

    @cached_property
    def sources(self) -> _InSources:
        return _InSources(self)

    @cached_property
    def last_names(self) -> _LastNames:
        return _LastNames(self)

    @cached_property
    def holders(self) -> _Holders:
        return _Holders(self)

    def is_called(self, subject_id: int, words: str) -> bool:
        """Whether these words are in a name of this record that readers may see. Not if it is no
        longer in the list, as then nothing else tells of it."""
        one = self.by_id.get(subject_id)
        if one is None or one.merged_into is not None or one.removed_at is not None:
            return False
        if has_one(one):
            its: Iterable[str] = forms(one).values()
        elif one.kind == "person":
            its = forms(_as_published(one))
        else:
            its = every_name(one)
        return any(is_in(plain(words), plain(way)) for way in its)


# --- the names of other records


@dataclass(frozen=True)
class Holder:
    """A record without a published name that has the real last name of others in its own, or one
    whose published name has it."""

    subject: Subject
    of: tuple[str, ...]  # their real names, sorted

    @property
    def words(self) -> str:
        return "; ".join(self.of)


class _LastNames:
    """The real last names of whoever has a published one."""

    def __init__(self, people: People) -> None:
        # By the first word: all of it, and whose it is.
        self._lasts: dict[str, list[tuple[str, Subject]]] = {}
        for one in people.hidden.values():
            for last in last_names(one):
                for way in (last, f"{last}s", f"{last}es"):
                    self._lasts.setdefault(way.split()[0], []).append((way, one))

    def within(self, name: str) -> Iterator[tuple[str, Subject]]:
        """Those in this name, which is in plain words."""
        for word in name.split():
            for last, whose in self._lasts.get(word, ()):
                if is_in(last, name):
                    yield last, whose


class _Holders:
    def __init__(self, people: People) -> None:
        self.could: dict[int, Holder] = {}
        for one in people.in_use:
            if has_one(one):
                continue
            found = {
                whose.name
                for name in map(plain, every_name(one))
                for last, whose in people.last_names.within(name)
                if one.kind == "person" or not people.harmless.is_thing_in(whose.id, last, name)
            }
            if found:
                self.could[one.id] = Holder(one, tuple(sorted(found)))
        self.ways = {one.subject.id: _ways(one.subject) for one in self.could.values()}
        self.names = Names(self.ways, {})


def holders(
    people: People, lines: Iterable[str], sources: Iterable[Json], tagged: Collection[int]
) -> list[Holder]:
    """Those that are named in these lines or sources, or that a tag is for."""
    known = people.holders
    here = set(tagged)
    for line in lines:
        here.update(one for ids, _ in known.names.places(line) for one in ids)
    # A source is often all in small letters, or all in capitals.
    in_sources = [plain(words) for source in sources for words in said_in(source)]
    for subject_id, its in known.ways.items() if in_sources else ():
        if any(is_in(plain(way), words) for way in its for words in in_sources):
            here.add(subject_id)
    return [known.could[subject_id] for subject_id in sorted(known.could.keys() & here)]


def holding_stand_ins(people: People, here: Iterable[int]) -> list[Holder]:
    """Who of these has a published name with the real last name of somebody else in it who has
    one too. That two have the same published one is told by itself."""
    found = []
    for subject_id in sorted(people.hidden.keys() & set(here)):
        one = people.hidden[subject_id]
        given = [one.published or "", *(o["published"] for o in one.others if has_stand_in(o))]
        of = {
            whose.name
            for name in map(plain, given)
            for _, whose in people.last_names.within(name)
            if whose.id != subject_id
        }
        if of:
            found.append(Holder(one, tuple(sorted(of))))
    return found


def _as_published(subject: Subject) -> Subject:
    """As if each name had a published one, which is the same."""
    others = [other | {"published": other["name"]} for other in subject.others]
    return Subject(name=subject.name, published=subject.name, others=others)


def _ways(subject: Subject) -> list[str]:
    """How a record can be named so that nobody else is meant. A last name alone could be anyone's,
    and so could a first name."""
    if subject.kind != "person":
        return names_said(subject)
    return [*names_said(subject), *_whole(subject)]


def _whole(subject: Subject) -> list[str]:
    """The ways to say a name that have the last one in them, and another word."""
    lasts = {parts(name)[1] for name in every_name(subject)} - {""}
    ways = forms(_as_published(subject))
    return [way for way in ways if any(way.endswith(f" {last}") for last in lasts)]


# --- sources

_PERSONAL = ("letter", "interview")  # whose title is about somebody
_TITLES = ("title", "container-title", "collection-title", "event-title")


def said_in(source: Json) -> list[str]:
    """All that it prints, and each name of somebody in it as it is said."""
    whole = (said for said, _, _ in _printed_names(source))
    return [*printed_strings(source["kind"], source["fields"]), *whole]


class _InSources:
    """What is looked for in a source of each who has a published name."""

    def __init__(self, people: People) -> None:
        hidden = people.hidden.values()
        self.names = {one.id: [parts(name) for name in every_name(one)] for one in hidden}
        self.lasts = {one.id: last_names(one) for one in hidden}
        self.wholes = {one.id: _whatever_the_capitals(one) for one in hidden}
        self.firsts = {one.id: _first(one) for one in hidden}


def _first(subject: Subject) -> str:
    """The first name that stand_ins.beside() tells of only in a letter or an interview."""
    return plain(parts(subject.name)[0].split()[0])


def _whatever_the_capitals(subject: Subject) -> set[str]:
    """Each name of theirs in plain words, also two first names, but no last or first name alone.
    The formatter gives "the story of thomas avery" its capitals."""
    whole = [*_whole(subject), *map(spoken, every_name(subject))]
    given = [parts(name)[0] for name in every_name(subject)]
    found = {plain(way) for way in [*whole, *given] if " " in way.strip()}
    found |= {plain(other["name"]) for other in subject.others}
    alone = {one for one in found if " " not in one and is_other_word(one)}
    return found - alone - last_names(subject) - {_first(subject), ""}


def in_names_of_sources(
    people: People, sources: Iterable[Json], told: set[tuple[int | None, int]]
) -> Iterator[stand_ins.Left]:
    """Who made a source and could be somebody with a published name: the last name is the same,
    and one of the first names begins with the same letter, as "T. J. Avery" for Thomas.
    stand_ins.beside() tells only of a name that is one of theirs. `told` has what it told."""
    known = people.sources
    for source in sources:
        for said, given, last in _printed_names(source):
            for subject_id, theirs in known.names.items():
                if people.others.is_named(said, subject_id):
                    continue
                if (source["id"], subject_id) not in told and any(
                    its_last and _could_be(its_first, its_last, given, last)
                    for its_first, its_last, _ in theirs
                ):
                    told.add((source["id"], subject_id))
                    yield stand_ins.Left(
                        "source_names_person", subject_id, said, source_id=source["id"]
                    )
        for field, value in _printed_texts(source):
            named = [one for _, _, one in people.addresses.places(value)]
            words = plain(value)
            if field in ("URL", "DOI"):
                named = people.addresses.whose(value)
            else:
                named += [
                    one
                    for one, its in known.wholes.items()
                    if any(is_in(way, words) for way in its)
                ]
                if field not in _TITLES:  # there a small letter makes another word of a last name
                    named += [
                        one
                        for one, its in known.lasts.items()
                        if any(is_in(last, words) and not is_building(last) for last in its)
                    ]
                elif source["kind"] in _PERSONAL:
                    named += [
                        one
                        for one, first in known.firsts.items()
                        if is_in(first, words) and not is_other_word(first)
                    ]
            for subject_id in named:
                if (source["id"], subject_id) not in told:
                    told.add((source["id"], subject_id))
                    yield stand_ins.Left(
                        "source_names_person", subject_id, value, source_id=source["id"]
                    )


class Others:
    """Whether a name is the whole one of another record, and no way to say that of this person."""

    def __init__(self, subjects: Iterable[Subject]) -> None:
        self._whose: dict[str, set[int]] = {}
        self._ways: dict[int, set[str]] = {}
        for one in subjects:
            if one.merged_into is None and one.removed_at is None:
                for name in every_name(one):
                    self._whose.setdefault(plain(spoken(name)), set()).add(one.id)
            if has_one(one):
                self._ways[one.id] = {plain(way) for way in forms(one)}

    def is_named(self, said: str, subject_id: int) -> bool:
        words = plain(said)
        whose = self._whose.get(words, set()) - {subject_id}
        return bool(whose) and words not in self._ways[subject_id]


def is_told_of(source: Json, subject: Subject, people: People) -> bool:
    """Whether what stand_ins.beside() tells of a source is a name of this person there: neither
    another word, nor somebody else in the list who made it."""
    names = Names({subject.id: names_said(subject)}, {})

    def spots(words: str) -> list[str]:
        return [
            plain(words[start:end])
            for _, places in names.places(words)
            for start, end in places
            if not people.harmless.is_so(subject.id, words, start, end)
        ]

    for said, _, _ in _printed_names(source):
        if spots(said) and not people.others.is_named(said, subject.id):
            return True
    # As there: the first name alone in a title is most likely another's.
    is_personal = source["kind"] in _PERSONAL
    return any(
        is_personal or said != _first(subject)
        for _, value in _printed_texts(source)
        for said in spots(value)
    )


def _printed_texts(source: Json) -> Iterator[tuple[str, str]]:
    printed = set(printed_strings(source["kind"], source["fields"]))
    for field, value in source["fields"].items():
        if isinstance(value, str) and value in printed:
            yield field, value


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
