"""A heading in a text, when it becomes the title of a piece, and the way back.

A title is plain and short, and a heading need not be either. So that nothing is lost:

* A heading of more than 300 characters is cut for the title, and stays whole as the first
  paragraph. On the way back that paragraph is the heading again.
* A private mark on a heading goes to the first paragraph that has words without a mark of its
  kind. If there is none, it becomes a stop with the same note, at the start.
* A tag on words of a heading goes to the first paragraph that has words: to the same ones, if
  they stand there, or else to its first word. Where there is no such paragraph, it goes to a
  heading under it in the same way, and where there are no words at all, onto a stop.
* A footnote or a source needed in a heading goes to the start of the first paragraph under that
  heading, or into a new one, so that it never comes to stand under another heading.
* Only bold, italic, suggestions, and the id of the heading go. Undo brings those back.

As in document.py, no function changes its arguments.
"""

import copy
import re
import unicodedata
from collections import Counter
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from itertools import takewhile

from clcbook.writing.document import (
    EMPTY,
    HEADING_NOTE_LENGTH,
    MAX_TAGS,
    STATUSES,
    TAG,
    Block,
    Doc,
    DocumentError,
    Node,
    new_id,
    notes,
    plain_text,
    private_marks,
    tag_marks,
    textblocks,
    word_spots,
)

TITLE_LENGTH = 300
DEFAULT_TITLE = "Untitled"


@dataclass(frozen=True)
class Whole:
    """What a section holds when it stands by itself."""

    title: str
    status: str
    note: str
    text: Doc


# The kind of a private mark or a tag, and its id. A tag may have the id of a private mark.
type _Key = tuple[str, str]


@dataclass(frozen=True)
class _Mark:
    kind: str
    attrs: Node
    is_stop: bool
    only_on_notes: bool  # on footnotes and sources needed, which keep their marks
    words: list[str]  # that a tag is on, each run of them

    @property
    def key(self) -> _Key:
        return self.kind, self.attrs["id"]


def heading(level: int, heading_id: str, title: str, status: str, note: str) -> Block:
    return {
        "type": "heading",
        "attrs": {"level": level, "id": heading_id, "status": status, "note": note, "marks": []},
        "content": [{"type": "text", "text": title}],
    }


def new_section(level: int, heading_id: str, title: str) -> list[Block]:
    return [heading(level, heading_id, title, STATUSES[0], ""), {"type": "paragraph"}]


def levels(doc: Doc) -> list[tuple[str, int]]:
    """The id and level of each heading."""
    return [
        (block["attrs"]["id"], block["attrs"]["level"])
        for block in doc["content"]
        if block["type"] == "heading"
    ]


def find(doc: Doc, heading_id: str) -> Block:
    """That heading itself, not a copy. DocumentError if it is not there."""
    blocks: list[Block] = doc["content"]
    for block in blocks:
        if block["type"] == "heading" and block["attrs"]["id"] == heading_id:
            return block
    raise DocumentError("not_found")


def title_of(words: str) -> tuple[str, bool]:
    """These words as a title, and whether all of them fit into it."""
    clean = "".join(
        char if unicodedata.category(char) != "Cc" else " " if char.isspace() else ""
        for char in words
    ).strip()
    if len(clean) > TITLE_LENGTH:
        return clean[:TITLE_LENGTH].strip(), False
    return clean or DEFAULT_TITLE, True


def _marks(block: Block) -> list[_Mark]:
    """The private marks and the tags on a heading and in it, each once."""
    stops = {n["attrs"]["id"] for n in block.get("content", []) if n["type"] == "stop"}
    found: dict[_Key, _Mark] = {}
    elsewhere = _count_marks([block]) - _count_marks(list(notes([block])))
    for kind, attrs in _all_marks([block]):
        key = kind, attrs["id"]
        is_stop = kind != TAG and attrs["id"] in stops
        # That of a whole section has its kind among them.
        says = {name: value for name, value in attrs.items() if name != "kind"}
        words = _tagged_words(block, attrs["id"]) if kind == TAG and key not in found else []
        found.setdefault(key, _Mark(kind, says, is_stop, key not in elsewhere, words))
    return list(found.values())


def _all_marks(nodes: list[Node]) -> Iterator[tuple[str, Node]]:
    """The private marks, and the tags but for those in the words of footnotes, which go along
    with them."""
    yield from private_marks(nodes)
    yield from ((TAG, attrs) for note_id, attrs in tag_marks(nodes) if note_id is None)


def _count_marks(nodes: list[Node]) -> Counter[_Key]:
    """In how many places each private mark and each tag is."""
    return Counter((kind, attrs["id"]) for kind, attrs in _all_marks(nodes))


def _own_paragraphs(blocks: list[Block]) -> list[Block]:
    """The paragraphs before the first heading, also those in lists and quotations."""
    own = takewhile(lambda block: block["type"] != "heading", blocks)
    return [found for block in own for found in textblocks(block)]


def _settle(blocks: list[Block], marks: list[_Mark], onto: str, moved: Sequence[Node] = ()) -> None:
    """Puts each mark that is not in the blocks on words in them, or else in as a stop.

    `onto` is the type of block that may take them. `moved` are the notes that came from the
    heading into the blocks: a mark on one of them that was on words too goes on words again, if
    there are any under the same heading. This one does change the blocks.
    """
    on_moved = _count_marks(list(moved))
    there = _count_marks(blocks) - on_moved
    everywhere = [found for block in blocks for found in textblocks(block) if found["type"] == onto]
    for mark in marks:
        if mark.key in there or mark.only_on_notes:
            continue
        places = everywhere
        if mark.key in on_moved and onto == "paragraph":
            places = _own_paragraphs(blocks)
        if mark.kind == TAG:
            _settle_tag(blocks, places, mark, onto, is_on_note=mark.key in on_moved)
            continue
        if not mark.is_stop:
            free: list[Node] = []
            for place in places:
                free = [
                    child
                    for child in place.get("content", [])
                    if child["type"] == "text"
                    and all(other["type"] != mark.kind for other in child.get("marks", []))
                ]
                if any(child["text"].strip() for child in free):
                    break
                free = []
            if free:
                for child in free:
                    child["marks"] = [
                        *child.get("marks", []),
                        {"type": mark.kind, "attrs": dict(mark.attrs)},
                    ]
                continue
            if mark.key in on_moved:
                continue
        if not places:
            places.append({"type": onto})
            blocks.insert(0, places[0])
        places[0]["content"] = [
            {"type": "stop", "attrs": mark.attrs},
            *places[0].get("content", []),
        ]


# --- tags


def _tagged_words(block: Block, tag_id: str) -> list[str]:
    """The words of a heading that this tag is on, without those of its notes. Each run once."""
    runs = [""]
    for node in block.get("content", []):
        if (words := plain_text([node], " ")) == "":
            continue  # a stop or a note does not divide a run
        if any(attrs["id"] == tag_id for _, attrs in tag_marks([node | {"content": []}])):
            runs[-1] += words
        else:
            runs.append("")
    return list(dict.fromkeys(run.strip() for run in runs if run.strip()))


def _find_words(words: str, text: str) -> Iterator[tuple[int, int]]:
    """Where these words stand in the text, not as a part of longer ones."""

    def goes_on(at: int) -> bool:
        around = text[max(0, at - 1) : at + 1]
        return 0 < at < len(text) and all(unicodedata.category(c)[0] in "LMN" for c in around)

    for found in re.finditer(r"\s+".join(map(re.escape, words.split())), text):
        if not goes_on(found.start()) and not goes_on(found.end()):
            yield found.span()


def _tag(place: Block, start: int, end: int, attrs: Node) -> bool:
    """Puts a tag on this stretch of the words of a paragraph or heading, which are counted as in
    plain_text(). False if a part of it has this tag, or as many tags as it may have."""

    result: list[Node] = []
    at = 0
    for node in place.get("content", []):
        size = len(plain_text([node], " "))
        first, last = max(start - at, 0), min(end - at, size)
        is_in = first < last if size else start < at < end
        at += size
        there = [mark["type"] for mark in node.get("marks", [])]
        has_room = there.count(TAG) < MAX_TAGS
        has_this = any(own["id"] == attrs["id"] for _, own in tag_marks([node | {"content": []}]))
        if is_in and size and (has_this or not has_room):
            return False
        if not is_in or not has_room:
            result.append(node)
            continue
        new = copy.deepcopy(node)
        new["marks"] = [*new.get("marks", []), {"type": TAG, "attrs": dict(attrs)}]
        if node["type"] != "text":
            result.append(new)
            continue
        words = node["text"]
        if first > 0:
            result.append(copy.deepcopy(node) | {"text": words[:first]})
        result.append(new | {"text": words[first:last]})
        if last < size:
            result.append(copy.deepcopy(node) | {"text": words[last:]})
    place["content"] = result
    return True


def _settle_tag(
    blocks: list[Block], places: list[Block], tag: _Mark, onto: str, *, is_on_note: bool
) -> None:
    """Puts a tag of a heading on words in the blocks, and never on more than need be: on its own
    in the first of the places that has words, or else on the first word there. The new title of
    the heading takes it whole.

    If the places have no words, a heading under them will do, or else a stop, unless the tag is
    on a note that came along. This one does change the blocks.
    """
    under = [block for block in blocks if block["type"] == "heading" and not is_on_note]
    for place in [*places, *(under if onto == "paragraph" else [])]:
        text = plain_text(place.get("content", []), " ")
        done = [
            next((True for spot in _find_words(run, text) if _tag(place, *spot, tag.attrs)), False)
            # The longest first, as a shorter one may be a part of it.
            for run in sorted(tag.words, key=len, reverse=True)
        ]
        if any(done):
            return
        others = word_spots(text) if onto == "paragraph" else [(0, len(text))]
        if any(_tag(place, *spot, tag.attrs) for spot in others):
            return
    if is_on_note:
        return
    if not places:
        places.append({"type": onto})
        blocks.insert(0, places[0])
    # One stop is enough for all, as long as it has room.
    first = places[0].get("content", [])
    own = first[0].get("marks", []) if first and first[0]["type"] == "stop" else []
    if 0 < len(own) < MAX_TAGS and all(mark["type"] == TAG for mark in own):
        own.append({"type": TAG, "attrs": dict(tag.attrs)})
        return
    stop: Node = {"type": "stop", "attrs": {"id": new_id(), "note": ""}}
    stop["marks"] = [{"type": TAG, "attrs": dict(tag.attrs)}]
    places[0]["content"] = [stop, *first]


def _take_notes(blocks: list[Block], given: list[Node]) -> None:
    """Puts these at the start of the first paragraph before any heading, or into a new one. This
    one does change the blocks."""
    if not given:
        return
    own = _own_paragraphs(blocks)
    if not own:
        own = [{"type": "paragraph"}]
        blocks.insert(0, own[0])
    first = own[0]
    first["content"] = [*given, *first.get("content", [])]


def from_heading(blocks: list[Block]) -> Whole:
    """The blocks of a section or topic, heading first, as a piece of their own.

    Its topics become sections. A split brings later sections along, whose topics stay topics.
    """
    first, *rest = copy.deepcopy(blocks)
    title, fits = title_of(plain_text(first.get("content", []), " "))
    for block in rest:
        if block["type"] == "heading":
            if block["attrs"]["level"] == 1:
                break
            block["attrs"]["level"] = 1
    if not fits:
        rest.insert(0, {"type": "paragraph", "content": first["content"]})
    rest = rest or copy.deepcopy(EMPTY["content"])
    moved = list(notes([first])) if fits else []
    _take_notes(rest, moved)
    _settle(rest, _marks(first), "paragraph", moved)
    attrs = first["attrs"]
    return Whole(title, attrs["status"], attrs["note"], {"type": "doc", "content": rest})


def to_heading(
    title: str, status: str, note: str, text: Doc, level: int, heading_id: str
) -> list[Block]:
    """A piece as a section or topic: its sections become topics, and its topics stay topics."""
    rest = copy.deepcopy(text["content"])
    first = heading(level, heading_id, title, status, note)
    opening = rest[0].get("content", []) if rest[0]["type"] == "paragraph" else []
    if title_of(plain_text(opening, " ")) == (title, False):
        first["content"] = opening
        del rest[0]
    for block in rest:
        if block["type"] == "heading":
            block["attrs"]["level"] = 2
    return [first, *rest]


def rename(doc: Doc, heading_id: str, title: str) -> Doc:
    """The text with new words in that heading, which keeps its marks and stops.

    Its footnotes and sources needed come after the new words.
    """
    result = copy.deepcopy(doc)
    block = find(result, heading_id)
    marks = _marks(block)
    kept = list(notes([block]))
    block["content"] = [{"type": "text", "text": title}, *kept]
    _settle([block], marks, "heading", kept)
    return result


def fold(doc: Doc, heading_id: str) -> Doc:
    """The text with that topic joined to what is before it.

    Its title becomes a paragraph, and its note goes to the heading before. DocumentError if
    there is no heading before it, or if that one has no room for the note.
    """
    result = copy.deepcopy(doc)
    block = find(result, heading_id)
    content = result["content"]
    index = content.index(block)
    before = [other for other in content[:index] if other["type"] == "heading"]
    if not before:
        raise DocumentError("not_possible")
    attrs = before[-1]["attrs"]
    note = "\n".join(filter(None, (attrs["note"], block["attrs"]["note"])))
    if len(note) > HEADING_NOTE_LENGTH:
        raise DocumentError("not_possible")
    attrs["note"] = note
    end = index + 1
    while end < len(content) and content[end]["type"] != "heading":
        end += 1
    own = content[index + 1 : end]
    if block.get("content"):
        own.insert(0, {"type": "paragraph", "content": block["content"]})
    _settle(own, _marks(block), "paragraph")
    result["content"] = content[:index] + own + content[end:]
    return result


def replace(doc: Doc, heading_id: str, *, attrs: Node, content: list[Node] | None = None) -> Doc:
    """The text with these attributes of that heading changed, and its content if given."""
    result = copy.deepcopy(doc)
    block = find(result, heading_id)
    block["attrs"] |= attrs
    if content is not None:
        block.pop("content", None)
        if content:
            block["content"] = copy.deepcopy(content)
    return result
