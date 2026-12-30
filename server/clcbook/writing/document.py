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
* It is split at every \p{White_Space} character, at every em dash (U+2014), and at every
  en dash (U+2013) that does not stand between two digits (\p{Nd}), so that a range of years
  is one word.
* A piece counts if it holds a letter or a number (\p{L} or \p{N}).
"""

import copy
import re
import secrets
import unicodedata
from collections.abc import Iterator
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

_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789"
_ID_LENGTH = 12
_ID = re.compile(rf"[a-z0-9]{{{_ID_LENGTH}}}")

# Exactly \p{White_Space}. Python's \s and str.split() take a few characters more.
_SPACE = "\t-\r \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000"
# In a str pattern \d is \p{Nd}.
_ONLY_SPACE = re.compile(rf"[{_SPACE}]*")
_BETWEEN_WORDS = re.compile(rf"[{_SPACE}\u2014]+|(?<!\d)\u2013|\u2013(?!\d)")

_LISTS = frozenset({"bulletList", "orderedList"})
_TOP = _LISTS | {"paragraph", "heading", "blockquote", "sceneBreak"}
_PARAGRAPHS = frozenset({"paragraph"})
_ITEMS = frozenset({"listItem"})
_ITEM_REST = _LISTS | _PARAGRAPHS
_NOTES = frozenset({"footnote", "sourceNeeded"})
_NO_WORDS = _NOTES | {"stop"}  # what stands in a line without being any of its words
_INLINE = _NO_WORDS | {"text", "hardBreak"}

# The marks that may stand on what is in a line: on new words, in a footnote, and in the text.
_LOOKS = ("bold", "italic")
_IN_NOTE = (*_LOOKS, "suggestion")
_IN_LINE = (*_IN_NOTE, *PRIVATE_KINDS)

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


@dataclass
class Section:
    """A section or a topic. A section's words and marks include those of its topics."""

    id: str
    title: str
    level: int
    status: str
    note: str
    words: int = 0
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
        self.notes: set[str] = set()  # the ids of footnotes and sources needed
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
                words.append(self.text(child, _IN_NOTE))
                length += len(words[-1]["text"])
                _require(length <= FOOTNOTE_LENGTH)
            parts.append({"type": "words", "content": words})
        return {"id": self.note_id(attrs["id"]), "unsure": attrs["unsure"], "parts": parts}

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

    def text(self, value: Node, allowed: tuple[str, ...] = _IN_LINE) -> Node:
        _object(value, {"type", "text"}, frozenset({"marks"}))
        result: Node = {"type": "text", "text": _string(value["text"])}
        _require(result["text"] != "")
        return self.marked(result, value, allowed)

    def marked(self, result: Node, value: Node, allowed: tuple[str, ...] = _IN_LINE) -> Node:
        """Adds to the copy of an inline node the marks it was given."""
        if "marks" not in value:
            return result
        given = value["marks"]
        if not isinstance(given, list) or not given:
            raise DocumentError
        seen: set[str] = set()
        result["marks"] = []
        for mark in given:
            if not isinstance(mark, dict):
                raise DocumentError
            kind = _one_of(mark.get("type"), allowed)
            _require(kind not in seen)  # each kind once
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
        return result

    def suggestion(self, value: object) -> Node:
        """What is suggested, which must agree wherever the id stands. Whether the words before
        are still there is not asked, so that no save is refused for it: see suggestions()."""
        attrs = _object(value, {"id", "by", "was", "words"})
        was = _string(attrs["was"], SUGGESTED_LENGTH)
        _require(was != "")
        if not isinstance(attrs["words"], list):
            raise DocumentError
        words: list[Node] = []
        length = 0
        for child in attrs["words"]:
            if not isinstance(child, dict) or child.get("type") != "text":
                raise DocumentError
            words.append(self.text(child, _LOOKS))
            length += len(words[-1]["text"])
            _require(length <= SUGGESTED_LENGTH)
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


def notes(blocks: list[Block]) -> Iterator[Node]:
    """The footnotes and sources needed themselves, not copies, in the order of the text."""
    return (node for node in _walk(blocks) if node["type"] in _NOTES)


def footnotes(doc: Doc) -> list[Node]:
    """The attributes of each footnote in the order of the text, as the formatter takes them."""
    return [
        node["attrs"]
        for node in without_suggestions(list(notes(doc["content"])))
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


def _suggested(blocks: list[Block]) -> Iterator[Node]:
    """The attributes of every suggestion, at each place where it stands."""
    found = (_suggestion(node) for stretch in _stretches(blocks) for node in stretch)
    return (attrs for attrs in found if attrs is not None)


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
    start = 0
    for end in _SENTENCE_END.finditer(words):
        word, sign = end.groups()
        after = words[end.end()]
        # Not after "Dr." or "St.", or where it goes on as in "ca. 1900".
        is_short = sign == "." and len(word) <= 3 and word[:1].isupper()
        if not (is_short or after.islower() or after.isdigit()):
            start = end.end()
    return words[start:]


@dataclass
class _Found:
    """A mark while its places are being gathered."""

    kind: str
    note: str
    section_id: str | None
    on: On
    words: str = ""  # the marked words, up to the length of an excerpt
    around: str = ""  # for a place with no words: a title, or the words beside it
    end: tuple[int, int] = (-1, -1)  # block and node where the marked words last stood

    def add(self, words: str, block: int, position: int) -> None:
        if len(self.words) < EXCERPT_LENGTH:
            gap = " " if self.words and self.end != (block, position - 1) else ""
            self.words = (self.words + gap + words)[:EXCERPT_LENGTH]
        self.end = (block, position)


def marks(doc: Doc) -> list[MarkPlace]:
    """The private marks, in the order in which they first stand in the text.

    The excerpt is the marked words; for a whole section, its title; for a stop, or a mark
    on nothing but breaks, stops, and notes, the words of its paragraph before it, or else
    those after it.
    """
    found: dict[str, _Found] = {}
    section_id: str | None = None

    def place(kind: str, attrs: Node, on: On) -> _Found:
        return found.setdefault(attrs["id"], _Found(kind, attrs["note"], section_id, on))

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
                    found_here = place(mark["type"], mark["attrs"], "words")
                    if node["type"] == "text":
                        found_here.add(node["text"], number, position)
                        continue
                    # A break, a stop, or a note has no words, but a mark on it is still a place.
                    around = before if before.strip() else opening
                    found_here.around = found_here.around or around
                    # A stop or a note does not divide the marked words; a break leaves a space.
                    if node["type"] in _NO_WORDS and found_here.end == (number, position - 1):
                        found_here.end = (number, position)
                before = (before + plain_text([node], " "))[-EXCERPT_LENGTH:]
    return [
        MarkPlace(id_, one.kind, one.note, one.words or one.around, one.section_id, one.on)
        for id_, one in found.items()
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


def put(doc: Doc, blocks: list[Block], before: str | None) -> Doc:
    """The text with these blocks before that heading; None is the end.

    A text that is only one empty paragraph is replaced by the blocks. Where an incoming
    heading has the id of one already there, or an incoming mark has the id of a mark there
    with another kind or note, the incoming one gets a new id, so that the result is allowed. So
    does an incoming footnote or source needed with an id that one there has, whatever it says,
    and an incoming suggestion: two that agree would both be stale if they shared an id.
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

    suggested = {attrs["id"] for attrs in _suggested(content)}
    for attrs in _suggested(incoming):
        if attrs["id"] in suggested:
            attrs["id"] = renamed.setdefault(attrs["id"], new_id())

    noted = {note["attrs"]["id"] for note in notes(content)}
    for note in notes(incoming):
        if note["attrs"]["id"] in noted:
            note["attrs"]["id"] = new_id()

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
    """An id for a heading, a mark, a suggestion, or a note."""
    return "".join(secrets.choice(_ID_ALPHABET) for _ in range(_ID_LENGTH))


def with_new_ids(blocks: list[Block]) -> list[Block]:
    """A copy of the blocks with new ids for every heading, mark, suggestion, and note, for a
    duplicate.

    What shared a mark id before shares the new one.
    """
    result = copy.deepcopy(blocks)
    for block in result:
        if block["type"] == "heading":
            block["attrs"]["id"] = new_id()
    renamed: dict[str, str] = {}
    for attrs in (*(attrs for _, attrs in private_marks(result)), *_suggested(result)):
        if attrs["id"] not in renamed:
            fresh = new_id()
            # The second entry is for one object that stands in two places of the blocks.
            renamed[attrs["id"]] = renamed[fresh] = fresh
        attrs["id"] = renamed[attrs["id"]]
    for note in notes(result):
        note["attrs"]["id"] = new_id()
    return result


def without_private(doc: Doc) -> Doc:
    """The text as others may see it: no marks, stops, suggestions, or statuses, and no
    notes to self.

    Footnotes stay as they are but for suggestions. Headings, and whatever else has a note, keep
    their attributes, emptied, so that the result is still an allowed text.
    Text that only a private mark, a suggestion, or a stop had divided is joined again.
    """
    result = copy.deepcopy(doc)
    for node in _walk(result["content"]):
        if node["type"] == "heading":
            node["attrs"] |= {"status": STATUSES[0], "note": "", "marks": []}
        elif "note" in node.get("attrs", {}):
            node["attrs"]["note"] = ""
        if "content" not in node:
            continue
        kept: list[Node] = []
        joined: list[list[str]] = []  # for each kept node, the texts it is made of
        for child in node["content"]:
            if child["type"] == "stop":
                continue
            if "marks" in child:
                public = [m for m in child["marks"] if m["type"] in _LOOKS]
                if public:
                    child["marks"] = public
                else:
                    del child["marks"]
            if child["type"] == "footnote":
                [child] = without_suggestions([child])
            last = kept[-1] if kept else None
            if last and last["type"] == child["type"] == "text" and _style(last) == _style(child):
                joined[-1].append(child["text"])
            else:
                kept.append(child)
                joined.append([child.get("text", "")])
        for child, texts in zip(kept, joined, strict=True):
            if child["type"] == "text":
                child["text"] = "".join(texts)
        if kept:
            node["content"] = kept
        else:
            del node["content"]
    return result


def _style(node: Node) -> set[str]:
    return {mark["type"] for mark in node.get("marks", [])}
