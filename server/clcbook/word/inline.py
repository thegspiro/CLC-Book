"""Goes through a Word file once, in order, and gives one plain list of lines.

Word nests: tables, text boxes, tracked changes, fields inside fields. A field is something
Word works out for itself, such as a page number or the contents. Its code says what it is, and
its result is what is shown. A field may run over many paragraphs.

Of what was changed with changes tracked, both versions are read: see atoms.py.
"""

import re
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from functools import partial
from typing import Literal, NamedTuple

from clcbook.word.atoms import (
    Atom,
    Between,
    Bookmark,
    Coming,
    Counted,
    Doubtful,
    Found,
    Indexing,
    Line,
    LinkEnd,
    Linking,
    Picturing,
    after_changes,
    as_before,
    is_blank,
    paragraphs_changed,
    plain,
    settle,
    trimmed,
    with_added,
)
from clcbook.word.model import Picture, Spot, WordError
from clcbook.word.package import Element, Package, child
from clcbook.word.signs import reminder
from clcbook.word.styles import Numbering, Styles, indent, number, on, text_left, value
from clcbook.writing.document import Node, new_id, typed_in

MAX_CHARACTERS = 2_000_000  # some ten long books

_CODE_LENGTH = 4_096  # that is read of the code of a field
_HARD_HYPHEN = "\u2011"
_UNKNOWN_SYMBOL = "\u25a1"
_POINT = 12_700  # in the units of a drawing
_LENGTH = re.compile(r"(width|height):\s*([\d.]+)(pt|in|cm|mm|px)?")
_POINTS_IN = {"pt": 1.0, "in": 72.0, "cm": 72 / 2.54, "mm": 72 / 25.4, "px": 0.75, "": 0.75}

_PATH = re.compile(
    r"[A-Za-z]:\\.*|/.*/.*|\S+\.(?:jpe?g|png|gif|tiff?|bmp)", re.IGNORECASE | re.DOTALL
)

# What a tracked change did. Words that were moved are gone here and coming there.
_CHANGES: dict[str, Literal["gone", "coming"]] = {
    "w:del": "gone",
    "w:moveFrom": "gone",
    "w:ins": "coming",
    "w:moveTo": "coming",
}
_NOTHING = frozenset(
    {
        "w:pPr",
        "w:rPr",
        "w:sdtPr",
        "w:sdtEndPr",
        "w:tblPr",
        "w:tblGrid",
        "w:trPr",
        "w:tcPr",
        "w:sectPr",
        "w:instrText",
        "w:delInstrText",
        "w:delText",
        "w:softHyphen",
        "w:footnoteRef",
        "w:endnoteRef",
        "w:annotationRef",
        "w:lastRenderedPageBreak",
        "w:bookmarkEnd",
        "mc:Fallback",
    }
)
_LOOKS = {
    "w:u": "underline",
    "w:strike": "strike",
    "w:dstrike": "strike",
    "w:smallCaps": "small_caps",
    "w:highlight": "highlight",
}

_QUOTED = re.compile(r'"((?:\\.|[^"\\])*)"')
_ADDRESS = re.compile(r'\s*HYPERLINK\s+"([^"]*)"', re.IGNORECASE)
_WITHIN = re.compile(r'\\l\s*"([^"]*)"')
_SEE = re.compile(r"^\s*see(\s+also)?\s+", re.IGNORECASE)
_PASSAGE = re.compile(r"\\r\b", re.IGNORECASE)


class _Change(NamedTuple):
    kind: Literal["gone", "coming"]
    by: str


def _change(element: Element) -> _Change:
    return _Change(_CHANGES[element.tag], element.get("w:author", ""))


def _all_in(properties: Element | None) -> list[Element]:
    return [] if properties is None else list(properties)


def _mark_changes(properties: Element | None) -> dict[str, _Change]:
    """What was done to a paragraph or a row itself, by kind. Its properties say it."""
    found = [_change(each) for each in _all_in(properties) if each.tag in _CHANGES]
    return {each.kind: each for each in found}


@dataclass
class _Field:
    code: str = ""  # before the changes, unless all of it was added
    code_after: str = ""
    change: _Change | None = None  # where it began
    shown: bool = False  # past its code, in its result
    made: Literal["contents", "index"] | None = None
    link: Linking | None = None

    def begin_result(self) -> None:
        """Decides what it is, once all of its code is there."""
        self.shown = True
        words = self.code.split()
        name = words[0].upper() if words else ""
        if name in ("TOC", "TOA"):
            self.made = "contents"
        elif name == "INDEX":
            self.made = "index"
        elif name in ("PAGEREF", "REF", "NOTEREF") and len(words) > 1:
            self.link = Linking("page" if name == "PAGEREF" else "passage", target=words[1])
        elif name == "HYPERLINK":
            address, within = _ADDRESS.match(self.code), _WITHIN.search(self.code)
            place = within[1] if within else ""
            if address:
                self.link = Linking("web", address=_address(address[1], place))
            elif place:
                self.link = Linking("passage", target=place)

    def counts(self) -> bool:
        return self.code.split()[:1] in (["SEQ"], ["seq"])


def _address(address: str, place: str) -> str:
    return f"{address}#{place}" if place and "#" not in address else address


def _index_mark(code: str) -> Indexing | None:
    code = code.strip()
    if '"' not in code:
        code = code.replace("\u201c", '"').replace("\u201d", '"')
    if code[:2].upper() != "XE":
        return None
    entry = _QUOTED.search(code) or re.match(r"XE\s+([^\s\\]+)", code, re.IGNORECASE)
    if entry is None:
        return None
    main, *subs = (_plain_code(level) for level in re.split(r"(?<!\\):", entry[1]))
    switches = code[entry.end() :]
    see = re.search(r'\\t\s*"((?:\\.|[^"\\])*)"', switches)
    other = _plain_code(see[1]) if see else ""
    said = _SEE.match(other)
    return Indexing(
        entry=main,
        sub=", ".join(filter(None, subs)),
        see=_SEE.sub("", other),
        also=said is not None and said[1] is not None,
        is_passage=_PASSAGE.search(_QUOTED.sub("", switches)) is not None,
    )


def _said_by(code: str) -> str:
    """What the code of a field says that is a person's own: an index entry, or an address."""
    if mark := _index_mark(code):
        return _entry(mark)
    address = _ADDRESS.match(code)
    return address[1] if address else ""


def _entry(mark: Indexing) -> str:
    return ", ".join(filter(None, (mark.entry, mark.sub)))


def _plain_code(words: str) -> str:
    return re.sub(r"\\(.)", r"\1", words).strip()


def _live(
    element: Element, into_boxes: bool = True, change: str = "", with_gone: bool = True
) -> Iterator[Element]:
    """The element and all in it, without what is in neither version or a second choice. Without
    what is gone it is only what the text has after its changes."""
    yield element
    if element.tag == "w:txbxContent" and not into_boxes:
        return
    for inside in element:
        kind = _CHANGES.get(inside.tag, change)
        if inside.tag == "mc:Fallback" or (kind == "gone" and not with_gone):
            continue
        if not change or kind == change:
            yield from _live(inside, into_boxes, kind, with_gone)


class _Reader:
    """Reads one part: the body, or the notes."""

    def __init__(self, package: Package, name: str, shared: _Shared) -> None:
        self.package = package
        self.shared = shared
        self.related = package.related(name)
        self.lines: list[Line] = []
        self.line = Line(shared.styles.get(None))
        self.fields: list[_Field] = []
        self.whole_fields: set[int] = set()
        self.contents_block = 0
        self.waiting: list[Atom] = []  # what stood between two paragraphs
        self.boxes: list[tuple[Element, _Change | None]] = []
        # The words with a look, and their place. Those that were added have looks of their own.
        self.looks: dict[tuple[str, bool], tuple[list[str], int]] = {}
        self.hidden = False
        self.in_hyperlink = 0
        self.note = False
        self.change: _Change | None = None  # the one that is being read

    def read(self, blocks: Element) -> list[Line]:
        """The lines of an element that holds paragraphs."""
        self.lines = []
        self.fields = []
        self.whole_fields = self._whole_fields(blocks)
        self.block(blocks)
        if self.waiting:
            if not self.lines:
                self.lines.append(Line(self.shared.styles.get(None)))
            self.lines[-1].atoms += self.waiting
            self.waiting = []
        return self.lines

    @staticmethod
    def _whole_fields(blocks: Element, with_gone: bool = True) -> set[int]:
        """The marks of the fields that both begin and end. Any other hides nothing."""
        whole: set[int] = set()
        started: list[tuple[int, list[int]]] = []
        for mark in _live(blocks, with_gone=with_gone):
            if mark.tag != "w:fldChar":
                continue
            kind = mark.get("w:fldCharType")
            if kind == "begin":
                started.append((id(mark), []))
            elif started and kind == "separate":
                started[-1][1].append(id(mark))
            elif started and kind == "end":
                begin, rest = started.pop()
                whole |= {begin, *rest, id(mark)}
        return whole

    # --- changes that were tracked

    @property
    def is_added(self) -> bool:
        return self.change is not None and self.change.kind == "coming"

    @property
    def is_gone(self) -> bool:
        return self.change is not None and self.change.kind == "gone"

    def changed(self, change: _Change, read: Callable[[], None]) -> bool:
        """Reads what is in a change. False if it is in neither version, as what was added and
        deleted again."""
        around = self.change
        if around is not None and around.kind != change.kind:
            return False
        self.change = around or change
        read()
        self.change = around
        return True

    def add(self, atom: Atom, change: _Change | None) -> None:
        if change is not None and change.kind == "coming":
            atom = Atom("between", Coming(atom, change.by))
        self.line.atoms.append(atom)

    def tell(self, words: str) -> None:
        """That something which is no plain word was added or deleted. Both are in the book."""
        if self.change is not None:
            self.between(Doubtful("deleted_kept" if self.is_gone else "added", words))

    # --- blocks

    def block(self, element: Element) -> None:
        for inside in element:
            tag = inside.tag
            if tag == "w:p":
                self.paragraph(inside)
            elif tag == "w:tbl":
                self.table(inside)
            elif tag == "w:sdt":
                gallery = value(inside, "w:sdtPr", "w:docPartObj", "w:docPartGallery") or ""
                is_contents = gallery.lower() == "table of contents"
                self.contents_block += is_contents
                self.block(inside)
                self.contents_block -= is_contents
            elif tag == "w:bookmarkStart":
                self.waiting.append(Atom("between", Bookmark(inside.get("w:name", ""))))
            elif tag in _CHANGES:
                is_read = self.changed(_change(inside), partial(self.block, inside))
                if not is_read or all(each.tag != "w:p" for each in inside.iter()):
                    words = _all_words(inside) or _words(inside)
                    if words:
                        self.waiting.append(Atom("between", Doubtful("deleted", words)))
            elif tag == "w:altChunk":
                self.waiting.append(Atom("between", Doubtful("unreadable", "")))
            elif tag not in _NOTHING:
                self.block(inside)

    def table(self, element: Element) -> None:
        start = len(self.lines)
        rows = []
        for row in _under(element, "w:tr"):
            changes = _mark_changes(child(row, "w:trPr"))
            if len(changes) > 1:  # added and deleted again
                if said := " | ".join(filter(None, map(_all_words, _under(row, "w:tc")))):
                    self.waiting.append(Atom("between", Doubtful("deleted", said)))
                continue
            cells = []
            for cell in _under(row, "w:tc"):
                before = len(self.lines)
                if not self.cell(cell, changes):
                    if said := _all_words(cell):
                        self.waiting.append(Atom("between", Doubtful("deleted", said)))
                    continue
                cells.append(" ".join(plain(line.atoms) for line in self.lines[before:]).strip())
            rows.append(" | ".join(cells))
        if len(self.lines) > start and any(rows):
            self.lines[start].atoms.insert(0, Atom("between", Doubtful("table", "\n".join(rows))))

    def cell(self, element: Element, row: dict[str, _Change]) -> bool:
        """Reads a cell, unless it is in neither version."""
        changes = dict(row)
        for each in _all_in(child(element, "w:tcPr")):
            if each.tag in ("w:cellIns", "w:cellDel"):
                kind: Literal["gone", "coming"] = "coming" if each.tag == "w:cellIns" else "gone"
                changes[kind] = _Change(kind, each.get("w:author", ""))
        if len(changes) > 1:
            return False
        if not changes:
            self.block(element)
            return True
        [change] = changes.values()
        return self.changed(change, partial(self.block, element))

    def paragraph(self, element: Element) -> None:
        properties = child(element, "w:pPr")
        style = self.shared.styles.get(value(properties, "w:pStyle"))
        level = number(value(properties, "w:outlineLvl"))
        if level is None:
            level = style.level
        list_id = value(properties, "w:numPr", "w:numId") or style.list_id or "0"
        list_level = number(value(properties, "w:numPr", "w:ilvl"))
        list_level = max(0, min(8, style.list_level if list_level is None else list_level))
        form = None if list_id == "0" else self.shared.numbering.form(list_id, list_level)
        set_in = indent(properties)
        self.line = line = Line(
            style=style,
            level=level if level is not None and 0 <= level <= 8 else None,
            form=None if form == "none" else form,
            list_id=list_id,
            list_level=list_level,
            indent=style.indent if set_in is None else set_in,
            text_left=text_left(properties, self.shared.numbering.left(list_id, list_level)),
        )
        line.atoms, self.waiting = self.waiting, []
        self.lines.append(line)
        for each in [each for each in self.fields if each.link]:
            self.link(each.link, each.change)
        self.inline(element)
        self.set_looks(set(), "")
        for each in [each for each in self.fields if each.link]:
            self.link(LinkEnd(), each.change)
        if self.contents_block and line.made is None:
            line.made = "contents"
        self.end_changes(line, _mark_changes(child(properties, "w:rPr")))
        boxes, self.boxes = self.boxes, []
        for box, change in boxes:
            start = len(self.lines)
            around, self.change = self.change, change
            self.block(box)
            self.change = around
            if any(plain(each.atoms).strip() for each in self.lines[start:]):
                self.lines[start].atoms.insert(0, Atom("between", Doubtful("text_box", "")))

    def end_changes(self, line: Line, mark: dict[str, _Change]) -> None:
        """What the changes did to the paragraph as a whole. The mark is what ends it."""
        had_words = not is_blank(line.atoms)
        has_words = any(
            atom.what == "char" and atom.gone is None and not str(atom.value).isspace()
            for atom in line.atoms
        )
        line.atoms = with_added(line.atoms)
        if ("coming" in mark or self.is_added) and all(a.what == "between" for a in line.atoms):
            line.form = line.level = None  # it was not there, and nor was its number
        # Without its own mark, it was one with the paragraph after it, or is to be.
        if line.made is None and (had_words if "coming" in mark else has_words and "gone" in mark):
            line.atoms.append(Atom("between", paragraphs_changed(line.atoms)))

    # --- inside a paragraph

    def between(self, what: Between | Found) -> None:
        if not self.is_made():
            self.line.atoms.append(Atom("between", what))

    def link(self, what: Linking | LinkEnd | Counted | None, change: _Change | None) -> None:
        """What a line may be taken for something by, so not if it was added."""
        if what is not None and not self.is_made():
            self.add(Atom("between", what), change)

    def is_made(self) -> bool:
        return self.contents_block > 0 or any(each.made for each in self.fields)

    def char(self, char: str, marks: tuple[Node, ...] = ()) -> None:
        if any(not each.shown for each in self.fields):
            return  # words inside a code are not words of the book
        self.shared.count += 1
        if self.shared.count > MAX_CHARACTERS:
            raise WordError("too_big")
        if self.hidden:
            return
        if self.is_made():
            made = [each.made for each in self.fields if each.made]
            self.line.made = made[0] if made else "contents"
            self.line.made_words += char
        else:
            gone = self.change.by if self.change is not None and self.is_gone else None
            is_break = char == "\n"
            atom = Atom("break", char) if is_break else Atom("char", char, marks)
            self.add(atom if gone is None else atom._replace(gone=gone), self.change)

    def inline(self, element: Element) -> None:
        for inside in element:
            tag = inside.tag
            if tag == "w:r":
                self.run(inside)
            elif tag in _NOTHING:
                continue
            elif tag in _CHANGES:
                is_read = self.changed(_change(inside), partial(self.inline, inside))
                if not is_read and (words := _words(inside)):
                    self.between(Doubtful("deleted", words))
            elif tag == "w:bookmarkStart":
                self.between(Bookmark(inside.get("w:name", "")))
            elif tag == "w:hyperlink":
                self.hyperlink(inside)
            elif tag == "w:fldSimple":
                code = inside.get("w:instr", "")
                self.fields.append(_Field(code, code, self.change))
                self.separate()
                self.inline(inside)
                self.end_field()
            elif tag in ("m:oMath", "m:oMathPara"):
                words = "".join(found.text or "" for found in inside.iter("m:t"))
                self.between(Doubtful("equation", words))
                for char in words:
                    self.char(char)
            else:
                self.inline(inside)

    def hyperlink(self, element: Element) -> None:
        link = self.related.get(element.get("r:id", ""))
        if link is not None and link.external:
            address = _address(link.target, element.get("w:anchor", ""))
            self.link(Linking("web", address=address), self.change)
        elif anchor := element.get("w:anchor"):
            self.link(Linking("passage", target=anchor), self.change)
        else:
            self.inline(element)
            return
        self.in_hyperlink += 1
        self.inline(element)
        self.in_hyperlink -= 1
        self.link(LinkEnd(), self.change)

    def separate(self) -> None:
        if not self.fields:
            return
        self.fields[-1].begin_result()
        self.link(self.fields[-1].link, self.fields[-1].change)

    def end_field(self) -> None:
        if not self.fields:
            return
        if self.fields[-1].link:
            self.link(LinkEnd(), self.fields[-1].change)
        ended = self.fields.pop()
        if mark := _index_mark(ended.code):
            self.between(mark)
            self.tell(_entry(mark))
        elif ended.counts():
            self.link(Counted(), ended.change)
        said = _said_by(ended.code_after)
        if ended.change is None and said not in ("", _said_by(ended.code)):
            self.between(Doubtful("change_beside", said))

    def run(self, element: Element) -> None:
        properties = child(element, "w:rPr")
        style = self.shared.styles.character(value(properties, "w:rStyle"))
        base = self.line.style
        marks: list[Node] = []
        for name, by_style, in_paragraph in (
            ("bold", style.bold, base.bold),
            ("italic", style.italic, base.italic),
        ):
            given = on(properties, f"w:{name[0]}")
            # Only what stands out from the rest of the paragraph is emphasis.
            if by_style if given is None else given != in_paragraph:
                marks.append({"type": name})
        looks = {kind for tag, kind in _LOOKS.items() if on(properties, tag)}
        raised = value(properties, "w:vertAlign")
        if raised in ("superscript", "subscript"):
            looks.add("raised" if raised == "superscript" else "lowered")
        if self.in_hyperlink or any(each.link for each in self.fields):
            looks.discard("underline")  # Word underlines links by itself
        hidden = on(properties, "w:vanish")
        self.hidden = (style.hidden or base.hidden) if hidden is None else hidden
        # Only the words of a hidden run are not shown. A note or an index mark in it still counts.
        self.run_content(element, tuple(marks), {"hidden"} if self.hidden else looks)
        self.hidden = False

    def run_content(self, element: Element, marks: tuple[Node, ...], looks: set[str]) -> None:
        for inside in element:
            tag = inside.tag
            if tag == "w:t" or (tag == "w:delText" and self.is_gone):
                words = " ".join(re.split(r"[\t\r\n]", inside.text or ""))
                self.set_looks(looks, words)
                for char in words:
                    self.char(char, marks)
            elif tag == "w:instrText" or (tag == "w:delInstrText" and self.is_gone):
                self.code(inside.text or "")
            elif tag == "w:fldChar":
                self.field_mark(inside)
            elif tag in ("w:tab", "w:ptab"):
                self.char(" ", marks)
            elif tag == "w:noBreakHyphen":
                self.char(_HARD_HYPHEN, marks)
            elif tag in ("w:cr", "w:br"):
                self.char("\n")  # also for a new page, which divides words as well
            elif tag in ("w:footnoteReference", "w:endnoteReference"):
                self.footnote(tag[2:-9], inside.get("w:id", ""))
            elif tag == "w:commentReference":
                self.between(Doubtful("comment", self.shared.comment(inside.get("w:id", ""))))
            elif tag == "w:sym":
                said = f"{inside.get('w:font', '')} {inside.get('w:char', '')}"
                self.between(Doubtful("symbol", said.strip()))
                self.char(_UNKNOWN_SYMBOL, marks)
            elif tag in ("w:drawing", "w:pict", "w:object"):
                self.drawing(inside)
            elif tag not in _NOTHING:
                self.run_content(inside, marks, looks)

    def code(self, words: str) -> None:
        if not self.fields or self.fields[-1].shown:
            return
        field = self.fields[-1]
        if (field.change or not self.is_added) and len(field.code) < _CODE_LENGTH:
            field.code += words[:_CODE_LENGTH]
        if not self.is_gone and len(field.code_after) < _CODE_LENGTH:
            field.code_after += words[:_CODE_LENGTH]

    def field_mark(self, element: Element) -> None:
        if id(element) not in self.whole_fields:
            return
        kind = element.get("w:fldCharType")
        if kind == "begin":
            self.fields.append(_Field(change=self.change))
        elif kind == "separate":
            self.separate()
        else:
            self.end_field()

    def set_looks(self, looks: set[str], words: str) -> None:
        """Gathers words that look alike in a way that a text cannot show."""
        if any(not each.shown for each in self.fields) or self.is_made():
            return
        for kind, is_added in list(self.looks):
            if (is_added and not self.is_added) or (
                is_added == self.is_added and kind not in looks
            ):
                self.end_look(kind, is_added)
        for kind in sorted(looks):
            key = kind, self.is_added
            if key in self.looks:
                self.looks[key][0].append(words)
            elif words.strip():
                self.looks[key] = ([words], len(self.line.atoms))

    def end_look(self, kind: str, is_added: bool) -> None:
        words, at = self.looks.pop((kind, is_added))
        shown = "".join(words).strip()
        if kind == "raised" and shown in ("st", "nd", "rd", "th"):
            return  # the end of a number such as 25th, which a book sets on the line
        self.line.atoms.insert(at, Atom("between", Doubtful(kind, shown)))

    # --- notes, pictures, and drawings

    def footnote(self, kind: str, key: str) -> None:
        if self.is_made():
            return
        lines = self.shared.note(kind, key)
        if lines is None or self.note:
            is_used = (kind, key) in self.shared.used
            self.between(Doubtful("note_repeated" if is_used else "note_missing", ""))
            return
        atoms: list[Atom] = []
        for line in lines:
            if atoms and plain(line.atoms).strip():
                atoms.append(Atom("char", " ", (), _all_gone(line.atoms)))
            atoms += map(_without_break, trimmed(line.atoms))
        content, found = settle(atoms)
        words = "".join(node["text"] for node in content)
        note_id = new_id()
        reminding = reminder(words)
        if reminding is not None:
            found = settle(as_before(atoms))[1]
        if self.is_added:  # that is said of the whole note below
            found = [each for each in found if not _is_of_kind(each, "added")]
        if reminding is None:
            parts = [{"type": "words", "content": content}]
            attrs = {"id": note_id, "unsure": True, "parts": parts}
            note: Node = {"type": "footnote", "attrs": attrs}
        else:
            note = {"type": "sourceNeeded", "attrs": {"id": note_id, "note": reminding}}
        self.add(Atom("node", note), self.change)
        for each in found:
            self.between(Found(each.what, each.offset, note_id))
        self.tell(typed_in(note))

    def drawing(self, element: Element) -> None:
        inside = list(_live(element, into_boxes=False))
        pictures = [found for found in inside if found.tag == "pic:pic"]
        old = [(shape, data) for shape in inside for data in shape if data.tag == "v:imagedata"]
        boxes = [found for found in inside if found.tag == "w:txbxContent"]
        described = next((found for found in inside if found.tag == "wp:docPr"), None)
        description = "" if described is None else described.get("descr", "")
        for found in pictures:
            sizes = (
                [each for each in inside if each.tag == "wp:extent"] if len(pictures) == 1 else []
            )
            size = sizes[0] if sizes else child(found, "pic:spPr", "a:xfrm", "a:ext")
            width, height = (
                0 if size is None else (number(size.get(side)) or 0) / _POINT
                for side in ("cx", "cy")
            )
            blip = child(found, "pic:blipFill", "a:blip")
            key = "" if blip is None else blip.get("r:embed") or blip.get("r:link", "")
            crop = child(found, "pic:blipFill", "a:srcRect")
            self.picture(key, width, height, description, crop)
        for shape, data in old:
            lengths = {
                side: float(size) * _POINTS_IN[unit]
                for side, size, unit in _LENGTH.findall(shape.get("style", ""))
                if size.count(".") <= 1 and size != "."
            }
            self.picture(
                data.get("r:id", ""),
                lengths.get("width", 0),
                lengths.get("height", 0),
                shape.get("alt", ""),
                None,
            )
        # A box inside a box is read with the one around it.
        nested = {
            id(each) for box in boxes for each in box.iter("w:txbxContent") if each is not box
        }
        self.boxes += [(box, self.change) for box in boxes if id(box) not in nested]
        if not pictures and not old and not boxes:
            self.between(Doubtful("drawing", self.words_of_drawing(inside) or description))

    def words_of_drawing(self, inside: list[Element]) -> str:
        """The words of a diagram or chart, which stand in a part of their own."""
        lines = [found.get("string", "") for found in inside if found.tag == "v:textpath"]
        for found in inside:
            key = found.get("r:dm") if found.tag == "dgm:relIds" else found.get("r:id")
            link = self.related.get(key or "")
            if link is None or link.external or link.target not in self.package:
                continue
            if link.kind not in ("diagramData", "chart"):
                continue
            lines += self.shared.drawn(link.target)
        return "\n".join(filter(None, lines))

    def picture(
        self, key: str, width: float, height: float, description: str, crop: Element | None
    ) -> None:
        link = self.related.get(key)
        if link is None or link.external or link.target not in self.package:
            where = link.target if link and link.external else description
            self.between(Doubtful("picture_missing", where))
            return
        is_path = _PATH.fullmatch(description) is not None
        edges = [0 if crop is None else (number(crop.get(side)) or 0) / 100_000 for side in "ltrb"]
        left, top, right, bottom = (min(1.0, max(0.0, edge)) for edge in edges)
        self.between(
            Picturing(
                Picture(
                    at=Spot(0),
                    alone=False,
                    data=self.shared.data(link.target),
                    content_type=self.package.content_type(link.target),
                    width=width,
                    height=height,
                    description="" if is_path else description,
                    original=description if is_path else "",
                    crop=(left, top, right, bottom),
                )
            )
        )
        self.tell(description)


def _without_break(atom: Atom) -> Atom:
    """A note has no lines of its own, so a space is in place of each break."""
    if atom.what == "break":
        return atom._replace(what="char", value=" ")
    if isinstance(atom.value, Coming):
        added = _without_break(atom.value.atom)
        return atom._replace(value=Coming(added, atom.value.by))
    return atom


def _all_gone(atoms: list[Atom]) -> str | None:
    """Who deleted the words of a paragraph, if none are left after the changes."""
    if not is_blank(after_changes(atoms)):
        return None
    return next((atom.gone for atom in atoms if atom.gone is not None), None)


def _is_of_kind(found: Found, kind: str) -> bool:
    return isinstance(found.what, Doubtful) and found.what.kind == kind


def _under(element: Element, name: str) -> Iterator[Element]:
    """The rows of a table or the cells of a row, also if something is wrapped around them."""
    for inside in element:
        if inside.tag == name:
            yield inside
        elif inside.tag not in _NOTHING:
            yield from _under(inside, name)


def _words(element: Element) -> str:
    return "".join(
        found.text or "" for found in element.iter() if found.tag in ("w:t", "w:delText")
    ).strip()


def _all_words(element: Element) -> str:
    """The words of all paragraphs in it."""
    return " ".join(filter(None, (_words(each) for each in element.iter("w:p"))))


def _words_of_chart(root: Element) -> list[str]:
    """The names of its rows and columns, each once. The numbers are not words of the book."""
    names: dict[str, None] = {}
    for found in root.iter():
        if found.tag in ("c:strCache", "c:strLit", "c:multiLvlStrCache"):
            names |= {(each.text or "").strip(): None for each in found.iter("c:v")}
        elif found.tag == "c:tx":
            names |= {(each.text or "").strip(): None for each in found if each.tag == "c:v"}
    return list(names)


class _Shared:
    """What every part of the file uses."""

    def __init__(self, package: Package) -> None:
        self.package = package
        self.parts = {
            link.kind: link.target
            for link in package.related(package.main).values()
            if not link.external and link.target in package
        }
        self.styles = Styles(self.root("styles"))
        self.numbering = Numbering(self.root("numbering"), self.styles)
        self.count = 0  # of characters
        self.used: set[tuple[str, str]] = set()  # the notes that were read
        self._drawn: dict[str, list[str]] = {}
        self._pictures: dict[str, bytes] = {}
        self._comments = {
            comment.get("w:id"): _all_words(comment)
            for comment in self.each("comments", "w:comment")
        }
        self._readers: dict[str, _Reader] = {}
        self._notes: dict[tuple[str, str], Element] = {}
        for kind in ("footnote", "endnote"):
            for note in self.each(f"{kind}s", f"w:{kind}"):
                if note.get("w:type", "normal") == "normal":
                    self._notes[kind, note.get("w:id", "")] = note
            if f"{kind}s" in self.parts:
                self._readers[kind] = _Reader(package, self.parts[f"{kind}s"], self)
                self._readers[kind].note = True

    def root(self, kind: str) -> Element | None:
        return self.package.xml(self.parts[kind]) if kind in self.parts else None

    def each(self, kind: str, name: str) -> list[Element]:
        root = self.root(kind)
        return [] if root is None else list(root.iter(name))

    def comment(self, key: str) -> str:
        return self._comments.get(key, "")

    def note(self, kind: str, key: str) -> list[Line] | None:
        """The lines of a note, the first time that it is asked for."""
        element = self._notes.get((kind, key))
        if element is None or (kind, key) in self.used:
            return None
        self.used.add((kind, key))
        return self._readers[kind].read(element)

    def unused_notes(self) -> list[str]:
        words = [_words(note) for key, note in self._notes.items() if key not in self.used]
        return [each for each in words if each]

    def drawn(self, name: str) -> list[str]:
        """The words of a diagram or chart, line by line."""
        if name not in self._drawn:
            root = self.package.xml(name)
            self._drawn[name] = [
                "".join(each.text or "" for each in paragraph.iter("a:t")).strip()
                for paragraph in root.iter("a:p")
            ] + _words_of_chart(root)
        return self._drawn[name]

    def data(self, name: str) -> bytes:
        """A picture. One that is used many times is kept in memory once."""
        if name not in self._pictures:
            self._pictures[name] = self.package.picture(name)
        return self._pictures[name]


@dataclass
class Lines:
    lines: list[Line]
    unused_notes: list[str]  # the words of the notes that nothing in the text refers to
    numbering: Numbering


def read_lines(package: Package) -> Lines:
    """All paragraphs of the file, in order."""
    root = package.xml(package.main)
    body = child(root, "w:body")
    if root.tag != "w:document" or body is None:
        raise WordError("not_word")
    shared = _Shared(package)
    lines = _Reader(package, package.main, shared).read(body)
    return Lines(lines, shared.unused_notes(), shared.numbering)


def words_around(package: Package) -> list[str]:
    """The words of the headers and footers, each once, without those that are only numbers."""
    names = {
        link.target: None
        for link in package.related(package.main).values()
        if link.kind in ("header", "footer") and link.target in package
    }
    words = {_words(package.xml(name)): None for name in names}
    return [each for each in words if any(char.isalpha() for char in each)]


@dataclass(frozen=True)
class IndexMarkIn:
    """A mark for the index, and what it stands in."""

    mark: Indexing
    where: Literal["text", "box", "note"]


def marks_in(package: Package) -> Iterator[IndexMarkIn]:
    """All marks for the index and nothing else, which is much quicker than all of the file. Also
    those that read_lines() leaves out, as in the contents. The footnotes come after the text, in
    the order in which they stand in the file."""
    body = child(package.xml(package.main), "w:body")
    if body is None:
        raise WordError("not_word")
    boxed = {id(each) for box in body.iter("w:txbxContent") for each in box.iter()}
    for mark, place in _codes(body):
        yield IndexMarkIn(mark, "box" if id(place) in boxed else "text")
    for link in package.related(package.main).values():
        if link.kind in ("footnotes", "endnotes") and not link.external and link.target in package:
            for note in package.xml(link.target):
                yield from (IndexMarkIn(mark, "note") for mark, _ in _codes(note))


def _codes(blocks: Element) -> Iterator[tuple[Indexing, Element]]:
    """The marks in it, each with the element that ends it. Not those that a change takes away:
    older imports do not have them, and moved text would have each of its marks twice."""
    whole = _Reader._whole_fields(blocks, with_gone=False)
    fields: list[_Field] = []
    for inside in _live(blocks, with_gone=False):
        code = ""
        if inside.tag == "w:fldSimple":
            code = inside.get("w:instr", "")
        elif inside.tag == "w:instrText" and fields and not fields[-1].shown:
            if len(fields[-1].code) < _CODE_LENGTH:
                fields[-1].code += (inside.text or "")[:_CODE_LENGTH]
        elif inside.tag == "w:fldChar" and id(inside) in whole:
            kind = inside.get("w:fldCharType")
            if kind == "begin":
                fields.append(_Field())
            elif fields and kind == "separate":
                fields[-1].shown = True
            elif fields:
                code = fields.pop().code
        if code and (mark := _index_mark(code)):
            yield mark, inside
