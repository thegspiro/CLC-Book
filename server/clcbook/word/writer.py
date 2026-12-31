"""Writes texts as a Word file with real footnotes.

The caller says what goes in and in what order: pieces, and the pages that a book makes from
them, such as its contents. Page numbers are Word's to work out, so the contents and the index
are fields, filled in here with their words only. Word offers to complete them when the file is
opened.

Footnotes that cite a source must be given as finished words, because only the formatter of the
source library knows how a citation looks. Private marks, planning notes, and the paths that
pictures once had are never written. The links of a piece are not written as links either: their
words are part of the text, but an address that the words do not show is not in the file.
"""

import hashlib
import io
import math
import re
import shutil
import zipfile
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import BinaryIO
from xml.sax.saxutils import escape, quoteattr

from clcbook.word import templates
from clcbook.word.model import IndexMark, IndexPassage, Photo, Picture, Piece
from clcbook.word.templates import Layout
from clcbook.writing.document import Block, Node, textblocks, typed_words, without_private

_EXTENSIONS = {
    "image/png": "png",
    "image/jpeg": "jpeg",
    "image/jpg": "jpeg",
    "image/pjpeg": "jpeg",
    "image/gif": "gif",
    "image/tiff": "tiff",
    "image/bmp": "bmp",
    "image/x-emf": "emf",
    "image/emf": "emf",
    "image/x-wmf": "wmf",
    "image/wmf": "wmf",
}
_FORBIDDEN = re.compile("[\0-\x08\x0e-\x1f\ud800-\udfff\ufffe\uffff]")
_OTHER_SPACE = re.compile("[\n\x0b\x0c\r\x85\u2028\u2029]")  # signs that end a line
_SOURCE_NEEDED = "[source needed]"
_SCENE_BREAK = "* * *"
# How the marks of a text look. The last three are only in what the formatter of citations gives.
# Word wants them in this order.
_LOOKS = {
    "bold": "<w:b/>",
    "italic": "<w:i/>",
    "smallCaps": "<w:smallCaps/>",
    "superscript": '<w:vertAlign w:val="superscript"/>',
    "subscript": '<w:vertAlign w:val="subscript"/>',
}
_POINT = 12_700  # in the units of a drawing
_PICTURE_HEIGHT = 0.85  # of the page at most, so that a caption still fits under it
_NO_SIZE = (288.0, 216.0)
# Of a photo that is no page of its own, with its words: how much of the height of the page at most.
_PHOTO_HEIGHT = 2 / 3
_LEAST_HEIGHT = 108.0  # of a photo with many words, in points
_ABOVE_WORDS, _AROUND_PHOTO = 5.0, 12.0  # the room above its words, and above and below it all
# Both are larger than they are for most letters, so that what is reckoned with them fits.
_LETTER_WIDTH, _LINE_HEIGHT = 0.52, 1.25
_MOST_IN_THE_MIDDLE = 3  # lines of a caption: more are hard to read there
_SAME_DATE = (1980, 1, 1, 0, 0, 0)


@dataclass(frozen=True)
class TitlePage:
    """The first page of a book. It has no number, and what is empty leaves no gap. The note is on
    a page of its own after it, which has none either."""

    title: str
    subtitle: str = ""
    author: str = ""
    note: str = ""


@dataclass(frozen=True)
class PartTitle:
    """A page with the name of a part of the book."""

    title: str


@dataclass(frozen=True)
class Contents:
    title: str


@dataclass(frozen=True)
class Index:
    """The lines stand there until Word makes its own: 1 for a name or 2 for a subheading, and the
    words."""

    title: str
    lines: Sequence[tuple[int, str]] = ()


@dataclass(frozen=True)
class PhotoList:
    """The captions of the photos. Word makes it from all lines in its style for captions, as they
    are then, and finds the pages."""

    title: str


@dataclass(frozen=True)
class Credits:
    """The pictures that have a credit, each by its caption."""

    title: str


@dataclass(frozen=True)
class Bibliography:
    title: str
    entries: Sequence[list[Node]]


type Item = Piece | TitlePage | PartTitle | Contents | Index | PhotoList | Credits | Bibliography


def write(
    items: Sequence[Item],
    *,
    layout: Layout,
    title: str = "",
    author: str = "",
    notes: Mapping[tuple[int, str], list[Node]] | None = None,
    source_needed: bool = True,
) -> bytes:
    """The .docx file.

    `notes` has the finished words of footnotes, by the position of the piece among the items
    and the id of the note. A footnote made only of words needs none. ValueError if one that
    cites a source is missing. With `source_needed`, the places that need one say so.
    """
    result = io.BytesIO()
    _Writer(items, layout, notes or {}, source_needed).file(result, title, author)
    return result.getvalue()


def write_into(
    target: BinaryIO, items: Sequence[Item], *, layout: Layout, title: str = "", author: str = ""
) -> None:
    """The same, for a book whose photos would not all fit into the memory."""
    _Writer(items, layout, {}, source_needed=True).file(target, title, author)


# --- XML


def _clean(words: str) -> str:
    return _OTHER_SPACE.sub(" ", _FORBIDDEN.sub("", words))


def _run(words: str, marks: Sequence[Node] = ()) -> str:
    kinds = {mark["type"] for mark in marks}
    look = "".join(xml for kind, xml in _LOOKS.items() if kind in kinds)
    inside = "<w:tab/>".join(
        f'<w:t xml:space="preserve">{escape(piece)}</w:t>' if piece else ""
        for piece in _clean(words).split("\t")
    )
    if not inside:
        return ""
    return f"<w:r>{f'<w:rPr>{look}</w:rPr>' if look else ''}{inside}</w:r>"


def _mark(kind: str) -> str:
    return f'<w:r><w:fldChar w:fldCharType="{kind}"/></w:r>'


def _code(words: str, look: str = "") -> str:
    """A part of what a field says."""
    code = f'<w:instrText xml:space="preserve">{escape(_clean(words))}</w:instrText>'
    return f"<w:r>{look}{code}</w:r>"


def _field(code: str, shown: str | None = None) -> str:
    result = "" if shown is None else _mark("separate") + shown
    return _mark("begin") + _code(f" {code} ") + result + _mark("end")


_ENDS_AN_ENTRY = re.compile(r'[\\"“”„‟]')


def _index_field(mark: IndexMark, *, has_pages: bool = False, bookmark: str = "") -> str:
    """`has_pages` says whether the entry has any, beside what it points to. With a bookmark, it
    names all the pages of that."""

    def quoted(words: str) -> str:
        # A straight quotation mark would end the entry, and a curly one perhaps too.
        return _ENDS_AN_ENTRY.sub(r"\\\g<0>", words)

    def level(words: str) -> str:
        # A colon begins a subheading, and a semicolon what to sort by.
        return quoted(words).replace(":", "\\:").replace(";", "\\;")

    entry = ":".join(level(words) for words in (mark.entry, mark.sub) if words)
    if not mark.see:
        slanted = " \\i" if mark.slanted else ""
        return _field(f'XE "{entry}"' + (f' \\r "{bookmark}"' if bookmark else "") + slanted)
    # The first words are slanted, as Word proposes it. What stands before them is in the index.
    see = _code("see also" if has_pages else "see", "<w:rPr><w:i/></w:rPr>")
    code = _code(f' XE "{entry}" \\t "') + see + _code(f' {quoted(mark.see)}" ')
    return _mark("begin") + code + _mark("end")


@dataclass
class _Paragraph:
    style: str
    inside: str = ""
    properties: str = ""  # those that come after the style
    section: str = ""  # that ends here
    before: str = ""  # XML around it
    after: str = ""
    keep: str = ""  # with what, before the other properties
    on_new_page: bool = False

    def xml(self) -> str:
        kept = self.keep + ("<w:pageBreakBefore/>" if self.on_new_page else "")
        return (
            f'{self.before}<w:p><w:pPr><w:pStyle w:val="{self.style}"/>{kept}{self.properties}'
            f"{self.section}</w:pPr>{self.inside}</w:p>{self.after}"
        )


type _Insert = tuple[int, str | Picture]  # an offset, and XML or a picture
type _Inserts = dict[tuple[int, str | None], list[_Insert]]


@dataclass
class _Beside:
    """What a piece has beside its words, by where it goes."""

    inserts: _Inserts = field(default_factory=dict)  # by block and note: what goes in
    before: dict[int, list[Picture]] = field(default_factory=dict)  # that stand alone
    captions: dict[int, list[Picture]] = field(default_factory=dict)  # of those in the words


class _Writer:
    def __init__(
        self,
        items: Sequence[Item],
        layout: Layout,
        notes: Mapping[tuple[int, str], list[Node]],
        source_needed: bool,
    ) -> None:
        self.items = items
        self.layout = layout
        self.notes = notes
        self.source_needed = source_needed
        self.position = 0  # of the item being written
        self.paragraphs: list[_Paragraph] = []
        self.footnotes: list[str] = []
        self.lists: list[tuple[int, int, int]] = []
        self.chapters: tuple[int, int] | None = None  # the list of the last one, and its number
        # By relationship: its name, and the data or the file that has them.
        self.media: dict[str, tuple[str, bytes | Path]] = {}
        self.drawings = 0
        self.room = layout.text_width  # for a picture in the paragraph being written
        pieces = [item for item in items if isinstance(item, Piece)]
        self.pictures = [shown for piece in pieces for shown in piece.pictures]
        # The credits may stand before the pictures, so every caption has its name from the start.
        self.photos = [one for piece in pieces for one in piece.photos.values()]
        every: list[Picture | Photo] = [*self.pictures, *self.photos]
        self.captioned = {id(shown): number for number, shown in enumerate(every, 1)}
        self.page_ends = False  # before the next paragraph, after a photo with a page of its own
        self.begins = 0  # how many paragraphs there were before this item
        self.passages = 0  # those of the index so far, each with a bookmark
        marks = [mark for piece in pieces for mark in piece.index_marks]
        marks += [mark for one in self.photos for mark in one.index_marks]
        self.with_pages = {mark.entry for mark in marks if not mark.see}

    # --- the file

    def file(self, target: BinaryIO, title: str, author: str) -> None:
        for position, item in enumerate(self.items):
            self.position = position
            if self.paragraphs:
                self.paragraphs[-1].section = self.section(self.items[position - 1])
            self.page_ends, self.begins = False, len(self.paragraphs)  # each begins a page anyway
            self.item(item)
        body = "".join(paragraph.xml() for paragraph in self.paragraphs)
        body += self.section(self.items[-1] if self.items else None)
        made_by_word = Contents | Index | PhotoList
        is_updated = any(isinstance(item, made_by_word) for item in self.items)
        separators = "".join(
            f'<w:footnote w:type="{kind}" w:id="{number}"><w:p><w:r><w:{kind}/></w:r></w:p>'
            "</w:footnote>"
            for number, kind in ((-1, "separator"), (0, "continuationSeparator"))
        )
        pictures = {
            name.rpartition(".")[2]: kind
            for name, _ in self.media.values()
            for kind, extension in reversed(_EXTENSIONS.items())
            if name.endswith(f".{extension}")
        }
        related = {
            "rStyles": ("styles", "styles.xml"),
            "rNumbering": ("numbering", "numbering.xml"),
            "rSettings": ("settings", "settings.xml"),
            "rFootnotes": ("footnotes", "footnotes.xml"),
            "rFooter": ("footer", "footer1.xml"),
        } | {key: ("image", f"media/{name}") for key, (name, _) in self.media.items()}
        parts: dict[str, str | bytes | Path] = {
            "[Content_Types].xml": templates.content_types(pictures),
            "_rels/.rels": templates.relationships(
                {
                    "rDocument": ("officeDocument", "word/document.xml"),
                    "rCore": (templates.CORE_KIND, "docProps/core.xml"),
                }
            ),
            "docProps/core.xml": templates.core(escape(_clean(title)), escape(_clean(author))),
            "word/document.xml": templates.part("document", f"<w:body>{body}</w:body>"),
            "word/_rels/document.xml.rels": templates.relationships(related),
            "word/styles.xml": templates.styles(self.layout, has_photos=bool(self.photos)),
            "word/numbering.xml": templates.numbering(self.lists),
            "word/settings.xml": templates.settings(self.layout, is_updated),
            "word/footnotes.xml": templates.part("footnotes", separators + "".join(self.footnotes)),
            "word/footer1.xml": templates.footer(),
        } | {f"word/media/{name}": data for name, data in self.media.values()}
        with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
            for name, content in parts.items():
                # Without the time, the same book gives the same file.
                information = zipfile.ZipInfo(name, _SAME_DATE)
                if isinstance(content, Path):  # it is packed already
                    information.file_size = content.stat().st_size
                    with content.open("rb") as given, archive.open(information, "w") as taken:
                        shutil.copyfileobj(given, taken)
                    continue
                information.compress_type = zipfile.ZIP_DEFLATED
                archive.writestr(information, content)

    def section(self, item: Item | None) -> str:
        """The end of the section that this item is."""
        page = self.layout
        sizes = {
            name: round(points * 20)
            for name, points in (
                ("top", page.top),
                ("right", page.outer),
                ("bottom", page.bottom),
                ("left", page.inner),
                ("header", page.top / 2),
                ("footer", page.bottom / 2),
                ("gutter", 0),
            )
        }
        margins = " ".join(f'w:{name}="{size}"' for name, size in sizes.items())
        is_numbered = not isinstance(item, TitlePage)
        footer = '<w:footerReference w:type="default" r:id="rFooter"/>' if is_numbered else ""
        return (
            f"<w:sectPr>{footer}"
            '<w:footnotePr><w:numRestart w:val="eachSect"/></w:footnotePr>'
            '<w:type w:val="nextPage"/>'
            f'<w:pgSz w:w="{round(page.width * 20)}" w:h="{round(page.height * 20)}"/>'
            f"<w:pgMar {margins}/></w:sectPr>"
        )

    def add(self, style: str, inside: str = "", properties: str = "") -> _Paragraph:
        paragraph = _Paragraph(style, inside, properties, on_new_page=self.page_ends)
        self.page_ends = False
        self.paragraphs.append(paragraph)
        return paragraph

    # --- the items

    def item(self, item: Item) -> None:
        if isinstance(item, Piece):
            self.piece(item)
        elif isinstance(item, TitlePage):
            self.add("Title", _run(item.title))
            for style, words in (("Subtitle", item.subtitle), ("Author", item.author)):
                if words.strip():
                    self.add(style, _run(words))
            if item.note.strip():
                self.add("BookNote", _run(item.note), "<w:pageBreakBefore/>")
        elif isinstance(item, PartTitle):
            self.add("PartTitle", _run(item.title))
        elif isinstance(item, Contents):
            self.contents(item)
        elif isinstance(item, Index):
            self.add("Heading1", _run(item.title))
            # A space between two letters, and two columns.
            self.made(
                'INDEX \\h " " \\c "2" \\k ", "',
                [(f"Index{level}", words) for level, words in item.lines],
            )
        elif isinstance(item, PhotoList):
            self.add("Heading1", _run(item.title))
            captions = (_plain(one.caption).strip() for one in self.photos)
            lines = [("TOC1", words) for words in captions if words]
            self.made('TOC \\h \\z \\t "Caption,1"', lines)
        elif isinstance(item, Credits):
            self.credits(item)
        else:
            self.add("Heading1", _run(item.title))
            for entry in item.entries:
                self.add("Bibliography", self.inline(entry))

    def made(self, code: str, lines: list[tuple[str, str]]) -> None:
        """A field that Word fills in, with these lines, by style, until then."""
        start = len(self.paragraphs)
        for style, words in lines or [("BodyText", "")]:
            self.add(style, _run(words))
        opening = _field(code, "").removesuffix(_mark("end"))
        self.paragraphs[start].inside = opening + self.paragraphs[start].inside
        self.paragraphs[-1].inside += _mark("end")

    def contents(self, item: Contents) -> None:
        lines: list[tuple[str, str]] = []
        for other in self.items[self.position + 1 :]:
            if not isinstance(other, Piece):
                lines.append(("TOC1", other.title))
                continue
            number = "" if other.number is None else f"Chapter {other.number}. "
            lines.append(("TOC1", (number + other.title).strip()))
            for block in other.text["content"]:
                if block["type"] == "heading":
                    words = _plain(block.get("content", []))
                    lines.append((f"TOC{block['attrs']['level'] + 1}", words))
        lines = [(style, words) for style, words in lines if words]
        first = self.add("TOCHeading", _run(item.title))
        self.made('TOC \\o "1-3" \\h \\z \\u', lines)
        # Word knows a block like this as the contents, and shows a button to update it.
        first.before = (
            '<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/>'
            "<w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>"
        )
        self.paragraphs[-1].after = "</w:sdtContent></w:sdt>"
        self.add("BodyText")  # carries the end of the section, which the block cannot

    def credits(self, item: Credits) -> None:
        self.add("Heading1", _run(item.title))
        for shown in self.pictures:
            if not shown.credit:
                continue
            if not shown.caption:
                named = _run(shown.description or "Picture")
            else:
                plain = [node for node in shown.caption if node["type"] in ("text", "hardBreak")]
                named = _field(f"REF {self.name(shown)} \\h", self.inline(plain))
            self.add("PictureCredit", named + _run(f" \u2013 {shown.credit}"))

    # --- a piece

    def piece(self, piece: Piece) -> None:
        beside = self.beside(piece)
        title = self.inline(
            [{"type": "text", "text": piece.title}] if piece.title else [],
            beside.inserts.get((-1, None), []),
        )
        if title or piece.number is not None:
            self.add("Heading1", title, self.chapter_number(piece.number))
        start = len(self.paragraphs)
        count = 0
        for block in _in_order(without_private(piece.text)["content"], piece.photos):
            if block["type"] != "photo":
                count = self.block(block, beside, count)
            elif photo := piece.photos.get(block["attrs"]["id"]):
                self.photo(photo)
        for shown in beside.before.get(count, []):
            self.picture(shown)
        if len(self.paragraphs) == start:
            self.add("BodyText")

    def beside(self, piece: Piece) -> _Beside:
        """Gives everything its place. What stands past the end of the text goes to the end."""
        lengths = [_length(textblock) for textblock in _textblocks(piece.text["content"])]
        result = _Beside()
        last = len(lengths) - 1
        footnotes = {
            (number, node["attrs"]["id"])
            for number, block in enumerate(_textblocks(piece.text["content"]))
            for node in block.get("content", [])
            if node["type"] == "footnote"
        }

        def insert(block: int, offset: int, note: str | None, what: str | Picture) -> None:
            if block > last:
                # After a footnote there. A text of scene breaks alone has no block but the title.
                end = lengths[last] if lengths else len(piece.title)
                block, offset, note = last, end + 1, None
            elif note is not None and (block, note) not in footnotes:
                end = lengths[block] if block >= 0 else len(piece.title)
                offset, note = end + 1, None
            result.inserts.setdefault((block, note), []).append((offset, what))

        for mark in piece.index_marks:
            at, bookmark = mark.at, ""
            if isinstance(mark, IndexPassage):
                self.passages += 1
                # Each picture with a caption has two of these numbers.
                number, bookmark = 2 * len(self.captioned) + self.passages, f"_Index{self.passages}"
                opening = f'<w:bookmarkStart w:id="{number}" w:name="{bookmark}"/>'
                insert(at.block, at.offset, at.note, opening)
                insert(mark.end.block, mark.end.offset, None, f'<w:bookmarkEnd w:id="{number}"/>')
            has_pages = mark.entry in self.with_pages
            code = _index_field(mark, has_pages=has_pages, bookmark=bookmark)
            insert(at.block, at.offset, at.note, code)
        for shown in piece.pictures:
            if shown.alone or not 0 <= shown.at.block <= last:
                block = min(max(shown.at.block, 0), last + 1)
                result.before.setdefault(block, []).append(shown)
            else:
                # Footnotes hold no pictures here, so one from a footnote goes into the words.
                offset = shown.at.offset if shown.at.note is None else lengths[shown.at.block]
                insert(shown.at.block, offset, None, shown)
                result.captions.setdefault(shown.at.block, []).append(shown)
        for places in result.inserts.values():
            places.sort(key=lambda place: place[0])
        return result

    def chapter_number(self, number: int | None) -> str:
        if number is None:
            return ""
        if self.chapters is None or self.chapters[1] != number - 1:
            self.chapters = (self.new_list(-1, number), number)
        else:
            self.chapters = (self.chapters[0], number)
        return _numbered(self.chapters[0], 0)

    def new_list(self, level: int, start: int = 1) -> int:
        number = len(self.lists) + templates.BULLETS + 1
        self.lists.append((number, level, start))
        return number

    def block(self, block: Block, beside: _Beside, count: int) -> int:
        """Writes a block that begins at this count of paragraphs, and gives the next count."""
        kind = block["type"]
        if kind == "sceneBreak":
            self.add("SceneBreak", _run(_SCENE_BREAK))
        elif kind == "blockquote":
            for paragraph in block["content"]:
                count = self.textblock(paragraph, "Quote", "", beside, count)
        elif kind in ("bulletList", "orderedList"):
            count = self.items_of(block, 0, beside, count)
        else:
            style = f"Heading{block['attrs']['level'] + 1}" if kind == "heading" else "BodyText"
            count = self.textblock(block, style, "", beside, count)
        return count

    def items_of(self, block: Block, level: int, beside: _Beside, count: int) -> int:
        is_ordered = block["type"] == "orderedList"
        number = self.new_list(level) if is_ordered else templates.BULLETS
        set_in = f'<w:ind w:left="{templates.LIST_INDENT * (level + 2)}"/>'
        for item in block["content"]:
            for position, inside in enumerate(item["content"]):
                if inside["type"] == "paragraph":
                    place = _numbered(number, level) if position == 0 else set_in
                    count = self.textblock(inside, "ListParagraph", place, beside, count, level)
                else:
                    count = self.items_of(inside, level + 1, beside, count)
        return count

    def textblock(
        self,
        block: Block,
        style: str,
        properties: str,
        beside: _Beside,
        count: int,
        level: int = 0,
    ) -> int:
        for shown in beside.before.get(count, []):
            self.picture(shown)
        set_in = {
            "Quote": 2 * templates.QUOTE_INDENT / 20,
            "BodyText": self.layout.first_line,
            "ListParagraph": templates.LIST_INDENT * (level + 2) / 20,
        }
        self.room = self.layout.text_width - set_in.get(style, 0)
        words = self.inline(
            block.get("content", []), beside.inserts.get((count, None), []), (beside.inserts, count)
        )
        # A line with nothing on it is not part of a book. An item keeps its number all the same.
        if words or "<w:numPr>" in properties:
            self.add(style, words, properties)
        for shown in beside.captions.get(count, []):
            self.caption(shown)
        return count + 1

    # --- words

    def inline(
        self,
        nodes: list[Node],
        inserts: Sequence[_Insert] = (),
        notes: tuple[_Inserts, int] | None = None,
    ) -> str:
        """The runs, with what goes in at each offset. `notes` finds what goes into the notes."""
        result = []
        waiting = list(reversed(inserts))
        at = 0
        last = " "  # the character before, and nothing needs a space at the beginning

        def insert() -> None:
            what = waiting.pop()[1]
            result.append(what if isinstance(what, str) else self.drawing(what, self.room))

        def flush(until: int) -> None:
            while waiting and waiting[-1][0] <= until:
                insert()

        for node in nodes:
            flush(at)
            kind = node["type"]
            if kind == "text":
                words = node["text"]
                done = 0
                while waiting and waiting[-1][0] < at + len(words):
                    cut = waiting[-1][0] - at
                    result.append(_run(words[done:cut], node.get("marks", ())))
                    flush(at + cut)
                    done = cut
                result.append(_run(words[done:], node.get("marks", ())))
                at += len(words)
                last = words[-1]
            elif kind == "hardBreak":
                last = " "
                result.append("<w:r><w:br/></w:r>")
                at += 1
            elif kind == "sourceNeeded":
                if self.source_needed:
                    result.append(_run(("" if last.isspace() else " ") + _SOURCE_NEEDED))
            elif kind == "footnote":
                note_id = node["attrs"]["id"]
                places = notes[0].get((notes[1], note_id), []) if notes else []
                result.append(self.footnote(node["attrs"], places))
        while waiting:
            insert()
        return "".join(result)

    def footnote(self, attrs: Node, inserts: Sequence[_Insert]) -> str:
        words = self.notes.get((self.position, attrs["id"]))
        if words is None:
            if any(part["type"] != "words" for part in attrs["parts"]):
                raise ValueError(f"footnote {attrs['id']} cites a source and has no words")
            words = typed_words(attrs["parts"])
        number = len(self.footnotes) + 1
        look = '<w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr>'
        self.footnotes.append(
            f'<w:footnote w:id="{number}"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr>'
            f"<w:r>{look}<w:footnoteRef/></w:r>{_run(' ')}{self.inline(words, inserts)}"
            "</w:p></w:footnote>"
        )
        return f'<w:r>{look}<w:footnoteReference w:id="{number}"/></w:r>'

    # --- pictures

    def picture(self, shown: Picture) -> None:
        keep = "<w:keepNext/>" if shown.caption else ""
        self.add("Picture", self.drawing(shown, self.layout.text_width), keep)
        self.caption(shown)

    def photo(self, shown: Photo) -> None:
        """With its words under it, on the same page."""
        words = _plain(shown.caption).strip()
        credit = shown.credit.strip()
        lines, height = self.under(words, credit)
        room = self.layout.text_height - 2 * _AROUND_PHOTO
        shape = shown.width / shown.height
        most = room if shown.size == "page" else self.layout.text_height * _PHOTO_HEIGHT
        widest = self.layout.text_width / (2 if shown.size == "half" else 1)
        its_height = min(widest / shape, max(min(_LEAST_HEIGHT, widest / shape), most - height))
        fits = its_height + height <= room
        marks = "".join(
            _index_field(mark, has_pages=mark.entry in self.with_pages)
            for mark in shown.index_marks
        )
        close = f'<w:spacing w:after="{round(_ABOVE_WORDS * 20)}"/>' if words or credit else ""
        if shown.file is None:
            sides = ("top", "left", "bottom", "right")
            edges = "".join(f'<w:{side} w:val="single" w:sz="6" w:space="12"/>' for side in sides)
            inside = _run("PHOTO", [{"type": "bold"}]) + "<w:r><w:br/></w:r>"
            inside += _run("This photo could not be read")
            close = f"<w:pBdr>{edges}</w:pBdr>{close}"
        else:
            inside = self.shown(
                shown,
                self.file_of(f"rPhoto{shown.file.stem}", "jpeg", shown.file),
                (its_height * shape, its_height),
                words or "Photo",
            )
        if shown.has_page and len(self.paragraphs) > self.begins:
            self.page_ends = True
        self.add("Photo", marks + inside, close).keep = "<w:keepNext/>" if words or credit else ""
        whole = "<w:keepLines/>" if fits else ""
        side = '<w:jc w:val="left"/>' if lines > _MOST_IN_THE_MIDDLE else ""
        if words:
            self.caption(shown, ('<w:spacing w:after="40"/>' if credit else "") + side)
            self.paragraphs[-1].keep = ("<w:keepNext/>" if credit else "") + whole
        if credit:
            self.add("PhotoCredit", _run(credit), side).keep = whole
        self.page_ends = shown.has_page

    def under(self, words: str, credit: str) -> tuple[int, float]:
        """About how many lines the caption has, and how high it is with the credit."""
        height, lines = 0.0, []
        for said, size in ((words, templates.CAPTION_SIZE), (credit, templates.CREDIT_SIZE)):
            letter = self.layout.size * size
            lines.append(math.ceil(len(said) * letter * _LETTER_WIDTH / self.layout.text_width))
            height += lines[-1] * letter * _LINE_HEIGHT
        return lines[0], height + (_ABOVE_WORDS if words or credit else 0)

    def name(self, shown: Picture | Photo) -> str:
        """The bookmark on its caption."""
        return f"_Picture{self.captioned[id(shown)]}"

    def caption(self, shown: Picture | Photo, properties: str = "") -> None:
        if shown.caption:
            number = self.captioned[id(shown)]
            self.add(
                "Caption",
                f'<w:bookmarkStart w:id="{number}" w:name="{self.name(shown)}"/>'
                f'{self.inline(shown.caption)}<w:bookmarkEnd w:id="{number}"/>',
                properties,
            )

    def drawing(self, shown: Picture, room: float) -> str:
        """A run with the picture, no wider than the room there is and no higher than the page."""
        extension = _EXTENSIONS.get(shown.content_type.lower())
        if extension is None:
            named = f": {shown.description}" if shown.description else ""
            return _run(f"[Picture that Word cannot show{named}]")
        width, height = shown.width, shown.height
        if width <= 0 or height <= 0:
            width, height = _NO_SIZE
        fit = min(
            1,
            max(room, 1) / width,
            self.layout.text_height * _PICTURE_HEIGHT / height,
        )
        key = self.file_of(
            f"rPicture{hashlib.sha256(shown.data).hexdigest()}", extension, shown.data
        )
        return self.shown(shown, key, (width * fit, height * fit), shown.description, shown.crop)

    def file_of(self, key: str, extension: str, data: bytes | Path) -> str:
        """The key again. The same picture is in the file once."""
        self.media.setdefault(key, (f"image{len(self.media) + 1}.{extension}", data))
        return key

    def shown(
        self,
        shown: Picture | Photo,
        key: str,
        extent: tuple[float, float],
        description: str,
        crop: tuple[float, float, float, float] = (0, 0, 0, 0),
    ) -> str:
        # Word keeps bookmarks, so the reader can tell which caption belongs to which picture.
        named = ""
        if shown.caption:
            number = len(self.captioned) + self.captioned[id(shown)]
            named = (
                f'<w:bookmarkStart w:id="{number}" w:name="{self.name(shown)}_shown"/>'
                f'<w:bookmarkEnd w:id="{number}"/>'
            )
        size = 'cx="{}" cy="{}"'.format(*(round(side * _POINT) for side in extent))
        self.drawings += 1
        naming = (
            f'id="{self.drawings}" name="Picture {self.drawings}"'
            f" descr={quoteattr(_clean(description))}"
        )
        edges = "".join(
            f' {side}="{round(part * 100_000)}"'
            for side, part in zip("ltrb", crop, strict=True)
            if part
        )
        return (
            f'{named}<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">'
            f"<wp:extent {size}/>"
            f"<wp:docPr {naming}/><a:graphic>"
            '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
            f"<pic:pic><pic:nvPicPr><pic:cNvPr {naming}/><pic:cNvPicPr/></pic:nvPicPr>"
            f'<pic:blipFill><a:blip r:embed="{key}"/><a:srcRect{edges}/>'
            "<a:stretch><a:fillRect/></a:stretch></pic:blipFill>"
            f'<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext {size}/></a:xfrm>'
            '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>'
            "</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>"
        )


def _in_order(blocks: list[Block], photos: Mapping[str, Photo]) -> list[Block]:
    """A photo with a page of its own comes after the words behind the headings that it follows,
    which would else be alone at the foot of a page."""
    ordered: list[Block] = []
    waiting: list[Block] = []
    for block in blocks:
        shown = photos.get(block["attrs"]["id"]) if block["type"] == "photo" else None
        if (shown and shown.has_page) and (
            waiting or (ordered and ordered[-1]["type"] == "heading")
        ):
            waiting.append(block)
            continue
        ordered.append(block)
        if block["type"] != "heading" and (block["type"] != "paragraph" or block.get("content")):
            ordered += waiting
            waiting = []
    return ordered + waiting


def _numbered(number: int, level: int) -> str:
    return f'<w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="{number}"/></w:numPr>'


def _textblocks(blocks: list[Block]) -> list[Block]:
    return [found for block in blocks for found in textblocks(block)]


def _plain(nodes: list[Node]) -> str:
    return "".join(
        node["text"] if node["type"] == "text" else " "
        for node in nodes
        if node["type"] in ("text", "hardBreak")
    )


def _length(block: Block) -> int:
    return sum(
        len(node["text"]) if node["type"] == "text" else node["type"] == "hardBreak"
        for node in block.get("content", [])
    )
