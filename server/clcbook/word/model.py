"""What a book is on its way in from a Word file, or out to one.

The texts are the ones of clcbook.writing.document. What they have no place for yet stands
beside them, with a Spot that says where.
"""

from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from clcbook.writing.document import Doc, Node


class WordError(Exception):
    """A file that cannot be read. The code is not_word, old_or_locked, damaged, or too_big."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class Spot:
    """A place in the text of a piece. What stood in a caption has the place of its picture.

    The block is a paragraph or heading, counted from 0 as document.textblocks() finds them; -1
    is the title of the piece. The offset counts characters, as Python does. A break counts as
    one, and everything else that is not text as none. With a note, the offset is in the words
    of the footnote with that id, which stands in the block.
    """

    block: int
    offset: int = 0
    note: str | None = None


@dataclass(frozen=True)
class IndexMark:
    """An entry for the index. `see` names another entry to go to in place of a page, or `also`
    beside the pages, as with "See also". One for a passage stands where that begins. Imports from
    before these two were kept have neither. Of one that is `slanted` the page is in italics, which
    only the writer knows."""

    at: Spot
    entry: str
    sub: str = ""
    see: str = ""
    also: bool = False
    is_passage: bool = False
    slanted: bool = False


@dataclass(frozen=True, kw_only=True)
class IndexPassage(IndexMark):
    """One that names all the pages up to another place in the same piece. Only the writer knows
    these: what is read from a file has the place where each begins."""

    end: Spot


@dataclass(frozen=True)
class Link:
    """Words that lead somewhere: to a page or passage of this book, or to an address."""

    at: Spot
    shown: str
    kind: Literal["page", "passage", "web"]
    address: str = ""
    piece: int | None = None  # where a page or passage is, if it was found
    to: Spot | None = None


@dataclass(frozen=True)
class Sign:
    """A ## that became a Come back mark, for its writer to check."""

    at: Spot
    mark_id: str
    was: str  # what stood there, signs included


@dataclass
class Picture:
    """A picture. If it is `alone` it stands before the block of its spot, or after the last.

    The data is the file as it was, uncut. The crop is what to leave off at the left, top,
    right, and bottom, as parts of the whole. Sizes are in points.
    """

    at: Spot
    alone: bool
    data: bytes
    content_type: str
    width: float
    height: float
    description: str = ""  # for those who cannot see it
    original: str = ""  # the path it had on the computer it came from, if Word kept it
    crop: tuple[float, float, float, float] = (0, 0, 0, 0)
    caption: list[Node] = field(default_factory=list)
    credit: str = ""
    # If it is alone, how many blocks of the text are above it, with the breaks, which the spot
    # does not count. None in an import from before this was kept.
    above: int | None = None


@dataclass(frozen=True)
class Photo:
    """A photo of the library, for the writer. Of its width and height only the shape counts."""

    file: Path | None  # a JPEG. Without one there is a box, which says that it could not be read.
    width: float
    height: float
    size: Literal["text", "half", "page"] = "text"
    caption: list[Node] = field(default_factory=list)
    credit: str = ""
    # Who is in it. The photo is their place, and not the spot of the mark.
    index_marks: list[IndexMark] = field(default_factory=list)

    @property
    def has_page(self) -> bool:
        """A box needs none."""
        return self.size == "page" and self.file is not None


@dataclass
class Piece:
    """A chapter, or a page before or after the chapters."""

    place: Literal["front", "body", "back"]
    title: str
    text: Doc
    number: int | None = None  # printed before the title of a chapter
    pictures: list[Picture] = field(default_factory=list)
    index_marks: list[IndexMark] = field(default_factory=list)
    links: list[Link] = field(default_factory=list)
    signs: list[Sign] = field(default_factory=list)
    # By the ids of the blocks in the text that are photos. Only the writer knows these.
    photos: dict[str, Photo] = field(default_factory=dict)


@dataclass(frozen=True)
class Entry:
    """One line of the bibliography, and the heading it stood under."""

    group: str
    content: list[Node]


@dataclass(frozen=True)
class Doubt:
    """Something to check. reader.py lists the kinds."""

    kind: str
    words: str
    piece: int | None = None
    at: Spot | None = None


@dataclass(frozen=True)
class LeftOut:
    """What the book makes for itself, headers and footers included, with the words there."""

    kind: Literal["contents", "index", "credits", "bibliography", "headers"]
    title: str
    words: str


@dataclass
class Book:
    pieces: list[Piece] = field(default_factory=list)
    bibliography: list[Entry] = field(default_factory=list)
    doubts: list[Doubt] = field(default_factory=list)
    left_out: list[LeftOut] = field(default_factory=list)
