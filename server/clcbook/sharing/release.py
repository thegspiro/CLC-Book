"""Makes a release: a chapter or a section as a copy that strangers may read.

People have their published names in it, and its footnotes are finished. Its blocks are built anew
from what is known to be meant for readers, so whatever else is in a text stays behind. Beside the
copy it tells what could still give a real name away. That, the warnings, and the names of who has
no published one are for the author alone.
"""

import copy
import hashlib
import json
import re
from collections import Counter
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, replace
from datetime import date
from itertools import takewhile
from typing import Any, cast

from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.errors import ApiError
from clcbook.exports import stand_ins
from clcbook.exports.book import Entry, Library, read_layout, to_blocks, to_book
from clcbook.exports.printed import printed_strings
from clcbook.exports.typesetting import TypesettingError, put_into_words
from clcbook.models import Audience, BookLayout, Piece, Place, Share, Source, Subject
from clcbook.sharing.names import (
    Holder,
    People,
    holders,
    holding_stand_ins,
    in_names_of_sources,
    is_told_of,
)
from clcbook.sharing.plain import is_in, last_names, plain
from clcbook.sharing.unseen import (
    as_record,
    seen,
    seen_layout,
    seen_source,
    seen_subject,
    seen_text,
    still_refused,
)
from clcbook.sources import store
from clcbook.subjects import store as subject_store
from clcbook.subjects.names import spoken
from clcbook.subjects.published import forms, has_one, names_said
from clcbook.writing.document import (
    TAG,
    Doc,
    DocumentError,
    Node,
    cited,
    count_words,
    footnotes,
    marks,
    needed,
    notes,
    photo_blocks,
    plain_text,
    suggestions,
    tag_marks,
    tags,
    take,
    textblocks,
)
from clcbook.writing.find import lines
from clcbook.writing.headings import find, levels, title_of
from clcbook.writing.mentions import Mention, Names, TagHere, can_have_tags, refusals, tags_in

type Block = dict[str, Any]

# What a text can look like in a release. Each is named only where it is so.
_LOOKS = ("b", "i", "sc", "sup", "sub")
# All that a text can have in it that is known here.
_KNOWN = frozenset(
    {
        *("paragraph", "heading", "blockquote", "sceneBreak", "bulletList", "orderedList"),
        *("listItem", "text", "hardBreak", "footnote", "sourceNeeded", "stop"),
    }
)
# What can have a capital beside a name, or where somebody is tagged, and gives nobody away. None of
# these is a first name, as "Dean" and "Grace" are.
_NO_NAMES = frozenset(
    {
        *("he", "him", "his", "himself", "she", "her", "hers", "herself"),
        *("me", "my", "mine", "myself", "you", "your", "yours"),
        *("they", "them", "their", "theirs", "we", "us", "our", "ours", "who", "whose"),
        *("an", "the", "this", "that", "these", "those", "and", "but", "or", "as", "at", "by"),
        *("for", "from", "in", "of", "on", "to", "with", "when", "then", "so", "if"),
        *("mr", "mrs", "ms", "miss", "mister", "sir", "dr", "doctor", "prof", "professor"),
        *("rev", "revd", "reverend", "pastor", "elder", "bishop", "deacon", "minister", "fr"),
        *("evangelist", "missionary", "preacher", "brother", "bro", "sister", "sr", "jr"),
        *("father", "mother", "dad", "mom", "papa", "mama", "son", "daughter", "uncle", "aunt"),
        *("cousin", "grandpa", "grandma", "grandfather", "grandmother", "president", "captain"),
        *("old", "young", "little", "big", "dear", "late", "ii", "iii", "iv", "vi", "vii"),
    }
)
# An accent can be a character of its own after its letter.
_WORD = re.compile(r"[^\W\d_](?:\w|[\u0300-\u036f])*")


@dataclass(frozen=True)
class Problem:
    """What has to be fixed, or ticked as fine, before anything is published."""

    key: str  # the same for as long as it is about the same words
    kind: str  # a stand_ins.Kind, or one of those here
    name: str  # whose real name it is, the record that has one in its own, or the section's title
    words: str  # with some around them
    subject_id: int | None
    source_id: int | None
    heading_id: str | None
    other: str | None = None  # for "name_under_another_tag": the record that the tag is for
    is_beside: bool = False  # about no place in the text, and so the same for every part


@dataclass(frozen=True)
class Release:
    """Only the title, the blocks, and what is said of the book are for readers."""

    title: str
    book: dict[str, str]  # its title and author
    blocks: list[Block]
    problems: list[Problem]
    warnings: list[str]  # codes, most with a count: "come_back:2"
    real_names: list[str]  # of the people tagged in it who have no published name
    text_digest: bytes
    names_digest: bytes


class NotThere(Exception):
    """There is no such chapter or section, or it cannot be shared."""


# --- the part


def part_of(piece: Piece, heading_id: str) -> Piece:
    """A copy that no session knows, of all of it for "", or else of that section or topic.

    A section begins with its heading, as a tag in that says whose name is there. It has no title,
    because the chapter's is nowhere in it. Raises NotThere.
    """
    if piece.text is None:  # a part of the book
        raise NotThere
    if not heading_id:
        return _copy(piece, piece.title, copy.deepcopy(piece.text))
    try:
        _, blocks = take(piece.text, heading_id)
    except DocumentError:
        raise NotThere from None
    return _copy(piece, "", {"type": "doc", "content": blocks})


def _copy(piece: Piece, title: str, text: Doc) -> Piece:
    return Piece(
        id=piece.id,
        kind=piece.kind,
        place=piece.place,
        title=title,
        words=count_words(text),
        text=text,
    )


def _text(part: Piece) -> Doc:
    assert part.text is not None  # part_of() gives none without
    return part.text


def _known_only(part: Piece) -> tuple[Piece, int]:
    """The part without the blocks, and what stands in a line, of a kind that nobody has decided
    about here, and how many these are. What held nothing else goes with them."""
    left_out = 0

    def kept(nodes: list[Node]) -> list[Node]:
        nonlocal left_out
        found: list[Node] = []
        for node in nodes:
            if node["type"] not in _KNOWN:
                left_out += 1
                continue
            if node.get("content"):
                inner = kept(node["content"])
                if not inner and node["type"] not in ("paragraph", "heading"):
                    continue
                node = node | {"content": inner}
            found.append(node)
        return found

    content = kept(_text(part)["content"])
    return _copy(part, part.title, {"type": "doc", "content": content}), left_out


def _as_seen(part: Piece) -> tuple[Piece, int]:
    """As _known_only(), and without the characters that nobody sees."""
    known, left_out = _known_only(part)
    return _copy(known, seen(known.title), seen_text(_text(known))), left_out


def _cited_sources(part: Piece, library: Library) -> list[store.Json]:
    ids = _cited_ids(part)
    return [seen_source(one) for one in library[1] if one["id"] in ids]


def _cited_ids(part: Piece) -> set[int]:
    return {one.source_id for one in cited(_text(part))}


# --- what it was made of


def _digest(value: object) -> bytes:
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).digest()


def people_of(subjects: Iterable[Subject]) -> People:
    """Without the characters that nobody sees."""
    return People(seen_subject(one) for one in subjects)


def digests(
    piece: Piece,
    part: Piece,
    subjects: Iterable[Subject] | People,
    library: Library,
    refused: set[tuple[int, str]],
    layout: BookLayout,
) -> tuple[bytes, bytes]:
    """Of what readers get from the text, and of the published names in it.

    The first is another once the words, a cited source, the edition, or the title of the book is.
    The second is another once somebody who is named there gets a published name, also if nobody
    ever tagged them, and once a tag, or a no in Find mentions, has another name printed for the
    same words. `piece` is what the part was taken from, `refused` is what somebody said no to,
    and `layout` has the title page. For several parts give it the same people_of() each time.
    """
    people = subjects if isinstance(subjects, People) else people_of(subjects)
    layout = seen_layout(layout)
    refused = still_refused(part.title, _text(part), people.all, refused)
    part, _ = _as_seen(part)
    edition, used = library[0], _cited_sources(part, library)
    blocks = _said(part)
    said = _digest(
        [
            _book(layout),
            part.title,
            blocks,
            [note["parts"] for note in footnotes(_text(part))],
            [[one["id"], one["kind"], one["fields"]] for one in used],
            edition,
        ]
    )
    title_page = _title_page(layout)
    named = _named(part, people, used, title_page)
    said_of = [[one.id, forms(one), names_said(one)] for one in named]
    changed = _with_published_names(piece, part, people, refused)
    lines, tagged = [*_every_line(part, []), *title_page], _tagged(part, people)
    found = holders(people, lines, used, tagged)
    found += holding_stand_ins(people, tagged | {one.id for one in named})
    others = [[one.subject.id, one.subject.kind, names_said(one.subject), one.of] for one in found]
    # Only where a name was changed, or this would be another with each word that is.
    renamed = [new for old, new in zip(blocks, _said(changed.part), strict=True) if old != new]
    return said, _digest([said_of, others, renamed])


def _said(part: Piece) -> list[Block]:
    """Its blocks without tags and ids, and the footnotes as they were typed."""
    return _Cleaning().blocks(to_blocks(_text(part)))


def _book(layout: BookLayout) -> dict[str, str]:
    """What readers are told of the book."""
    return {"title": layout.title, "author": layout.author}


def _title_page(layout: BookLayout) -> list[str]:
    """Readers see it beside what they read."""
    return [layout.title, layout.subtitle, layout.author]


def _tagged(part: Piece, people: People) -> set[int]:
    """Each record that it has a tag for."""
    return {people.end(tag.subject_id) for tag in tags(_text(part))}


def _named(
    part: Piece, people: People, sources: Iterable[store.Json], title_page: Iterable[str] = ()
) -> list[Subject]:
    """Whoever has a published name and is named anywhere in it, tagged or not, in a source that
    it cites, or on the title page."""
    sources, title_page = list(sources), list(title_page)
    found = {
        subject_id
        for words in [*_every_line(part, sources), *title_page]
        for subject_ids, _ in people.names.places(words)
        for subject_id in subject_ids
    }
    for words in [*_every_line(part, []), *title_page]:
        found |= {subject_id for _, _, subject_id in people.addresses.places(words)}
    found |= {one.subject_id for one in in_names_of_sources(people, sources, set())}
    return [people.hidden[subject_id] for subject_id in sorted(found)]


def _every_line(part: Piece, sources: Iterable[store.Json]) -> Iterator[str]:
    text = _text(part)
    yield from (line.words for line in lines({"title": part.title}, text))
    yield from _locators(text)
    for source in sources:
        yield from printed_strings(source["kind"], source["fields"])


def _locators(text: Doc) -> Iterator[str]:
    """The words that say where in a source it is."""
    for note in footnotes(text):
        yield from (one["locator"]["value"] for one in note["parts"] if one.get("locator"))


# --- the copy


class _Cleaning:
    """Builds blocks anew with nothing in them but what readers may get."""

    def __init__(self) -> None:
        self.left_out = 0  # blocks of a kind that nobody has decided about here

    def blocks(self, given: Iterable[Any]) -> list[Block]:
        found = (self._block(block) for block in given)
        return [block for block in found if block is not None]

    def _block(self, block: Any) -> Block | None:
        match block["t"]:
            case "p":
                return {"t": "p", "runs": self._runs(block["runs"])}
            case "h":
                level = 1 if block["level"] == 1 else 2
                return {"t": "h", "level": level, "runs": self._runs(block["runs"])}
            case "quote":
                return {"t": "quote", "blocks": self.blocks(block["blocks"])}
            case "list":
                items = [self.blocks(item) for item in block["items"]]
                return {"t": "list", "ordered": bool(block["ordered"]), "items": items}
            case "break":
                return {"t": "break"}
        self.left_out += 1
        return None

    def _runs(self, given: Iterable[Any]) -> list[Block]:
        runs: list[Block] = []
        for run in given:
            match run["t"]:
                case "text":
                    looks = {look: True for look in _LOOKS if run.get(look)}
                    last = runs[-1] if runs else {"t": ""}
                    # A place that needed a source had divided them, and nobody is to see that.
                    if last["t"] == "text" and last == {"t": "text", "s": last["s"]} | looks:
                        last["s"] += run["s"]
                    else:
                        runs.append({"t": "text", "s": str(run["s"])} | looks)
                case "br":
                    runs.append({"t": "br"})
                case "note":
                    runs.append({"t": "note", "runs": self._runs(run["runs"])})
        return runs


def _on_its_own(text: Doc) -> tuple[str, Doc]:
    """A section as readers get it: its title, and all that is under that. The footnotes of the
    title come at the end of the first paragraph there, or in one of their own.

    A title that is too long for one is the first paragraph too, as where a section becomes a
    chapter.
    """
    first, *rest = copy.deepcopy(text["content"])
    inline: list[Node] = first.get("content", [])
    title, fits = title_of(plain_text(inline, " "))
    for block in rest:
        if block["type"] == "heading":
            block["attrs"]["level"] = 1
    if not fits:
        rest.insert(0, {"type": "paragraph", "content": inline})
    elif of_title := [note for note in notes([first]) if note["type"] == "footnote"]:
        opening = takewhile(lambda block: block["type"] != "heading", rest)
        paragraph = next((found for block in opening for found in textblocks(block)), None)
        if paragraph is None:
            paragraph = {"type": "paragraph"}
            rest.insert(0, paragraph)
        # Before the footnotes are made, so that the first to cite a source says all of it.
        paragraph["content"] = [*paragraph.get("content", []), *of_title]
    return title, {"type": "doc", "content": rest}


# --- the names


@dataclass(frozen=True)
class _Named:
    """The part with published names, and what it was made from."""

    part: Piece
    longer: Piece  # with one more line for the tags that go on outside of it
    going_on: list[str]  # these tags
    left: list[stand_ins.Left]


@dataclass(frozen=True)
class _Under(stand_ins.Left):
    """A real name in words that a tag gives to another record."""

    other_id: int = 0


UNDER = cast(stand_ins.Kind, "name_under_another_tag")


def _with_published_names(
    piece: Piece, part: Piece, people: People, refused: set[tuple[int, str]]
) -> _Named:
    """A tag on more than one paragraph is about a passage, and one on a short line says whose name
    that is. So a tag that goes on outside of the part has to be on one more line here too, or a
    name of somebody else in it would be taken for settled.
    """
    text = _text(part)
    inside = {attrs["id"]: attrs for _, attrs in tag_marks(text["content"])}
    going_on = _going_on(piece, part)
    on_it = [{"type": TAG, "attrs": inside[one]} for one in going_on]
    more = [{"type": "text", "text": " ", "marks": on_it}] if on_it else []
    line = {"type": "paragraph", "content": more}
    longer = _copy(part, part.title, {"type": "doc", "content": [*text["content"], line]})
    refused = refused | _harmless_in(longer, people)
    changed = stand_ins.change([Entry(longer, None)], people.all, refused)
    made = _text(changed.entries[0].piece)
    found = _copy(part, part.title, {"type": "doc", "content": made["content"][:-1]})
    # What it tells of the index is about subheadings, which no reader of this gets.
    return _Named(found, longer, going_on, [one for one in changed.left if not one.is_in_index])


def _all_left(named: _Named, people: People) -> list[stand_ins.Left]:
    """Where in the part a real name is left."""
    under = list(_under_other_tags(named, people))
    # The same word needs no second question.
    told = {(at, one.other_id, word) for at, words, one in under for word in words.split()}
    return [
        *named.left,
        *(one for _, _, one in under),
        *_left_of_tagged_names(named.longer, people, told),
        *_in_addresses(named.part, people),
    ]


def _under_other_tags(named: _Named, people: People) -> Iterator[tuple[int, str, _Under]]:
    """A name of somebody in words that are tagged as the name of another record, as in "Thomas's
    wife" for Ruth. The tag settles who is meant, but readers see it all the same. Each comes with
    the number of its line and its plain words. Not if the other one is called so too."""
    every = list(enumerate(lines({"title": named.part.title}, _text(named.part))))
    here = {at: tags_in(line) for at, line in every if can_have_tags(line)}
    on_lines = Counter(tag_id for those in here.values() for tag_id in those)
    for at, line in every:
        names = [
            tag
            for tag_id, tag in here.get(at, {}).items()
            if tag.is_name and on_lines[tag_id] == 1 and tag_id not in named.going_on
        ]
        if not names:
            continue
        spots = [
            (start, end, one)
            for ids, places in people.every_name.places(line.words)
            for start, end in places
            for one in ids
        ]
        for start, end, one in sorted(spots):
            # As in stand_ins.py, the shorter tag says whose it is.
            on = sorted(
                (_length(tag), people.end(tag.subject_id) != one, people.end(tag.subject_id))
                for tag in names
                if tag.is_on(start, end)
            )
            if one not in people.hidden or not on or on[0][2] == one:
                continue
            words, other = line.words[start:end], on[0][2]
            is_in_longer = any(
                whose != one and first <= start and end <= last and last - first > end - start
                for first, last, whose in spots
            )
            if (
                is_in_longer
                or people.is_called(other, words)
                or people.harmless.is_so(one, line.words, start, end)
            ):
                continue
            near = stand_ins._around(line.words, start, end)
            yield at, plain(words), _Under(UNDER, one, near, 0, line.section_id, other_id=other)


def _harmless_in(part: Piece, people: People) -> set[tuple[int, str]]:
    """Where a name is another word, as what somebody said no to in Find mentions. A tag on it
    still goes before that."""
    return {
        (one, Mention(0, start, end, ids, line).key)
        for line in lines({"title": part.title}, _text(part))
        for ids, spots in people.names.places(line.words)
        for start, end in spots
        for one in ids
        if people.harmless.is_so(one, line.words, start, end)
    }


def _is_name_in(words: str, subject: Subject, people: People) -> bool:
    """Whether it is one anywhere in these words, and not another word each time."""
    names = Names({subject.id: names_said(subject)}, {})
    return any(
        not people.harmless.is_so(subject.id, words, start, end)
        for _, spots in names.places(words)
        for start, end in spots
    )


def _in_addresses(part: Piece, people: People) -> Iterator[stand_ins.Left]:
    """Whose last name is in an address in the part with published names. No tag changes one in
    small letters."""
    said = [(line.words, line.section_id) for line in lines({"title": part.title}, _text(part))]
    said += [(words, None) for words in _locators(_text(part))]
    for words, section_id in said:
        for one in _addresses_in(words, people):
            yield replace(one, piece=0, section_id=section_id)


def _addresses_in(words: str, people: People) -> Iterator[stand_ins.Left]:
    """Not where a name stands with its capitals as a word of its own, as in "www.Avery.org": that
    was told, changed, or settled like any other."""
    places = list(people.addresses.places(words))
    if not places:
        return
    known = people.hidden
    names = Names({one: names_said(known[one]) for _, _, one in places}, {})
    settled = [
        (start, end, one)
        for ids, spots in names.places(words)
        for start, end in spots
        for one in ids
        if any(is_in(last, plain(words[start:end])) for last in last_names(known[one]))
    ]
    for start, end, subject_id in places:
        if not any(
            subject_id == one and first < end and start < last for first, last, one in settled
        ):
            near = stand_ins._around(words, start, end)
            yield stand_ins.Left("name_out_of_reach", subject_id, near)


def _left_of_tagged_names(
    part: Piece, people: People, is_told: set[tuple[int, int, str]]
) -> Iterator[stand_ins.Left]:
    """Where a tag is on the name of somebody with a published one, and nothing stands in for a
    part of it, as for "Tommy" in "Tommy Avery". That is each word with a capital that is none of
    the ways to say their name, no title, and no common word. Rather one too many is told. `is_told`
    has the words that were told as the name of somebody else, by line and by whose tag it is."""
    every_line = [
        (line, tags_in(line) if can_have_tags(line) else {})
        for line in lines({"title": part.title}, _text(part))
    ]
    on_lines = Counter(tag_id for _, here in every_line for tag_id in here)
    for at, (line, here) in enumerate(every_line):
        # A tag on more than one line, or on many words, is about a passage.
        every = [tag for tag_id, tag in here.items() if on_lines[tag_id] == 1 and tag.is_name]
        told: set[tuple[int, int]] = set()
        for tag in every:
            owner = people.end(tag.subject_id)
            if owner not in people.hidden:
                continue
            # What changes, or is told already where a name of theirs has nothing in its place.
            theirs = [
                spot
                for ids, spots in people.names.places(line.words)
                if owner in ids
                for spot in spots
            ]
            # As in stand_ins.py, of a tag within a tag the shorter one says whose name it is.
            others = [
                one for one in every
                if people.end(one.subject_id) != owner and _length(one) < _length(tag)
            ]  # fmt: skip
            for word in _WORD.finditer(line.words):
                start, end = word.span()
                if (
                    tag.is_on(start, end)
                    and not any(first < end and start < last for first, last in theirs)
                    and not any(one.is_on(start, end) for one in others)
                    and word[0][0].isupper()
                    and len(word[0]) > 1
                    and plain(word[0]) not in _NO_NAMES
                    and (at, owner, plain(word[0])) not in is_told
                ):
                    if (owner, start) not in told:
                        told.add((owner, start))
                        near = stand_ins._around(line.words, start, end)
                        yield stand_ins.Left("stand_in_missing", owner, near, 0, line.section_id)
                    break  # one for each place, however many words are left there


def _length(tag: TagHere) -> int:
    return tag.spots[-1][1] - tag.spots[0][0]


def _with_known_lines(text: Doc) -> Doc:
    """With its blocks of an unknown kind, in which a tag can go on, and without what is unknown
    in a line, as that is in the middle of the words of a tag."""
    result = copy.deepcopy(text)
    for block in result["content"]:
        for line in textblocks(block):
            if "content" in line:
                line["content"] = [node for node in line["content"] if node["type"] in _KNOWN]
    return result


def _going_on(piece: Piece, part: Piece) -> list[str]:
    """The tags in the part that are outside of it too."""
    here = _count_tags(_text(part))
    outside = _count_tags(_with_known_lines(_text(piece))) - here
    return [one for one in outside if one in here]


def _count_tags(text: Doc) -> Counter[str]:
    return Counter(attrs["id"] for _, attrs in tag_marks(text["content"]))


def _in_order(
    left: Iterable[stand_ins.Left], every_line: Iterable[tuple[str, ...]]
) -> list[stand_ins.Left]:
    """As they stand in these lines, and after that by source and by person. Each line is given as
    it is, and can also be given with published names, as some are told so. The names of one line
    are found in no order, and what the author looked at has to be the same as what he publishes."""
    said = list(every_line)

    def place(one: stand_ins.Left) -> tuple[int, int, bool, int, str, int]:
        at = (len(said), 0)
        if one.source_id is None:
            found = (
                (n, line.find(one.words))
                for n, ways in enumerate(said) for line in ways if one.words in line
            )  # fmt: skip
            at = next(found, at)
        return (*at, one.source_id is None, one.source_id or 0, one.kind, one.subject_id)

    return sorted(left, key=place)


class _Problems:
    """Their keys have in them for whom the part is. What was ticked as fine for guests is asked
    again before it goes to anyone."""

    def __init__(self, audience: Audience) -> None:
        self._audience = audience
        self._found: list[tuple[list[Any], Problem]] = []  # each with what its key is made of

    def add(
        self,
        kind: str,
        about: int | str,
        name: str,
        words: str,
        *,
        source: store.Json | None = None,
        other: str | None = None,
        is_beside: bool = False,
        **where: Any,
    ) -> None:
        """`about` is the record or the section. For a source all that it says counts for the key,
        as which of several names in it is told can be another each time."""
        said = [
            self._audience,
            "beside" if is_beside else "in it",
            kind,
            about,
            words if source is None else [source["kind"], source["fields"]],
        ]
        places = {"subject_id": None, "source_id": None, "heading_id": None} | where
        self._found.append(
            (said, Problem("", kind, name, words, **places, other=other, is_beside=is_beside))
        )

    def found(self) -> list[Problem]:
        """Where several say the same, the key of each has which one it is and how many there are.
        So once one of them is fixed all are asked again, and no tick moves to another place."""
        plain = [_digest(said).hex() for said, _ in self._found]
        count = Counter(plain)
        before: Counter[str] = Counter()
        result: list[Problem] = []
        for (said, problem), key in zip(self._found, plain, strict=True):
            before[key] += 1
            if count[key] > 1:
                result.append(replace(problem, key=_digest([*said, before[key], count[key]]).hex()))
            else:
                result.append(replace(problem, key=key))
        return result


def guests_sections(db: Session, part: Piece, heading_id: str) -> Iterator[tuple[str, str]]:
    """The sections and topics inside this part that are for guests, each with its title."""
    inside = [one for one, _ in levels(_text(part)) if one != heading_id]
    # A share can still have the chapter that its section was in before, so only the heading tells.
    asked = select(Share.heading_id).where(
        Share.audience == Audience.GUESTS, Share.heading_id.in_(inside)
    )
    for_guests = set(db.scalars(asked)) if inside else set()
    for one in inside:
        if one in for_guests:
            yield one, title_of(plain_text(find(_text(part), one).get("content", []), " "))[0]


# --- all of it


def _warnings(
    part: Piece, removed: set[int], photos: int, left_out: int, *, is_empty: bool
) -> list[str]:
    """`removed` are the sources that are no longer in the list, and `left_out` is what readers do
    not get besides the photos."""
    text = _text(part)
    counts = {
        "come_back": sum(mark.kind == "comeBack" for mark in marks(text)),
        "source_needed": len(needed(text)),
        "suggestions": suggestions(text),
        "unsure_note": sum(note["unsure"] for note in footnotes(text)),
        "source_removed": sum(one.count for one in cited(text) if one.source_id in removed),
        "photos": photos,
        "left_out": left_out,
    }
    found = [f"{code}:{count}" for code, count in counts.items() if count]
    return [*found, "nothing_written"] if is_empty else found


def _all_problems(
    db: Session,
    part: Piece,
    heading_id: str,
    audience: Audience,
    named: _Named,
    people: People,
    used: list[store.Json],
    layout: BookLayout,
) -> list[Problem]:
    """What is left in the part, given as `named` too, what is beside it, and the sections for
    guests in it. `used` are the sources that it cites."""
    by_id, by_source = people.by_id, {one["id"]: one for one in used}
    # Readers see the title and the author of the book beside it.
    title_page = _title_page(layout)

    def is_told(one: stand_ins.Left) -> bool:
        subject = by_id[one.subject_id]
        if one.source_id is not None:
            return is_told_of(by_source[one.source_id], subject, people)
        return one.kind != "name_out_of_reach" or any(
            one.words in words and _is_name_in(words, subject, people) for words in title_page
        )

    # Whoever has the same last name is told by holders(), related or not.
    every = stand_ins.beside([], people.all, [], map(as_record, used), title_page)
    beside = [one for one in every if is_told(one)]
    beside += [one for words in title_page for one in _addresses_in(words, people)]
    told = {(one.source_id, one.subject_id) for one in beside if one.source_id is not None}
    beside += in_names_of_sources(people, used, set(told))
    tagged = _tagged(part, people)
    in_it = tagged | {one.id for one in _named(part, people, used)}
    problems = _Problems(audience)
    both = zip(_every_line(part, []), _every_line(named.part, []), strict=True)
    in_text = [(one, False) for one in _in_order(_all_left(named, people), both)]
    after = _in_order(beside, ((words,) for words in title_page))
    for one, is_beside in [*in_text, *((one, True) for one in after)]:
        # That one is told of the whole book, also of people who are not in this part.
        if one.kind == "stand_in_taken" and one.subject_id not in in_it:
            continue
        about, other = str(one.subject_id), None
        if isinstance(one, _Under):
            about = f"{one.subject_id} {one.other_id}"
            other = _called(by_id[one.other_id]) if one.other_id in by_id else None
        problems.add(
            *(one.kind, about, _called(by_id[one.subject_id]), one.words),
            subject_id=one.subject_id,
            source=by_source[one.source_id] if one.source_id is not None else None,
            other=other,
            is_beside=is_beside,
            source_id=one.source_id,
            heading_id=one.section_id,
        )

    def tell(kind: str, holder: Holder) -> None:
        one = holder.subject
        about, name = str(one.id), _called(one)
        problems.add(kind, about, name, holder.words, is_beside=True, subject_id=one.id)

    lines = [*_every_line(part, []), *title_page]
    for holder in holders(people, lines, used, tagged):
        is_person = holder.subject.kind == "person"
        tell("relative_unchanged" if is_person else "name_in_another", holder)
    for holder in holding_stand_ins(people, in_it):
        tell("real_name_in_stand_in", holder)
    if audience == Audience.PUBLIC:
        for section_id, name in guests_sections(db, part, heading_id):
            problems.add("holds_guests_section", section_id, name, name, heading_id=section_id)
    return problems.found()


def _called(subject: Subject) -> str:
    return spoken(subject.name) if subject.kind == "person" else subject.name


def _finished_blocks(db: Session, part: Piece, library: Library) -> tuple[list[Block], int]:
    """With the footnotes in words, and how many had to be left out. This starts Node."""
    book = to_book([Entry(part, None)], read_layout(db), date.today(), library, whole=False)
    try:
        put_into_words(book)
    except TypesettingError:
        raise ApiError(503, "citations_failed") from None
    cleaning = _Cleaning()
    return cleaning.blocks(book["pieces"][0]["blocks"]), cleaning.left_out


def make(db: Session, piece_id: int, heading_id: str, audience: Audience) -> Release:
    """What would be published now. Raises NotThere, and an ApiError if the footnotes cannot be
    made."""
    piece = db.get(Piece, piece_id)
    if piece is None or piece.place == Place.TRASH:
        raise NotThere
    as_it_is = part_of(piece, heading_id)
    records, library, layout = subject_store.every(db), store.for_formatter(db), read_layout(db)
    refused = refusals(db, subject_store.ends(db))
    people = people_of(records)
    made_of = digests(piece, as_it_is, people, library, refused, layout)

    layout = seen_layout(layout)
    refused = still_refused(as_it_is.title, _text(as_it_is), people.all, refused)
    part, left_out = _as_seen(as_it_is)
    photos = sum(1 for _ in photo_blocks(_text(as_it_is)["content"]))
    used = _cited_sources(part, library)
    named = _with_published_names(piece, part, people, refused)
    title, text = title_of(named.part.title)[0], _text(named.part)
    if heading_id:
        title, text = _on_its_own(text)
    blocks, more_left_out = _finished_blocks(db, _copy(part, title, text), (library[0], used))

    by_id, tagged = people.by_id, _tagged(part, people)
    rows = select(Source.id).where(Source.removed_at.is_(None))
    return Release(
        title=title,
        book=_book(layout),
        blocks=blocks,
        problems=_all_problems(db, part, heading_id, audience, named, people, used, layout),
        warnings=_warnings(
            part,
            _cited_ids(part) - set(db.scalars(rows)),
            photos,
            left_out - photos + more_left_out,
            is_empty=count_words(text) == 0 and not footnotes(text),
        ),
        real_names=sorted(
            {
                spoken(by_id[one].name)
                for one in tagged & by_id.keys()
                if by_id[one].kind == "person" and not has_one(by_id[one])
            }
        ),
        text_digest=made_of[0],
        names_digest=made_of[1],
    )
