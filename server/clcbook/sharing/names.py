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
from clcbook.sharing.harmless import Harmless, is_common
from clcbook.sharing.plain import every_name, is_in, last_names, plain
from clcbook.sources.fields import NAMES, Json
from clcbook.subjects.names import parts, spoken
from clcbook.subjects.published import forms, has_one, names_said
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
            (len(self.last) >= _LONG and self.last in letters and not is_common(self.last))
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
    harmless = Harmless(subjects)
    # By the first word: all of it, and whose it is.
    lasts: dict[str, list[tuple[str, Subject]]] = {}
    for one in subjects:
        for last in last_names(one) if has_one(one) else ():
            for way in (last, f"{last}s", f"{last}es"):
                lasts.setdefault(way.split()[0], []).append((way, one))
    could: dict[int, Holder] = {}
    for one in in_use:
        if has_one(one):
            continue
        found: set[str] = set()
        every = [(plain(name), False) for name in every_name(one)]
        every += [(plain(words), True) for words in tagged.get(one.id, ())]
        for said, is_tagged in every:
            is_somebody = one.kind == "person" and not is_tagged
            found |= {
                whose.name
                for word in said.split()
                for last, whose in lasts.get(word, ())
                if is_in(last, said)
                and (
                    is_somebody
                    or not harmless.is_thing_in(whose.id, last, said, is_tagged=is_tagged)
                )
            }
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
        if any(is_in(plain(way), words) for way in its for words in in_sources):
            here.add(subject_id)
    return [could[subject_id] for subject_id in sorted(could.keys() & here)]


def _ways(subject: Subject) -> list[str]:
    """How a record can be named so that nobody else is meant. A last name alone could be anyone's,
    and so could a first name."""
    if subject.kind != "person":
        return names_said(subject)
    # As if each name had a published one, which is the same.
    others = [other | {"published": other["name"]} for other in subject.others]
    same = Subject(name=subject.name, published=subject.name, others=others)
    return [*names_said(subject), *_whole(same)]


def _whole(subject: Subject) -> list[str]:
    """The ways to say a name that have the last one in them, and another word."""
    lasts = {parts(name)[1] for name in every_name(subject)} - {""}
    return [way for way in forms(subject) if any(way.endswith(f" {last}") for last in lasts)]


# --- sources

_TITLES = ("title", "container-title", "collection-title", "event-title")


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
    subjects = list(subjects)
    addresses, others = Addresses(subjects), Others(subjects)
    lasts = {one.id: last_names(one) for one in subjects if has_one(one)}
    wholes = {one.id: _whole(one) for one in subjects if has_one(one)}
    known = {
        one.id: [parts(name) for name in (one.name, *(other["name"] for other in one.others))]
        for one in subjects
        if has_one(one)
    }
    for source in sources:
        for said, given, last in _printed_names(source):
            for subject_id, theirs in known.items():
                if others.is_named(said, subject_id):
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
            named = [one for _, _, one in addresses.places(value)]
            if field in ("URL", "DOI"):
                named = addresses.whose(value)
            elif field not in _TITLES:  # there a small letter makes another word of it
                words = plain(value)
                named += [
                    one
                    for one, its in lasts.items()
                    if any(is_in(last, words) and not is_common(last) for last in its)
                    or any(is_in(plain(way), words) for way in wholes[one])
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


def is_told_of(source: Json, subject: Subject, others: Others, harmless: Harmless) -> bool:
    """Whether what stand_ins.beside() tells of a source is a name of this person there: neither
    another word, nor somebody else in the list who made it."""
    names = Names({subject.id: names_said(subject)}, {})

    def spots(words: str) -> list[str]:
        return [
            plain(words[start:end])
            for _, places in names.places(words)
            for start, end in places
            if not harmless.is_so(subject.id, words, start, end)
        ]

    for said, _, _ in _printed_names(source):
        if spots(said) and not others.is_named(said, subject.id):
            return True
    # As there: a first name alone in a title is most likely another's.
    is_personal = source["kind"] in ("letter", "interview")
    lasts = last_names(subject)
    return any(
        is_personal or not lasts or any(is_in(last, said) for last in lasts)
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
