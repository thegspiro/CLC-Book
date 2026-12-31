r"""The rules for a text: what shape it may have, how its words are counted, and how a
section is cut out of it and put into another.

A text is Tiptap's JSON. check() is the only function that takes input from outside; every
other function expects a text, or blocks of one, that has passed it. No function changes its
arguments, and what one returns shares nothing with them.

How words are counted. The browser's counter (web/src/writing/words.ts) must do the same:

* The text of one paragraph or heading is its text nodes joined as they are, so that bold,
  italic, and marks do not divide a word. A hardBreak is a new line. A stop is nothing,
  and so are a source needed and a footnote with all its words.
  Paragraphs and headings are counted one by one, so a block edge always divides words.
  A photo is no word, and neither is its caption.
* It is split at every \p{White_Space} character, at every em dash (U+2014), and at every
  en dash (U+2013) that does not stand between two digits (\p{Nd}), so that a range of years
  is one word.
* A piece counts if it holds a letter or a number (\p{L} or \p{N}).
"""

import copy
import re
import secrets
import unicodedata
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from typing import Any, Literal

Doc = dict[str, Any]
Block = dict[str, Any]
Node = dict[str, Any]
On = Literal["words", "place", "section"]

EMPTY: Doc = {"type": "doc", "content": [{"type": "paragraph"}]}

STATUSES = ("not_started", "drafting", "ready", "done")
PRIVATE_KINDS = ("comeBack", "reEdit", "like")
_STOP_KIND = "comeBack"  # a stop is Come back at a place with no words selected

MAX_LIST_DEPTH = 6
MAX_NODES = 500_000  # more than a request of 8 MB can carry
HEADING_NOTE_LENGTH = 5_000
MARK_NOTE_LENGTH = 2_000
EXCERPT_LENGTH = 80
MAX_PARTS = 20  # of a footnote
FOOTNOTE_LENGTH = 10_000  # all its words together
BESIDE_LENGTH = 500  # what stands before or after a source in a footnote
LOCATOR_LENGTH = 100
LOCATORS = ("page", "time", "chapter", "section", "number", "volume")
SUGGESTED_LENGTH = 20_000  # the words before, and all the new ones together
SUGGESTED_BY_LENGTH = 100
MAX_SOURCE_ID = 2**53 - 1  # the largest whole number that the browser is sure of
TAG = "tag"  # says which person, place, or thing the words are about
MAX_TAGS = 20  # on the same words
SUBHEADING_LENGTH = 200
MAX_SUBJECT_ID = MAX_SOURCE_ID
MAX_PHOTO_ID = MAX_SOURCE_ID
PHOTO_SIZES = ("text", "half", "page")
CAPTION_LENGTH = 2_000

_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789"
_ID_LENGTH = 12
_ID = re.compile(rf"[a-z0-9]{{{_ID_LENGTH}}}")

# Exactly \p{White_Space}. Python's \s and str.split() take a few characters more.
_SPACE = "\t-\r \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000"
# In a str pattern \d is \p{Nd}.
_ONLY_SPACE = re.compile(rf"[{_SPACE}]*")
_BETWEEN_WORDS = re.compile(rf"[{_SPACE}\u2014]+|(?<!\d)\u2013|\u2013(?!\d)")

_LISTS = frozenset({"bulletList", "orderedList"})
_TOP = _LISTS | {"paragraph", "heading", "blockquote", "sceneBreak", "photo"}
_PARAGRAPHS = frozenset({"paragraph"})
_ITEMS = frozenset({"listItem"})
_ITEM_REST = _LISTS | _PARAGRAPHS
_NOTES = frozenset({"footnote", "sourceNeeded"})
_NO_WORDS = _NOTES | {"stop"}  # what stands in a line without being any of its words
_INLINE = _NO_WORDS | {"text", "hardBreak"}

# The marks that may stand on what is in a line: on new words, in a footnote, and in the text.
_LOOKS = ("bold", "italic")
_IN_NOTE = (*_LOOKS, "suggestion", TAG)
_IN_LINE = (*_IN_NOTE, *PRIVATE_KINDS)
_UNSEEN = frozenset(_IN_LINE) - frozenset(_LOOKS)  # but by those who write
_MOST_MARKS = len(_IN_LINE) - 1 + MAX_TAGS  # each kind once, but for the tags

# Where a sentence may end: the word before it, the sign, and the space after it.
_SENTENCE_END = re.compile(r"(\w*)([.!?\u2026])[\"'\u2019\u201d)\]]*\s+(?=\S)")


class DocumentError(Exception):
    """A text that is not accepted, or a place in one that is not there."""

    def __init__(self, code: str = "bad_text") -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class MarkPlace:
    """One private mark, however many places its id stands on."""

    id: str
    kind: str
    note: str
    excerpt: str
    section_id: str | None  # the heading, section or topic, under which it starts
    on: On  # where it starts: on words, on none of them (a stop), or on a whole section


@dataclass(frozen=True)
class Cited:
    """A source that footnotes under one heading cite."""

    source_id: int
    count: int  # of the footnotes; one that names it twice counts once
    section_id: str | None


@dataclass(frozen=True)
class Needed:
    """A place that needs a source."""

    id: str
    note: str
    excerpt: str
    section_id: str | None


@dataclass(frozen=True)
class Tagged:
    """One tag, however many places its id stands on."""

    id: str
    subject_id: int
    sub: str  # the subheading in the index, or ""
    listed: bool  # not if it is a passing mention, which the index leaves out
    excerpt: str
    section_id: str | None  # the heading, section or topic, under which it starts
    note_id: str | None  # the footnote in whose words it stands
    blocks: int  # the paragraphs and headings that it stands on


@dataclass(frozen=True)
class Placed:
    """A photo where it stands in the text. The same one may stand in many places."""

    id: str  # of the place
    photo_id: int
    size: str
    caption: list[Node] | None  # None for the one of the library
    section_id: str | None


@dataclass
class Section:
    """A section or a topic. A section's words, marks and photos include those of its topics."""

    id: str
    title: str
    level: int
    status: str
    note: str
    words: int = 0
    photos: int = 0
    marks: list[MarkPlace] = field(default_factory=list)
    topics: list[Section] = field(default_factory=list)


# --- checking


def _require(condition: bool) -> None:
    if not condition:
        raise DocumentError


def _object(value: object, required: set[str], optional: frozenset[str] = frozenset()) -> Node:
    """The value, if it is an object with all the required keys and no unknown one."""
    if not isinstance(value, dict):
        raise DocumentError
    _require(required <= value.keys() <= required | optional)
    return value


def _string(value: object, limit: int | None = None) -> str:
    """The value, if it is a string that can be stored: no NUL and no half of a character."""
    if not isinstance(value, str) or "\0" in value:
        raise DocumentError
    _require(limit is None or len(value) <= limit)
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        raise DocumentError from None
    return value


def _one_of(value: object, allowed: frozenset[str] | tuple[str, ...]) -> str:
    if not isinstance(value, str) or value not in allowed:
        raise DocumentError
    return value


def _id(value: object) -> str:
    if not isinstance(value, str) or _ID.fullmatch(value) is None:
        raise DocumentError
    return value


class _Checker:
    """Copies a text while checking it, with a stack of its own instead of recursion."""

    def __init__(self) -> None:
        self.nodes = 0
        self.headings: set[str] = set()
        self.marks: dict[str, tuple[str, str]] = {}  # id: kind and note
        self.suggestions: dict[str, Node] = {}  # id: attributes
        # By its id, what a tag says, and the footnote in whose words it is.
        self.tags: dict[str, tuple[int, str, bool, str | None]] = {}
        self.notes: set[str] = set()  # the ids of footnotes and sources needed
        self.photos: set[str] = set()  # the ids of their places
        # What is still to be read: a list of children, the list their copies go into,
        # the node types allowed there, and how many lists surround them.
        self.stack: list[tuple[list[Any], list[Node], frozenset[str], int]] = []

    def check(self, value: object) -> Doc:
        doc = _object(value, {"type", "content"})
        _require(doc["type"] == "doc")
        result: Doc = {"type": "doc", "content": []}
        self.later(doc["content"], result["content"], _TOP, 0)
        while self.stack:
            children, copies, allowed, depth = self.stack.pop()
            for position, child in enumerate(children):
                # The first child of a list item is a paragraph.
                here = _PARAGRAPHS if position == 0 and allowed is _ITEM_REST else allowed
                copies.append(self.node(child, here, depth))
        return result

    def later(self, value: object, copies: list[Node], allowed: frozenset[str], depth: int) -> None:
        if not isinstance(value, list) or not value:
            raise DocumentError
        self.nodes += len(value)
        _require(self.nodes <= MAX_NODES)
        self.stack.append((value, copies, allowed, depth))

    def node(self, value: object, allowed: frozenset[str], depth: int) -> Node:
        if not isinstance(value, dict):
            raise DocumentError
        kind = _one_of(value.get("type"), allowed)
        if kind == "text":
            return self.text(value)
        if kind == "sceneBreak":
            _object(value, {"type"})
            return {"type": kind}
        if kind == "photo":
            _object(value, {"type", "attrs"})
            return {"type": kind, "attrs": self.photo(value["attrs"])}
        # ProseMirror gives a break, a stop, or a note the marks of the text around it.
        if kind == "hardBreak":
            _object(value, {"type"}, frozenset({"marks"}))
            return self.marked({"type": kind}, value)
        if kind == "stop":
            _object(value, {"type", "attrs"}, frozenset({"marks"}))
            attrs = _object(value["attrs"], {"id", "note"})
            return self.marked({"type": kind, "attrs": self.private(_STOP_KIND, attrs)}, value)
        if kind in _NOTES:
            _object(value, {"type", "attrs"}, frozenset({"marks"}))
            read = self.footnote if kind == "footnote" else self.source_needed
            return self.marked({"type": kind, "attrs": read(value["attrs"])}, value)
        result: Node = {"type": kind}
        content = frozenset[str]()
        if kind == "paragraph" or kind == "heading":
            keys = {"type", "attrs"} if kind == "heading" else {"type"}
            _object(value, keys, frozenset({"content"}))
            if kind == "heading":
                result["attrs"] = self.heading(value["attrs"])
            content = _INLINE
        else:
            _object(value, {"type", "content"})
            if kind in _LISTS:
                depth += 1
                _require(depth <= MAX_LIST_DEPTH)
                content = _ITEMS
            elif kind == "listItem":
                content = _ITEM_REST
            else:
                content = _PARAGRAPHS
        if "content" in value:
            result["content"] = []
            self.later(value["content"], result["content"], content, depth)
        return result

    def note_id(self, value: object) -> str:
        note_id = _id(value)
        _require(note_id not in self.notes)
        self.notes.add(note_id)
        return note_id

    def source_needed(self, value: object) -> Node:
        attrs = _object(value, {"id", "note"})
        return {"id": self.note_id(attrs["id"]), "note": _string(attrs["note"], MARK_NOTE_LENGTH)}

    def footnote(self, value: object) -> Node:
        attrs = _object(value, {"id", "unsure", "parts"})
        note_id = self.note_id(attrs["id"])
        given = attrs["parts"]
        _require(isinstance(attrs["unsure"], bool))
        if not isinstance(given, list) or not 0 < len(given) <= MAX_PARTS:
            raise DocumentError
        parts: list[Node] = []
        length = 0
        for part in given:
            if not isinstance(part, dict):
                raise DocumentError
            if _one_of(part.get("type"), ("words", "source")) == "source":
                parts.append(self.source(part))
                continue
            content = _object(part, {"type", "content"})["content"]
            if not isinstance(content, list) or not content:
                raise DocumentError
            words: list[Node] = []
            for child in content:
                if not isinstance(child, dict) or child.get("type") != "text":
                    raise DocumentError
                words.append(self.text(child, note_id, _IN_NOTE))
                length += len(words[-1]["text"])
                _require(length <= FOOTNOTE_LENGTH)
            parts.append({"type": "words", "content": words})
        return {"id": note_id, "unsure": attrs["unsure"], "parts": parts}

    def source(self, part: Node) -> Node:
        """Whether there is such a source is not asked, so that no save is refused for it."""
        _object(part, {"type", "source_id", "locator", "prefix", "suffix"})
        source_id = part["source_id"]
        # type(), because True and 1.0 equal 1.
        _require(type(source_id) is int and 1 <= source_id <= MAX_SOURCE_ID)
        locator = part["locator"]
        if locator is not None:
            _object(locator, {"type", "value"})
            where = _string(locator["value"], LOCATOR_LENGTH)
            _require(_ONLY_SPACE.fullmatch(where) is None)
            locator = {"type": _one_of(locator["type"], LOCATORS), "value": where}
        return {
            "type": "source",
            "source_id": source_id,
            "locator": locator,
            "prefix": _string(part["prefix"], BESIDE_LENGTH),
            "suffix": _string(part["suffix"], BESIDE_LENGTH),
        }

    def photo(self, value: object) -> Node:
        """Whether there is such a photo is not asked, as with a source."""
        attrs = _object(value, {"id", "photo_id", "size", "caption"})
        place_id, photo_id, caption = _id(attrs["id"]), attrs["photo_id"], attrs["caption"]
        _require(place_id not in self.photos)
        self.photos.add(place_id)
        # type(), because True and 1.0 equal 1.
        _require(type(photo_id) is int and 1 <= photo_id <= MAX_PHOTO_ID)
        return {
            "id": place_id,
            "photo_id": photo_id,
            "size": _one_of(attrs["size"], PHOTO_SIZES),
            "caption": None if caption is None else self.plain_words(caption, CAPTION_LENGTH),
        }

    def plain_words(self, value: object, limit: int) -> list[Node]:
        """Texts with no more than bold and italic, so long at most together. There may be none."""
        if not isinstance(value, list):
            raise DocumentError
        words: list[Node] = []
        length = 0
        for child in value:
            if not isinstance(child, dict) or child.get("type") != "text":
                raise DocumentError
            words.append(self.text(child, allowed=_LOOKS))
            length += len(words[-1]["text"])
            _require(length <= limit)
        return words

    def text(
        self, value: Node, note_id: str | None = None, allowed: tuple[str, ...] = _IN_LINE
    ) -> Node:
        _object(value, {"type", "text"}, frozenset({"marks"}))
        result: Node = {"type": "text", "text": _string(value["text"])}
        _require(result["text"] != "")
        return self.marked(result, value, note_id, allowed)

    def marked(
        self,
        result: Node,
        value: Node,
        note_id: str | None = None,
        allowed: tuple[str, ...] = _IN_LINE,
    ) -> Node:
        """Adds to the copy of an inline node the marks it was given. In the words of a footnote,
        its id is given too."""
        if "marks" not in value:
            return result
        given = value["marks"]
        if not isinstance(given, list) or not 0 < len(given) <= _MOST_MARKS:
            raise DocumentError
        seen: set[str] = set()
        tags: set[str] = set()
        result["marks"] = []
        for mark in given:
            if not isinstance(mark, dict):
                raise DocumentError
            kind = _one_of(mark.get("type"), allowed)
            if kind == TAG:
                attrs = self.tag(_object(mark, {"type", "attrs"})["attrs"], note_id)
                _require(attrs["id"] not in tags)
                tags.add(attrs["id"])
                result["marks"].append({"type": kind, "attrs": attrs})
                continue
            _require(kind not in seen)
            seen.add(kind)
            if kind == "suggestion":
                attrs = self.suggestion(_object(mark, {"type", "attrs"})["attrs"])
                result["marks"].append({"type": kind, "attrs": attrs})
            elif kind in PRIVATE_KINDS:
                attrs = _object(_object(mark, {"type", "attrs"})["attrs"], {"id", "note"})
                result["marks"].append({"type": kind, "attrs": self.private(kind, attrs)})
            else:
                _object(mark, {"type"})
                result["marks"].append({"type": kind})
        _require(len(tags) <= MAX_TAGS)
        return result

    def tag(self, value: object, note_id: str | None) -> Node:
        """What a tag says, which must agree wherever its id stands. That is in the text or in
        one footnote. Whether there is such a record is not asked, as with a source."""
        attrs = _object(value, {"id", "subject_id", "sub", "listed"})
        tag_id, subject_id, listed = _id(attrs["id"]), attrs["subject_id"], attrs["listed"]
        # type(), because True and 1.0 equal 1.
        if type(subject_id) is not int or not isinstance(listed, bool):
            raise DocumentError
        _require(1 <= subject_id <= MAX_SUBJECT_ID)
        sub = _string(attrs["sub"], SUBHEADING_LENGTH)
        says = (subject_id, sub, listed, note_id)
        _require(self.tags.setdefault(tag_id, says) == says)
        return {"id": tag_id, "subject_id": subject_id, "sub": sub, "listed": listed}

    def suggestion(self, value: object) -> Node:
        """What is suggested, which must agree wherever the id stands. Whether the words before
        are still there is not asked, so that no save is refused for it: see suggestions()."""
        attrs = _object(value, {"id", "by", "was", "words"})
        was = _string(attrs["was"], SUGGESTED_LENGTH)
        _require(was != "")
        words = self.plain_words(attrs["words"], SUGGESTED_LENGTH)
        by = _string(attrs["by"], SUGGESTED_BY_LENGTH)
        id_ = _id(attrs["id"])
        result = {"id": id_, "by": by, "was": was, "words": words}
        _require(self.suggestions.setdefault(id_, result) == result)
        return result

    def private(self, kind: str, attrs: Node) -> Node:
        """The id and note of a private mark, which must agree wherever the id stands."""
        mark_id = _id(attrs["id"])
        note = _string(attrs["note"], MARK_NOTE_LENGTH)
        _require(self.marks.setdefault(mark_id, (kind, note)) == (kind, note))
        return {"id": mark_id, "note": note}

    def heading(self, value: object) -> Node:
        attrs = _object(value, {"level", "id", "status", "note", "marks"})
        level = attrs["level"]
        # type(), because True and 1.0 equal 1.
        _require(type(level) is int and level in (1, 2))
        heading_id = _id(attrs["id"])
        _require(heading_id not in self.headings)
        self.headings.add(heading_id)
        given = attrs["marks"]
        if not isinstance(given, list) or len(given) > len(PRIVATE_KINDS):
            raise DocumentError
        section_marks: list[Node] = []
        seen: set[str] = set()
        for entry in given:
            _object(entry, {"kind", "id", "note"})
            kind = _one_of(entry["kind"], PRIVATE_KINDS)
            _require(kind not in seen)
            seen.add(kind)
            section_marks.append({"kind": kind, **self.private(kind, entry)})
        return {
            "level": level,
            "id": heading_id,
            "status": _one_of(attrs["status"], STATUSES),
            "note": _string(attrs["note"], HEADING_NOTE_LENGTH),
            "marks": section_marks,
        }


def check(doc: object) -> Doc:
    """A clean copy of the text, or DocumentError if anything in it is not allowed."""
    return _Checker().check(doc)


# --- reading


def _walk(blocks: list[Block]) -> Iterator[Node]:
    """Every node, in the order of the text."""
    stack = list(reversed(blocks))
    while stack:
        node = stack.pop()
        yield node
        stack.extend(reversed(node.get("content", [])))


def textblocks(block: Block) -> Iterator[Node]:
    """The paragraphs and headings in a block, however deep, in the order of the text."""
    return (node for node in _walk([block]) if node["type"] in ("paragraph", "heading"))


def plain_text(nodes: list[Node], line_break: str) -> str:
    """The words of a paragraph or heading, without its marks, stops, and notes."""
    return "".join(
        node["text"] if node["type"] == "text" else line_break
        for node in nodes
        if node["type"] not in _NO_WORDS
    )


# Where no space belongs between two parts of a note. The formatter has the same rule for notes that
# cite a source: see citations/src/spaces.ts.
_NO_SPACE_BEFORE = re.compile(
    r"[\s,.;:!?)\]\u2019\u201d\u2014\u2013]|'(?:s|d|m|ll|re|ve|t)?(?![^\W_])", re.IGNORECASE
)
_NO_SPACE_AFTER = re.compile(
    r"""(?:[\s([\u201c\u2018\u2014\u2013]|(?:^|[\s([\u201c\u2018\u2014\u2013])["']+)\Z"""
)


def _needs_space(before: str, after: str) -> bool:
    if not before or not after:
        return False
    if _NO_SPACE_BEFORE.match(after) or _NO_SPACE_AFTER.search(before):
        return False
    return not (after.startswith('"') and before.count('"') % 2 == 1)


def typed_words(parts: list[Node]) -> list[Node]:
    """The texts that were typed in a note. A part that was added to another has a space before
    it, where one belongs. What is in one part stays exactly as it is."""
    found: list[Node] = []
    before = ""
    for part in parts:
        if part["type"] != "words":
            continue
        words = "".join(node["text"] for node in part["content"])
        if _needs_space(before, words):
            found.append({"type": "text", "text": " "})
            before += " "
        found += part["content"]
        before += words
    return found


def typed_in(note: Node) -> str:
    """All that was typed in a footnote or a source needed."""
    if note["type"] == "sourceNeeded":
        return str(note["attrs"]["note"])
    said = []
    for part in note["attrs"]["parts"]:
        if part["type"] == "words":
            said.append("".join(node["text"] for node in part["content"]))
        else:
            where = part["locator"]["value"] if part["locator"] else ""
            said.append(" ".join(filter(None, (part["prefix"], where, part["suffix"]))))
    return "".join(said)


def _words(block: Block) -> int:
    return sum(
        # isalpha() is \p{L}. Nearly every word ends the search there, and far sooner.
        piece[:1].isalpha() or any(unicodedata.category(char)[0] in "LN" for char in piece)
        for textblock in textblocks(block)
        for piece in _BETWEEN_WORDS.split(plain_text(textblock.get("content", []), "\n"))
    )


def word_spots(text: str) -> Iterator[tuple[int, int]]:
    """Where each word begins and ends, of those that are counted."""
    start = 0
    for end, after in [*(gap.span() for gap in _BETWEEN_WORDS.finditer(text)), (len(text),) * 2]:
        if any(unicodedata.category(char)[0] in "LN" for char in text[start:end]):
            yield start, end
        start = after


def count_words(doc: Doc) -> int:
    return sum(_words(block) for block in doc["content"])


def private_marks(blocks: list[Block]) -> Iterator[tuple[str, Node]]:
    """The kind of every private mark, and the object in the text that holds its id and note."""
    for node in _walk(blocks):
        if node["type"] == "heading":
            for entry in node["attrs"]["marks"]:
                yield entry["kind"], entry
        elif node["type"] == "stop":
            yield _STOP_KIND, node["attrs"]
        for mark in node.get("marks", []):
            if mark["type"] in PRIVATE_KINDS:
                yield mark["type"], mark["attrs"]


def tag_marks(blocks: list[Block]) -> Iterator[tuple[str | None, Node]]:
    """The object in the text that holds what a tag says, for each place of each tag, and the id
    of the footnote if it is in the words of one."""
    return _marks_of(TAG, blocks)


def _marks_of(kind: str, blocks: list[Block]) -> Iterator[tuple[str | None, Node]]:
    """The same for the marks of any kind that may stand in the words of a footnote."""
    for node in _walk(blocks):
        for mark in node.get("marks", []):
            if mark["type"] == kind:
                yield None, mark["attrs"]
        if node["type"] == "footnote":
            for part in node["attrs"]["parts"]:
                for child in part.get("content", []):
                    for mark in child.get("marks", []):
                        if mark["type"] == kind:
                            yield node["attrs"]["id"], mark["attrs"]


def notes(blocks: list[Block]) -> Iterator[Node]:
    """The footnotes and sources needed themselves, not copies, in the order of the text."""
    return (node for node in _walk(blocks) if node["type"] in _NOTES)


def photo_blocks(blocks: list[Block]) -> Iterator[Block]:
    """The photos themselves, not copies. They stand at the top and nowhere else."""
    return (block for block in blocks if block["type"] == "photo")


def with_blocks(doc: Doc, new: Iterable[tuple[int, Block]]) -> Doc:
    """The text with each of these before the block at the top that has this number now, or after
    the last. Those with the same number stay in their order."""
    content = list(doc["content"])
    for at, block in reversed(sorted(new, key=lambda one: one[0])):
        content.insert(at, block)
    return {"type": "doc", "content": content}


def photos(doc: Doc) -> list[Placed]:
    """The photos in the order of the text, whether or not there still is each."""
    found: list[Placed] = []
    section_id: str | None = None
    for block in doc["content"]:
        if block["type"] == "heading":
            section_id = block["attrs"]["id"]
        elif block["type"] == "photo":
            found.append(Placed(**copy.deepcopy(block["attrs"]), section_id=section_id))
    return found


def footnotes(doc: Doc) -> list[Node]:
    """The attributes of each footnote in the order of the text, as the formatter takes them."""
    return [
        node["attrs"]
        for node in notes(without_private(doc)["content"])
        if node["type"] == "footnote"
    ]


def _stretches(blocks: list[Block]) -> Iterator[list[Node]]:
    """What is in each paragraph and heading, and in each words part of its footnotes."""
    for block in blocks:
        for textblock in textblocks(block):
            inline = textblock.get("content", [])
            yield inline
            for node in inline:
                if node["type"] == "footnote":
                    yield from (p["content"] for p in node["attrs"]["parts"] if "content" in p)


def _suggestion(node: Node) -> Node | None:
    """The attributes of the suggestion on it."""
    for mark in node.get("marks", []):
        if mark["type"] == "suggestion":
            attrs: Node = mark["attrs"]
            return attrs
    return None


def suggestions(doc: Doc) -> int:
    """How many are live: the words that each is for stand there as they were, in one stretch with
    no other word and no break between them. Any other is stale, and counts for nothing."""
    found: dict[str, tuple[str, list[str]]] = {}  # id: the words before, and those there now
    divided: set[str] = set()
    for stretch in _stretches(doc["content"]):
        last: str | None = None  # the id on the text before
        for node in stretch:
            if node["type"] in _NO_WORDS:
                continue
            attrs = _suggestion(node) if node["type"] == "text" else None
            if attrs is None:
                last = None
                continue
            id_ = attrs["id"]
            if id_ in found and id_ != last:
                divided.add(id_)
            found.setdefault(id_, (attrs["was"], []))[1].append(node["text"])
            last = id_
    return sum(id_ not in divided and "".join(texts) == was for id_, (was, texts) in found.items())


def without_suggestions(nodes: list[Node]) -> list[Node]:
    """A copy of what is in a line without the suggestions, also those in its footnotes. Text that
    only they had divided is joined again."""
    kept: list[Node] = []
    joined: list[list[str]] = []  # for each kept node, the texts it is made of
    was_suggested = False
    for given in nodes:
        is_suggested = _suggestion(given) is not None
        node = copy.deepcopy(given)
        if is_suggested:
            node["marks"] = [mark for mark in node["marks"] if mark["type"] != "suggestion"]
            if not node["marks"]:
                del node["marks"]
        if node["type"] == "footnote":
            for part in node["attrs"]["parts"]:
                if part["type"] == "words":
                    part["content"] = without_suggestions(part["content"])
        last = kept[-1] if kept else None
        if (
            (is_suggested or was_suggested)
            and last is not None
            and last["type"] == node["type"] == "text"
            and last.get("marks") == node.get("marks")
        ):
            joined[-1].append(node["text"])
        else:
            kept.append(node)
            joined.append([node.get("text", "")])
        was_suggested = is_suggested
    for node, texts in zip(kept, joined, strict=True):
        if node["type"] == "text":
            node["text"] = "".join(texts)
    return kept


def _lines(doc: Doc) -> Iterator[tuple[str | None, list[Node]]]:
    """What is in each paragraph and heading, with the heading that it is under."""
    section_id: str | None = None
    for block in doc["content"]:
        for textblock in textblocks(block):
            if textblock["type"] == "heading":
                section_id = textblock["attrs"]["id"]
            yield section_id, textblock.get("content", [])


def cited(doc: Doc) -> list[Cited]:
    """Each source once for each heading it is cited under, in the order of the text."""
    count: dict[tuple[int, str | None], int] = {}
    for section_id, line in _lines(doc):
        for node in line:
            if node["type"] != "footnote":
                continue
            parts = node["attrs"]["parts"]
            for source_id in dict.fromkeys(p["source_id"] for p in parts if p["type"] == "source"):
                count[source_id, section_id] = count.get((source_id, section_id), 0) + 1
    return [Cited(source_id, many, section_id) for (source_id, section_id), many in count.items()]


def needed(doc: Doc) -> list[Needed]:
    """The places that need a source, in the order of the text.

    The excerpt is the end of the sentence before the place, or if nothing is before it in its
    paragraph, the words after it.
    """
    found: list[Needed] = []
    for section_id, line in _lines(doc):
        # All kept as the line is read, so that many places do not mean reading it many times.
        opening: str | None = None
        excerpt: str | None = None  # until there are more words
        before = ""  # only the end of it
        for node in line:
            if node["type"] != "sourceNeeded":
                if node["type"] not in _NO_WORDS:
                    before = (before + plain_text([node], " "))[-2 * EXCERPT_LENGTH :]
                    excerpt = None
                continue
            if excerpt is None:
                excerpt = last_sentence(before)[-EXCERPT_LENGTH:].strip()
            if excerpt == "":
                if opening is None:
                    opening = plain_text(line, " ").strip()[:EXCERPT_LENGTH]
                excerpt = opening
            attrs = node["attrs"]
            found.append(Needed(attrs["id"], attrs["note"], excerpt, section_id))
    return found


def last_sentence(words: str) -> str:
    """The last sentence, or what there is of it. Rather too much of it than too little."""
    words = words.strip()
    return words[max(_sentence_ends(words), default=0) :]


def first_sentence(words: str) -> str:
    """The rest of the sentence that goes on here."""
    return words[: next(_sentence_ends(words), None)].rstrip()


def _sentence_ends(words: str) -> Iterator[int]:
    """Where the next sentence begins after each."""
    for end in _SENTENCE_END.finditer(words):
        word, sign = end.groups()
        after = words[end.end()]
        # Not after "Dr." or "St.", or where it goes on as in "ca. 1900".
        is_short = sign == "." and len(word) <= 3 and word[:1].isupper()
        if not (is_short or after.islower() or after.isdigit()):
            yield end.end()


@dataclass
class _Excerpt:
    """What a mark or a tag stands on, while its places are being gathered."""

    words: str = ""  # the marked words, up to the length of an excerpt
    around: str = ""  # for a place with no words: a title, or the words beside it
    end: tuple[int, int] = (-1, -1)  # block and node where the marked words last stood

    def add(self, words: str, block: int, position: int) -> None:
        if len(self.words) < EXCERPT_LENGTH:
            gap = " " if self.words and self.end != (block, position - 1) else ""
            self.words = (self.words + gap + words)[:EXCERPT_LENGTH]
        self.end = (block, position)

    def at(self, node: Node, block: int, position: int, around: str) -> None:
        """It stands on this node, too."""
        if node["type"] == "text":
            self.add(node["text"], block, position)
            return
        # A break, a stop, or a note has no words, but a mark on it is still a place.
        self.around = self.around or around
        # A stop or a note does not divide the marked words; a break leaves a space.
        if node["type"] in _NO_WORDS and self.end == (block, position - 1):
            self.end = (block, position)


@dataclass(kw_only=True)
class _Found(_Excerpt):
    kind: str
    note: str
    section_id: str | None
    on: On


@dataclass(kw_only=True)
class _FoundTag(_Excerpt):
    attrs: Node
    section_id: str | None
    note_id: str | None
    blocks: set[int] = field(default_factory=set)


def marks(doc: Doc) -> list[MarkPlace]:
    """The private marks, in the order in which they first stand in the text.

    The excerpt is the marked words; for a whole section, its title; for a stop, or a mark
    on nothing but breaks, stops, and notes, the words of its paragraph before it, or else
    those after it.
    """
    found: dict[str, _Found] = {}
    section_id: str | None = None

    def place(kind: str, attrs: Node, on: On) -> _Found:
        new = _Found(kind=kind, note=attrs["note"], section_id=section_id, on=on)
        return found.setdefault(attrs["id"], new)

    number = 0
    for block in doc["content"]:
        for textblock in textblocks(block):
            number += 1
            inline = textblock.get("content", [])
            if textblock["type"] == "heading":
                section_id = textblock["attrs"]["id"]
                title = plain_text(inline, " ")
                for entry in textblock["attrs"]["marks"]:
                    place(entry["kind"], entry, "section").around = title[:EXCERPT_LENGTH]
            # Kept as the paragraph is read, so that many stops do not mean reading it many times.
            opening = plain_text(inline, " ")[:EXCERPT_LENGTH]
            before = ""
            for position, node in enumerate(inline):
                if node["type"] == "stop":
                    stopped = place(_STOP_KIND, node["attrs"], "place")
                    stopped.around = stopped.around or (before if before.strip() else opening)
                for mark in node.get("marks", []):
                    if mark["type"] not in PRIVATE_KINDS:
                        continue
                    around = before if before.strip() else opening
                    place(mark["type"], mark["attrs"], "words").at(node, number, position, around)
                before = (before + plain_text([node], " "))[-EXCERPT_LENGTH:]
    return [
        MarkPlace(id_, one.kind, one.note, one.words or one.around, one.section_id, one.on)
        for id_, one in found.items()
    ]


def _spots(line: list[Node]) -> Iterator[tuple[Node, int, str, str | None]]:
    """Each node that a tag can stand on: where it is in the paragraph, or in the words of a
    footnote; the words beside it; and the id of that footnote."""
    opening = plain_text(line, " ")[:EXCERPT_LENGTH]
    before = ""
    for position, node in enumerate(line):
        yield node, position, before if before.strip() else opening, None
        if node["type"] == "footnote":
            for at, child in enumerate(typed_words(node["attrs"]["parts"])):
                yield child, at, "", node["attrs"]["id"]
        before = (before + plain_text([node], " "))[-EXCERPT_LENGTH:]


def tags(doc: Doc) -> list[Tagged]:
    """The tags, in the order in which they first stand in the text.

    The excerpt is as for the private marks. That of a tag in a footnote is of the words there.
    """
    found: dict[str, _FoundTag] = {}
    for number, (section_id, line) in enumerate(_lines(doc)):
        for node, position, around, note_id in _spots(line):
            for mark in node.get("marks", []):
                if mark["type"] != TAG:
                    continue
                attrs = mark["attrs"]
                new = _FoundTag(attrs=attrs, section_id=section_id, note_id=note_id)
                one = found.setdefault(attrs["id"], new)
                one.at(node, number, position, around)
                one.blocks.add(number)
    return [
        Tagged(
            **one.attrs,
            excerpt=one.words or one.around,
            section_id=one.section_id,
            note_id=one.note_id,
            blocks=len(one.blocks),
        )
        for one in found.values()
    ]


def sections(doc: Doc) -> list[Section]:
    """The sections, each with its topics. A topic before the first section stands alone."""
    result: list[Section] = []
    by_id: dict[str, list[Section]] = {}  # a heading's id: it, and the section around it
    section: Section | None = None
    current: list[Section] = []
    for block in doc["content"]:
        if block["type"] == "heading":
            attrs = block["attrs"]
            entry = Section(
                id=attrs["id"],
                title=plain_text(block.get("content", []), " "),
                level=attrs["level"],
                status=attrs["status"],
                note=attrs["note"],
            )
            if entry.level == 2 and section is not None:
                section.topics.append(entry)
                current = [entry, section]
            else:
                result.append(entry)
                current = [entry]
                section = entry if entry.level == 1 else None
            by_id[entry.id] = current
        words = _words(block)
        for entry in current:
            entry.words += words
            entry.photos += block["type"] == "photo"
    for mark in marks(doc):
        if mark.section_id is not None:
            for entry in by_id[mark.section_id]:
                entry.marks.append(mark)
    return result


# --- moving


def _heading_index(blocks: list[Block], heading_id: str) -> int:
    for index, block in enumerate(blocks):
        if block["type"] == "heading" and block["attrs"]["id"] == heading_id:
            return index
    raise DocumentError("not_found")


def take(doc: Doc, heading_id: str) -> tuple[Doc, list[Block]]:
    """The text without that section or topic, and the blocks taken out.

    A section runs to the next section and so holds its topics; a topic runs to the next
    heading. If nothing is left, the text is one empty paragraph.
    """
    blocks = copy.deepcopy(doc["content"])
    start = _heading_index(blocks, heading_id)
    level = blocks[start]["attrs"]["level"]
    end = start + 1
    while end < len(blocks):
        if blocks[end]["type"] == "heading" and blocks[end]["attrs"]["level"] <= level:
            break
        end += 1
    rest = blocks[:start] + blocks[end:]
    return {"type": "doc", "content": rest or copy.deepcopy(EMPTY["content"])}, blocks[start:end]


def put(doc: Doc, blocks: list[Block], before: str | None, *, moved: bool = False) -> Doc:
    """The text with these blocks before that heading; None is the end.

    A text that is only one empty paragraph is replaced by the blocks. Where an incoming
    heading has the id of one already there, or an incoming mark has the id of a mark there
    with another kind or note, the incoming one gets a new id, so that the result is allowed. So
    does an incoming photo, footnote, or source needed with an id that one there has, whatever it
    says, and an incoming tag, or two mentions would become one. Only if the blocks were `moved`
    out of this same text, a tag that runs on in it stays the one tag that it is. An incoming
    suggestion gets a new id even then, as two that agree would both be stale if they shared one.
    """
    content = copy.deepcopy(doc["content"])
    incoming = copy.deepcopy(blocks)
    index = len(content) if before is None else _heading_index(content, before)
    if not incoming:
        return {"type": "doc", "content": content}

    taken = {block["attrs"]["id"] for block in content if block["type"] == "heading"}
    for block in incoming:
        if block["type"] == "heading" and block["attrs"]["id"] in taken:
            block["attrs"]["id"] = new_id()

    there = {attrs["id"]: (kind, attrs["note"]) for kind, attrs in private_marks(content)}
    renamed: dict[str, str] = {}
    for kind, attrs in private_marks(incoming):
        if there.get(attrs["id"], (kind, attrs["note"])) != (kind, attrs["note"]):
            renamed.setdefault(attrs["id"], new_id())
    for _, attrs in private_marks(incoming):
        attrs["id"] = renamed.get(attrs["id"], attrs["id"])

    tagged = {attrs["id"]: (note_id, attrs) for note_id, attrs in tag_marks(content)}
    fresh: dict[str, str] = {}
    for note_id, attrs in tag_marks(incoming):
        there_too = tagged.get(attrs["id"])
        if there_too and not (moved and note_id is None and there_too == (None, attrs)):
            fresh.setdefault(attrs["id"], new_id())
    for _, attrs in tag_marks(incoming):
        attrs["id"] = fresh.get(attrs["id"], attrs["id"])

    suggested = {attrs["id"] for _, attrs in _marks_of("suggestion", content)}
    fresh = {}
    for _, attrs in _marks_of("suggestion", incoming):
        if attrs["id"] in suggested:
            attrs["id"] = fresh.setdefault(attrs["id"], new_id())

    noted = {note["attrs"]["id"] for note in notes(content)}
    for note in notes(incoming):
        if note["attrs"]["id"] in noted:
            note["attrs"]["id"] = new_id()

    placed = {block["attrs"]["id"] for block in photo_blocks(content)}
    for block in photo_blocks(incoming):
        if block["attrs"]["id"] in placed:
            block["attrs"]["id"] = new_id()

    if content == EMPTY["content"]:
        return {"type": "doc", "content": incoming}
    content[index:index] = incoming
    return {"type": "doc", "content": content}


def relevel(blocks: list[Block], level: int) -> list[Block]:
    """The blocks with their first heading at this level. Later headings stay as they are."""
    if level not in (1, 2):
        raise ValueError(f"no heading level {level}")
    result = copy.deepcopy(blocks)
    for block in result:
        if block["type"] == "heading":
            block["attrs"]["level"] = level
            break
    return result


def new_id() -> str:
    """An id for a heading, a mark, a tag, a suggestion, a note, or the place of a photo."""
    return "".join(secrets.choice(_ID_ALPHABET) for _ in range(_ID_LENGTH))


def with_new_ids(blocks: list[Block]) -> list[Block]:
    """A copy of the blocks with new ids for every heading, mark, tag, suggestion, note, and place
    of a photo, for a duplicate.

    What shared the id of a mark or a tag before shares the new one.
    """
    result = copy.deepcopy(blocks)
    for block in result:
        if block["type"] in ("heading", "photo"):
            block["attrs"]["id"] = new_id()
    suggested = _marks_of("suggestion", result)
    for marks_there in (private_marks(result), tag_marks(result), suggested):
        renamed: dict[str, str] = {}
        for _, attrs in marks_there:
            if attrs["id"] not in renamed:
                fresh = new_id()
                # The second entry is for one object that stands in two places of the blocks.
                renamed[attrs["id"]] = renamed[fresh] = fresh
            attrs["id"] = renamed[attrs["id"]]
    for note in notes(result):
        note["attrs"]["id"] = new_id()
    return result


def without_private(doc: Doc) -> Doc:
    """The text as others may see it: no marks, stops, statuses, or notes to self, and no tags or
    suggestions.

    Footnotes stay as they are but for their tags and suggestions. Headings, and whatever else has
    a note, keep their attributes, emptied, so that the result is still an allowed text.
    Text that only a private mark, a tag, a suggestion, or a stop had divided is joined again.
    """
    result = copy.deepcopy(doc)
    for node in _walk(result["content"]):
        if node["type"] == "heading":
            node["attrs"] |= {"status": STATUSES[0], "note": "", "marks": []}
        elif "note" in node.get("attrs", {}):
            node["attrs"]["note"] = ""
        if node["type"] == "footnote":
            for part in node["attrs"]["parts"]:
                if part["type"] == "words":
                    part["content"] = _public(part["content"])
        if "content" not in node:
            continue
        kept = _public(node["content"])
        if kept:
            node["content"] = kept
        else:
            del node["content"]
    return result


def _public(nodes: list[Node]) -> list[Node]:
    """These without what only their writers may see. This one does change them."""
    kept: list[Node] = []
    joined: list[list[str]] = []  # for each kept node, the texts it is made of
    for child in nodes:
        if child["type"] == "stop":
            continue
        if "marks" in child:
            # The formatter of citations gives more looks than a text can have.
            public = [m for m in child["marks"] if m["type"] not in _UNSEEN]
            if public:
                child["marks"] = public
            else:
                del child["marks"]
        last = kept[-1] if kept else None
        if last and last["type"] == child["type"] == "text" and _style(last) == _style(child):
            joined[-1].append(child["text"])
        else:
            kept.append(child)
            joined.append([child.get("text", "")])
    for child, texts in zip(kept, joined, strict=True):
        if child["type"] == "text":
            child["text"] = "".join(texts)
    return kept


def _style(node: Node) -> set[str]:
    return {mark["type"] for mark in node.get("marks", [])}
