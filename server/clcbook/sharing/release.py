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
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.errors import ApiError
from clcbook.exports import stand_ins
from clcbook.exports.book import Entry, Library, read_layout, to_blocks, to_book
from clcbook.exports.printed import printed_strings
from clcbook.exports.typesetting import TypesettingError, put_into_words
from clcbook.models import Audience, Piece, Place, Share, Source, Subject
from clcbook.sources import store
from clcbook.sources.fields import NAMES
from clcbook.subjects import links
from clcbook.subjects import store as subject_store
from clcbook.subjects.names import parts, spoken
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
    plain_text,
    suggestions,
    tag_marks,
    tags,
    take,
    textblocks,
)
from clcbook.writing.find import lines
from clcbook.writing.headings import find, levels, title_of
from clcbook.writing.mentions import Names, can_have_tags, evened, refusals, tags_in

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
_MOST_WORDS_OF_A_NAME = 4
# Where one of these is tagged, it can have a capital and still be no name.
_NO_NAMES = frozenset(
    {
        *("he", "him", "his", "himself", "she", "her", "hers", "herself"),
        *("i", "me", "my", "mine", "myself", "you", "your", "yours"),
        *("they", "them", "their", "theirs", "we", "us", "our", "ours", "who", "whose"),
    }
)


@dataclass(frozen=True)
class Problem:
    """What has to be fixed, or ticked as fine, before anything is published."""

    key: str  # the same for as long as it is about the same words
    kind: str  # a stand_ins.Kind, or "holds_guests_section"
    name: str  # whose real name it is, or the title of the section
    words: str  # with some around them
    subject_id: int | None
    source_id: int | None
    heading_id: str | None


@dataclass(frozen=True)
class Release:
    """Only the title and the blocks are for readers."""

    title: str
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


def _cited_ids(part: Piece) -> set[int]:
    return {one.source_id for one in cited(_text(part))}


# --- what it was made of


def _digest(value: object) -> bytes:
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).digest()


def digests(
    piece: Piece,
    part: Piece,
    subjects: Iterable[Subject],
    library: Library,
    refused: set[tuple[int, str]],
) -> tuple[bytes, bytes]:
    """Of what readers get from the text, and of the published names in it.

    The first is another once the words, a cited source, or the edition is. The second is another
    once somebody who is named there gets a published name, also if nobody ever tagged them, and
    once a tag, or a no in Find mentions, has another name printed for the same words. `piece` is
    what the part was taken from, and `refused` is what somebody said no to.
    """
    edition, sources = library
    subjects = list(subjects)
    part, _ = _known_only(part)
    ids = _cited_ids(part)
    used = [one for one in sources if one["id"] in ids]
    blocks = _said(part)
    said = _digest(
        [
            part.title,
            blocks,
            [note["parts"] for note in footnotes(_text(part))],
            [[one["id"], one["kind"], one["fields"]] for one in used],
            edition,
        ]
    )
    people = [[one.id, forms(one), names_said(one)] for one in _named(part, subjects, used)]
    changed, _ = _with_published_names(piece, part, subjects, refused)
    # Only where a name was changed, or this would be another with each word that is.
    renamed = [new for old, new in zip(blocks, _said(changed), strict=True) if old != new]
    return said, _digest([people, renamed])


def _said(part: Piece) -> list[Block]:
    """Its blocks without tags and ids, and the footnotes as they were typed."""
    return _Cleaning().blocks(to_blocks(_text(part)))


def _named(
    part: Piece, subjects: Iterable[Subject], sources: Iterable[store.Json]
) -> list[Subject]:
    """Whoever has a published name and is named anywhere in it, tagged or not, or in a source
    that it cites."""
    known = {one.id: one for one in subjects if has_one(one)}
    names = Names({one.id: names_said(one) for one in known.values()}, {})
    found = {
        subject_id
        for words in _every_line(part, sources)
        for subject_ids, _ in names.places(words)
        for subject_id in subject_ids
    }
    return [known[subject_id] for subject_id in sorted(found)]


def _every_line(part: Piece, sources: Iterable[store.Json]) -> Iterator[str]:
    text = _text(part)
    yield from (line.words for line in lines({"title": part.title}, text))
    for note in footnotes(text):
        yield from (one["locator"]["value"] for one in note["parts"] if one.get("locator"))
    for source in sources:
        yield from printed_strings(source["kind"], source["fields"])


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


def _with_published_names(
    piece: Piece, part: Piece, subjects: list[Subject], refused: set[tuple[int, str]]
) -> tuple[Piece, list[stand_ins.Left]]:
    """The part with published names, and where in it a real one is left.

    A tag on more than one paragraph is about a passage, and one on a short line says whose name
    that is. So a tag that goes on outside of the part has to be on one more line here too, or a
    name of somebody else in it would be taken for settled.
    """
    text = _text(part)
    inside = {attrs["id"]: attrs for _, attrs in tag_marks(text["content"])}
    outside = _count_tags(_text(_known_only(piece)[0])) - _count_tags(text)
    going_on = [{"type": TAG, "attrs": inside[one]} for one in outside if one in inside]
    more = [{"type": "text", "text": " ", "marks": going_on}] if going_on else []
    line = {"type": "paragraph", "content": more}
    longer = _copy(part, part.title, {"type": "doc", "content": [*text["content"], line]})
    changed = stand_ins.change([Entry(longer, None)], subjects, refused)
    made = _text(changed.entries[0].piece)
    found = _copy(part, part.title, {"type": "doc", "content": made["content"][:-1]})
    # What it tells of the index is about subheadings, which no reader of this gets.
    left = [one for one in changed.left if not one.is_in_index]
    return found, [*left, *_tagged_unchanged(longer, changed.entries[0].piece, subjects)]


def _tagged_unchanged(
    before: Piece, after: Piece, subjects: list[Subject]
) -> Iterator[stand_ins.Left]:
    """What a tag says is somebody with a published name, looks like a name, and is none that
    their record has, as "Tommy" for Thomas. Each wording is told once."""
    known = {one.id: one for one in subjects if has_one(one)}
    ends = subject_store.follow({one.id: one.merged_into for one in subjects if one.merged_into})
    names = Names({one.id: names_said(one) for one in known.values()}, {})
    on_lines = _on_lines(before)
    still = {(tag_id, words) for tag_id, _, words, _ in _on_lines(after)}
    count = Counter(tag_id for tag_id, *_ in on_lines)
    told: set[tuple[int, str]] = set()
    for tag_id, subject_id, words, section_id in on_lines:
        owner = ends.get(subject_id, subject_id)
        if (
            owner in known
            and (owner, words) not in told
            and count[tag_id] == 1  # or it is about a passage
            and (tag_id, words) in still
            and _looks_like_a_name(words)
            # Then it is told already, or what stands in for it is the same.
            and not any(owner in ids for ids, _ in names.places(words))
        ):
            told.add((owner, words))
            yield stand_ins.Left("stand_in_missing", owner, words, 0, section_id)


def _on_lines(part: Piece) -> list[tuple[str, int, str, str | None]]:
    """Each tag on each line: its id, its record, the words it is on, and the heading above."""
    return [
        (
            tag_id,
            tag.subject_id,
            "".join(line.words[start:end] for start, end in tag.spots).strip(),
            line.section_id,
        )
        for line in lines({"title": part.title}, _text(part))
        if can_have_tags(line)
        for tag_id, tag in tags_in(line).items()
    ]


def _looks_like_a_name(words: str) -> bool:
    said = [word for word in re.findall(r"[^\W_]\S*", words) if word[0].isalpha()]
    return (
        0 < len(said) <= _MOST_WORDS_OF_A_NAME
        and all(word[0].isupper() for word in said)
        and not all(re.sub(r"\W.*", "", word).lower() in _NO_NAMES for word in said)
    )


def _count_tags(text: Doc) -> Counter[str]:
    return Counter(attrs["id"] for _, attrs in tag_marks(text["content"]))


def _in_order(left: Iterable[stand_ins.Left], every_line: Iterable[str]) -> list[stand_ins.Left]:
    """As they stand in these lines, and after that by source and by person. The names of one line
    are found in no order, and what the author looked at has to be the same as what he publishes."""
    said = list(every_line)

    def place(one: stand_ins.Left) -> tuple[int, int, bool, int, str, int]:
        at = (len(said), 0)
        if one.source_id is None:
            found = ((n, line.find(one.words)) for n, line in enumerate(said) if one.words in line)
            at = next(found, at)
        return (*at, one.source_id is None, one.source_id or 0, one.kind, one.subject_id)

    return sorted(left, key=place)


class _Problems:
    def __init__(self) -> None:
        self._found: list[tuple[list[Any], Problem]] = []  # each with what its key is made of

    def add(
        self,
        kind: str,
        about: int | str,
        name: str,
        words: str,
        *,
        source: store.Json | None = None,
        **where: Any,
    ) -> None:
        """`about` is the record or the section. For a source all that it says counts for the key,
        as which of several names in it is told can be another each time."""
        said = [kind, about, words if source is None else [source["kind"], source["fields"]]]
        places = {"subject_id": None, "source_id": None, "heading_id": None} | where
        self._found.append((said, Problem("", kind, name, words, **places)))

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


# --- what is beside the text


def _word(words: str) -> str:
    """As words are compared: without accents, dots, and capitals."""
    return evened(words.strip())[0].lower().rstrip(".")


def _in_names_of_sources(
    subjects: Iterable[Subject], sources: Iterable[store.Json], told: set[tuple[int | None, int]]
) -> Iterator[stand_ins.Left]:
    """Who made a source and could be somebody with a published name: the last name is the same,
    and the first one is too, or begins with the same letter, as "T. J. Avery" for Thomas.
    stand_ins.beside() tells only of a name that is one of theirs. `told` has what it told."""
    known = {
        one.id: [parts(name) for name in (one.name, *(other["name"] for other in one.others))]
        for one in subjects
        if has_one(one)
    }
    for source in sources:
        for said, given, lasts in _printed_names(source):
            for subject_id, theirs in known.items():
                if (source["id"], subject_id) not in told and any(
                    last and _word(last) in lasts and _could_be(first, given)
                    for first, last, _ in theirs
                ):
                    told.add((source["id"], subject_id))
                    yield stand_ins.Left(
                        "source_names_person", subject_id, said, source_id=source["id"]
                    )


def _printed_names(source: store.Json) -> Iterator[tuple[str, str, set[str]]]:
    """Each name of a person that it prints, as it is said, with the first names, and with what
    could be the last one."""
    printed = set(printed_strings(source["kind"], source["fields"]))
    order = ("literal", "given", "dropping-particle", "non-dropping-particle", "family")
    for field in NAMES:
        for one in source["fields"].get(field, []):
            if printed.isdisjoint(one.values()):
                continue
            said = " ".join(one[part] for part in order if part in one)
            if "literal" in one:
                given, last, _ = parts(said)
                yield said, given, {_word(last)}
            else:
                after = [one[part] for part in order[2:] if part in one]
                lasts = {_word(" ".join(after[n:])) for n in range(len(after))}
                yield said, one.get("given", ""), lasts


def _could_be(first: str, given: str) -> bool:
    """Whether one of these first names is that one, or an initial of it. The first of them only
    has to begin with the same letter, but a title can stand before it."""
    name = _word(first.split()[0])
    # "T.J." is two.
    said = [_word(word) for word in re.sub(r"\.(?=\w)", ". ", given).split()]
    return bool(name and said and said[0]) and (
        said[0][0] == name[0] or any(word in (name, name[0]) for word in said)
    )


def _with_relatives(part: Piece, subjects: Iterable[Subject]) -> Piece:
    """The part with a tag for each person who is named in it with the last name, and has no
    published one. stand_ins.beside() takes from a text only who is tagged in it, and tells of
    the relatives among them."""
    ways: dict[int, list[str]] = {}
    for one in subjects:
        if one.kind == "person" and not has_one(one) and not one.merged_into:
            # As they are said if they had a published name, which is the same one.
            same = Subject(name=one.name, published=one.name, others=one.others)
            last = parts(one.name)[1]
            whole = [way for way in forms(same) if last and way.endswith(f" {last}")]
            ways[one.id] = [*names_said(one), *(way for way in whole if way != last)]
    names = Names(ways, {})
    named = {
        subject_id
        for words in _every_line(part, [])
        for subject_ids, _ in names.places(words)
        for subject_id in subject_ids
    }
    tagged = [
        {
            "type": "text",
            "text": " ",
            "marks": [
                {
                    "type": TAG,
                    "attrs": {"id": f"{one:012}", "subject_id": one, "sub": "", "listed": False},
                }
            ],
        }
        for one in sorted(named)
    ]
    line = {"type": "paragraph", "content": tagged}
    return _copy(part, part.title, {"type": "doc", "content": [*_text(part)["content"], line]})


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


def _warnings(part: Piece, removed: set[int], left_out: int, *, is_empty: bool) -> list[str]:
    """`removed` are the sources that are no longer in the list."""
    text = _text(part)
    counts = {
        "come_back": sum(mark.kind == "comeBack" for mark in marks(text)),
        "source_needed": len(needed(text)),
        "suggestions": suggestions(text),
        "unsure_note": sum(note["unsure"] for note in footnotes(text)),
        "source_removed": sum(one.count for one in cited(text) if one.source_id in removed),
        "left_out": left_out,
    }
    found = [f"{code}:{count}" for code, count in counts.items() if count]
    return [*found, "nothing_written"] if is_empty else found


def _all_problems(
    db: Session,
    part: Piece,
    heading_id: str,
    audience: Audience,
    left: list[stand_ins.Left],
    subjects: list[Subject],
    tagged: set[int],
) -> list[Problem]:
    """What is left in the part, given as `left`, what is beside it, and the sections for guests
    in it. `tagged` are the records that it has tags for."""
    layout, cited_ids = read_layout(db), _cited_ids(part)
    used = [one for one in store.every(db) if one.id in cited_ids]
    by_source = {one.id: {"id": one.id, "kind": one.kind, "fields": one.fields} for one in used}
    # Readers see the title and the author of the book beside it.
    title_page = [layout.title, layout.subtitle, layout.author]
    entry = Entry(_with_relatives(part, subjects), None)
    beside = stand_ins.beside([entry], subjects, links.every(db), used, title_page)
    told = {(one.source_id, one.subject_id) for one in beside if one.source_id is not None}
    beside += _in_names_of_sources(subjects, by_source.values(), set(told))
    by_id = {one.id: one for one in subjects}
    in_it = tagged | {one.id for one in _named(part, subjects, by_source.values())}
    problems = _Problems()
    for one in [*_in_order(left, _every_line(part, [])), *_in_order(beside, title_page)]:
        # That one is told of the whole book, also of people who are not in this part.
        if one.kind != "stand_in_taken" or one.subject_id in in_it:
            problems.add(
                *(one.kind, one.subject_id, spoken(by_id[one.subject_id].name), one.words),
                subject_id=one.subject_id,
                source=by_source[one.source_id] if one.source_id is not None else None,
                source_id=one.source_id,
                heading_id=one.section_id,
            )
    if audience == Audience.PUBLIC:
        for section_id, name in guests_sections(db, part, heading_id):
            problems.add("holds_guests_section", section_id, name, name, heading_id=section_id)
    return problems.found()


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
    part, left_out = _known_only(part_of(piece, heading_id))
    subjects, library = subject_store.every(db), store.for_formatter(db)
    ends = subject_store.ends(db)
    refused = refusals(db, ends)
    named, left = _with_published_names(piece, part, subjects, refused)
    title, text = title_of(named.title)[0], _text(named)
    if heading_id:
        title, text = _on_its_own(text)
    blocks, more_left_out = _finished_blocks(db, _copy(part, title, text), library)

    by_id = {one.id: one for one in subjects}
    tagged = {ends.get(tag.subject_id, tag.subject_id) for tag in tags(_text(part))}
    rows = select(Source.id).where(Source.removed_at.is_(None))
    text_digest, names_digest = digests(piece, part, subjects, library, refused)
    return Release(
        title=title,
        blocks=blocks,
        problems=_all_problems(db, part, heading_id, audience, left, subjects, tagged),
        warnings=_warnings(
            part,
            _cited_ids(part) - set(db.scalars(rows)),
            left_out + more_left_out,
            is_empty=count_words(text) == 0 and not footnotes(text),
        ),
        real_names=sorted(
            {
                spoken(by_id[one].name)
                for one in tagged & by_id.keys()
                if by_id[one].kind == "person" and not has_one(by_id[one])
            }
        ),
        text_digest=text_digest,
        names_digest=names_digest,
    )
