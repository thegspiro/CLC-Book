"""Builds the text of one piece out of its lines."""

import re
from dataclasses import dataclass, replace

from clcbook.word.atoms import (
    Atom,
    Bookmark,
    Coming,
    Doubtful,
    Found,
    Indexing,
    Line,
    Linking,
    Picturing,
    Signed,
    as_before,
    changes_in_notes,
    is_blank,
    plain,
    settle,
)
from clcbook.word.model import (
    Book,
    Doubt,
    IndexMark,
    Link,
    Picture,
    Piece,
    Sign,
    Spot,
)
from clcbook.word.parts import (
    Part,
    has_picture,
    is_caption,
    is_empty_item,
    is_heading,
    rank,
    without_label,
)
from clcbook.word.signs import turn_signs
from clcbook.writing.document import EMPTY, MAX_LIST_DEPTH, STATUSES, Block, Node, new_id, typed_in
from clcbook.writing.headings import title_of

_SCENE = re.compile(r"\s*(?:[*~\u2022\u00b7\u00a7\u2042#]\s*)+|\s*(?:[-\u2013\u2014_=]\s*){3,}")
_PAGE_BY_HAND = re.compile(
    r"\b(?:see|refer to|read more|more)\b[^.;]{0,80}\bpages?\s+\d+", re.IGNORECASE
)
_QUOTE_INDENT = 360  # a quarter of an inch
_OWN_CAPTION = re.compile(r"_picture\d+")  # the bookmarks of writer.py, in small letters
_OWN_PICTURE = re.compile(r"(_picture\d+)_shown")
_NOTE_BESIDE = "Finish this footnote"


def words_in(nodes: list[Node]) -> str:
    return "".join(
        node["text"] if node["type"] == "text" else " " if node["type"] == "hardBreak" else ""
        for node in nodes
    )


def _with_stops(atoms: list[Atom]) -> list[Atom]:
    """The atoms with a stop beside each footnote that has a sign among its words.

    The words of the note itself stay exactly as they were typed.
    """
    result: list[Atom] = []
    for atom in atoms:
        result.append(atom)
        note = atom.value.atom.value if isinstance(atom.value, Coming) else atom.value
        if isinstance(note, dict) and note["type"] == "footnote" and "##" in typed_in(note):
            attrs = {"id": new_id(), "note": _NOTE_BESIDE}
            result.append(Atom("between", Signed(attrs["id"], "##")))
            result.append(Atom("node", {"type": "stop", "attrs": attrs}))
    return result


def _is_quote(line: Line) -> bool:
    if any("quot" in name or name == "block text" for name in line.style.names):
        return True
    return line.indent >= _QUOTE_INDENT and "list" not in "".join(line.style.names[:1])


def _captions_in_row(lines: list[Line]) -> list[int]:
    """How many captions stand in a row from each line on, for the pictures before them.

    One that is above a picture which has none below it belongs to that picture.
    """
    result: list[int] = []
    count = 0
    after: Line | None = None
    is_awaited = False  # whether the line after is a picture that has no caption below it
    for line in reversed(lines):
        if is_caption(line) and not has_picture(line):
            count = 0 if is_awaited else count + 1
            is_awaited = False
        else:
            count = 0
            is_awaited = has_picture(line) and is_blank(line.atoms)
            is_awaited = is_awaited and (after is None or not is_caption(after))
        result.append(count)
        after = line
    return result[::-1]


@dataclass
class _Open:
    """A list that the next item may go into."""

    level: int
    block: Block
    text_left: int


class Maker:
    """Adds one piece to the book. The book has its texts, and what links lead to comes later."""

    def __init__(self, book: Book, topics: set[tuple[int, int]]) -> None:
        self.book = book
        self.topics = topics
        self.number = len(book.pieces)
        self.places: dict[str, Spot] = {}  # by bookmark
        self.shots: dict[str, Picture] = {}  # by a bookmark on the caption
        self.links: list[Linking] = []  # as many as the piece has, in the same order
        self._blocks: list[Block] = []
        self._count = 0  # of paragraphs and headings
        self._carried: list[Node] = []  # from the title to the first words
        self._lists: list[_Open] = []  # the open one, and those open in it
        self._list_id = ""  # of the outermost open one
        self._numbered: set[str] = set()  # the numbered lists so far
        self._fresh: dict[int, Picture] = {}  # by id, those that a caption here would belong to
        self._named: dict[str, Picture] = {}  # by the bookmark that is on its caption
        self._excused: list[Picture] = []  # those that share the caption of another
        # The one just above. A line in the style that writer.py has for it says who it is from.
        self._credited: Picture | None = None

    def make(self, part: Part, lines: list[Line]) -> None:
        self.piece = Piece(part.place, "", {"type": "doc", "content": self._blocks})
        self.book.pieces.append(self.piece)
        if part.head is not None:
            self._title(part.head)
        above: Line | None = None  # a caption that waits for the picture below it
        in_row = _captions_in_row(lines)
        for position, line in enumerate(lines):
            if is_caption(line):
                below = lines[position + 1] if position + 1 < len(lines) else None
                if (
                    not self._fresh
                    and not has_picture(line)
                    and below is not None
                    and has_picture(below)
                    and is_blank(below.atoms)
                ):
                    above = line
                else:
                    self._caption(line, in_row[position])
            elif is_blank(line.atoms) and not is_empty_item(line):
                self._pictures(line)
                if above is not None:
                    self._caption(above)
                above = None
            elif self._credited is not None and "photo credit" in line.style.names:
                self._credited.credit = plain(line.atoms).strip()
                self._credited = None
            else:
                self._words(line)
        if self._carried:
            self._add_paragraph([])
        if not self._blocks:
            self._blocks += [dict(block) for block in EMPTY["content"]]
        for shown in self.piece.pictures:
            if not shown.caption and not any(shown is each for each in self._excused):
                self._doubt("no_caption", shown.description or shown.original, shown.at)

    def _doubt(self, kind: str, words: str, at: Spot | None = None) -> None:
        self.book.doubts.append(Doubt(kind, words, self.number, at))

    # --- the title

    def _title(self, head: Line) -> None:
        atoms = _with_stops(turn_signs(head.atoms))
        nodes, found = settle(as_before(atoms))
        words = words_in(nodes)
        title, is_whole = title_of(words)
        if not is_whole:
            nodes, found = settle(atoms)  # they are a paragraph as well
        self.piece.title = title if words.strip() else ""
        for each in found:
            in_text = each.note or isinstance(each.what, Signed | Picturing)
            offset = min(each.offset, len(title))
            self._beside(
                [each],
                Spot(0, each.offset if each.note else 0, each.note)
                if in_text
                else Spot(-1, offset),
            )
        for shown in self.piece.pictures:
            self._stands_alone(shown)
        self._fresh = {}
        if not is_whole:
            self._doubt("long_title", title)
            self._add_paragraph(nodes)
            return
        marked: set[str] = set()
        for node in nodes:
            if node["type"] in ("footnote", "sourceNeeded"):
                self._doubt("note_in_title", typed_in(node))
            # A title is plain, so a mark on its words becomes a stop with the same id.
            for mark in node.get("marks", []):
                if mark["type"] == "comeBack" and mark["attrs"]["id"] not in marked:
                    marked.add(mark["attrs"]["id"])
                    self._carried.append({"type": "stop", "attrs": mark["attrs"]})
            if "attrs" in node:
                self._carried.append(node)

    # --- what stands beside the words

    def _beside(self, found: list[Found], spot: Spot | None = None) -> None:
        """Gives what was found in a line its place: here, or all of it at this spot."""
        named = ""
        for each in found:
            what = each.what
            at = spot or Spot(self._count, each.offset, each.note)
            if isinstance(what, Indexing):
                self.piece.index_marks.append(IndexMark(at, **vars(what)))
            elif isinstance(what, Linking):
                self.links.append(what)
                self.piece.links.append(Link(at, what.shown, what.kind, what.address))
            elif isinstance(what, Bookmark):
                self.places.setdefault(what.name.lower(), at)
                own = _OWN_PICTURE.fullmatch(what.name.lower())
                named = own[1] if own else named
            elif isinstance(what, Doubtful):
                self._doubt(what.kind, what.words, at)
            elif isinstance(what, Signed):
                self.piece.signs.append(Sign(at, what.mark_id, what.was))
            elif isinstance(what, Picturing):
                shown = replace(what.picture, at=at)
                self.piece.pictures.append(shown)
                self._fresh[id(shown)] = shown
                if named:
                    self._named.setdefault(named, shown)
                named = ""

    def _pictures(self, line: Line) -> None:
        """A line of pictures only: they stand before the next block."""
        self._fresh = {}
        self._beside(settle(line.atoms)[1], Spot(self._count))
        for shown in self._fresh.values():
            self._stands_alone(shown)
            self._credited = shown

    def _stands_alone(self, shown: Picture) -> None:
        shown.alone, shown.above = True, len(self._blocks)

    def _captioned(self, found: list[Found], in_row: int) -> Picture | None:
        """The picture that a caption with these things in it belongs to.

        As many captions as pictures go to them in order. A caption for more than one picture
        goes to the last of them.
        """
        names = [each.what.name.lower() for each in found if isinstance(each.what, Bookmark)]
        own = next(filter(_OWN_CAPTION.fullmatch, names), None)
        if own is not None:
            shown = self._named.get(own)
            if shown is not None and not shown.caption:
                self._fresh.pop(id(shown), None)
                return shown
            for shown in self._named.values():  # these have captions of their own
                self._fresh.pop(id(shown), None)
        if not self._fresh:
            return None
        if len(self._fresh) == in_row:
            return self._fresh.pop(next(iter(self._fresh)))
        *others, shown = self._fresh.values()
        if others:
            self._excused += others
        self._fresh = {}
        return shown

    def _caption(self, line: Line, in_row: int = 1) -> None:
        atoms = without_label(line.atoms)
        nodes, found = settle(as_before(atoms))
        own = [each for each in found if isinstance(each.what, Picturing)]
        if own:
            self._fresh = {}
            self._beside(own, Spot(self._count))
            for shown in self._fresh.values():
                self._stands_alone(shown)
        excused = len(self._excused)
        captioned = self._captioned(found, in_row)
        if captioned is None:
            self._doubt("caption_alone", words_in(nodes), Spot(self._count))
            self._words(line)
            return
        shown = captioned
        shown.caption = nodes
        self._credited = shown
        if len(self._excused) > excused:
            self._doubt("shared_caption", words_in(nodes), shown.at)
        for each in found:
            if isinstance(each.what, Bookmark):
                self.shots.setdefault(each.what.name.lower(), shown)
        self._beside([each for each in found if each not in own], shown.at)
        for doubt in changes_in_notes(atoms):
            self._doubt(doubt.kind, doubt.words, shown.at)
        if "##" in words_in(nodes):
            self._doubt("sign", words_in(nodes), shown.at)

    # --- the words

    def _words(self, line: Line) -> None:
        self._fresh, self._credited = {}, None
        if _SCENE.fullmatch(plain(line.atoms)) and "##" not in plain(line.atoms):
            nodes, found = settle(as_before(line.atoms))
            if all(node["type"] in ("text", "hardBreak") for node in nodes):
                self._beside(found, Spot(self._count))
                self._lists = []
                self._blocks.append({"type": "sceneBreak"})
                return
        nodes, found = settle(_with_stops(turn_signs(line.atoms)))
        self._typed_pages(nodes, found)
        self._beside(found)
        if is_heading(line):
            attrs: Node = {
                "level": 2 if rank(line) in self.topics else 1,
                "id": new_id(),
                "status": STATUSES[0],
                "note": "",
                "marks": [],
            }
            self._lists = []
            self._blocks.append({"type": "heading", "attrs": attrs} | self._content(nodes))
        elif line.form is not None:
            self._item(line, nodes)
        elif self._goes_on(line):
            self._lists[-1].block["content"][-1]["content"].append(
                {"type": "paragraph"} | self._content(nodes)
            )
        elif _is_quote(line):
            self._lists = []
            if not self._blocks or self._blocks[-1]["type"] != "blockquote":
                self._blocks.append({"type": "blockquote", "content": []})
            self._blocks[-1]["content"].append({"type": "paragraph"} | self._content(nodes))
        else:
            self._add_paragraph(nodes)

    def _content(self, nodes: list[Node]) -> Node:
        """The content of the next paragraph or heading, with what the title left for the first."""
        self._count += 1
        nodes, self._carried = self._carried + nodes, []
        return {"content": nodes} if nodes else {}

    def _add_paragraph(self, nodes: list[Node]) -> None:
        self._lists = []
        self._blocks.append({"type": "paragraph"} | self._content(nodes))

    def _goes_on(self, line: Line) -> bool:
        """Whether this is one more paragraph of an item, set in as far as the words of it.

        Closes the lists inside that item.
        """
        if line.indent <= 0 or "list" not in line.style.name:
            return False
        depth = len(self._lists)
        while depth and self._lists[depth - 1].text_left > line.indent:
            depth -= 1
        if depth:
            del self._lists[depth:]
        return depth > 0

    def _item(self, line: Line, nodes: list[Node]) -> None:
        kind = "bulletList" if line.form == "bullet" else "orderedList"
        level = line.list_level
        while self._lists and self._lists[-1].level > level:
            self._lists.pop()
        if self._lists and self._lists[-1].level == level:
            goes_on = self._lists[-1].block["type"] == kind
            if len(self._lists) == 1 and kind == "orderedList" and line.list_id != self._list_id:
                goes_on = False
            if not goes_on:
                self._lists.pop()
        if not self._lists or (self._lists[-1].level < level and len(self._lists) < MAX_LIST_DEPTH):
            opened: Block = {"type": kind, "content": []}
            if self._lists:
                self._lists[-1].block["content"][-1]["content"].append(opened)
            else:
                self._blocks.append(opened)
                self._list_id = line.list_id
                if kind == "orderedList" and line.list_id in self._numbered:
                    self._doubt("list_restarts", words_in(nodes), Spot(self._count))
            self._lists.append(_Open(level, opened, line.text_left))
        self._lists[-1].text_left = line.text_left  # each item may be set in on its own
        if kind == "orderedList":
            self._numbered.add(line.list_id)
        paragraph = {"type": "paragraph"} | self._content(nodes)
        self._lists[-1].block["content"].append({"type": "listItem", "content": [paragraph]})

    def _typed_pages(self, nodes: list[Node], found: list[Found]) -> None:
        """Reports pages of this book that were typed by hand, in the words and in each note."""
        said = [(None, words_in(nodes))]
        said += [
            (node["attrs"]["id"], typed_in(node)) for node in nodes if node["type"] == "footnote"
        ]
        for note, words in said:
            linked = any(
                each.note == note
                and isinstance(each.what, Linking)
                and each.what.kind == "page"
                and not each.what.added
                for each in found
            )
            if not linked and (typed := _PAGE_BY_HAND.search(words)):
                self._doubt("page_typed", typed.group(), Spot(self._count, 0, note))
