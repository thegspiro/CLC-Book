"""What was found in a Word file, as the screen gets it to be checked.

The texts are not in it, only what a person needs to see of them.
"""

from collections import Counter
from collections.abc import Iterator, Mapping
from datetime import datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel

from clcbook.models import Import
from clcbook.models import Piece as InBook
from clcbook.photos.files import mark as file_mark
from clcbook.transfer import files, photos
from clcbook.transfer.answers import Answers
from clcbook.transfer.index_marks import NamesNow, PlaceNow, Why
from clcbook.transfer.photos import PictureNow
from clcbook.transfer.saved import Saved
from clcbook.word.model import Picture, Piece
from clcbook.word.pieces import words_in
from clcbook.writing import find
from clcbook.writing.document import (
    EXCERPT_LENGTH,
    FOOTNOTE_LENGTH,
    PRIVATE_KINDS,
    Node,
    count_words,
    last_sentence,
    notes,
    plain_text,
    suggestions,
    textblocks,
    typed_in,
    without_suggestions,
)
from clcbook.writing.outline import chapters
from clcbook.writing.pieces import Person
from clcbook.writing.view import OpenPieceOut, open_view

SHARP = 300  # dots for each inch, which a printer asks for
_ROUNDED = 0.5  # what Word may have rounded away
_POINTS = 72  # in an inch


class CountsOut(BaseModel):
    footnotes: int
    sources_needed: int  # notes that said only "Verify" or the like
    signs: int
    pictures: int
    suggestions: int  # changes that were tracked in Word, also those in footnotes


class PieceOut(BaseModel):
    """`number` is the one that Word printed before the title. `title` is empty if it has none."""

    index: int
    place: Literal["front", "body", "back"]
    number: int | None
    title: str
    words: int
    counts: CountsOut
    first_words: str


class NoteOut(BaseModel):
    """`number` counts the footnotes of its piece from 1. `before` is the end of the sentence
    before it, or if there is none, the words after it. `content` is what was typed, as text
    nodes without what is suggested. `suggested` is all its words after the suggested changes, or
    null if it has none. `proposal` is {"group", "work", "locator", "left_over"}: see
    matching.py."""

    id: str
    piece: int
    number: int
    before: str
    content: list[Node]
    suggested: str | None
    proposal: dict[str, Any] | None


class SignOut(BaseModel):
    """A ##. `was` is what stood there, signs included."""

    mark_id: str
    piece: int
    before: str
    was: str


class PictureOut(BaseModel):
    """`n` is the one in the address of the picture. `is_sharp` is null if that is not known."""

    n: int
    piece: int
    caption: str
    credit: str
    can_be_shown: bool
    is_sharp: bool | None


class DoubtOut(BaseModel):
    """The kinds are those of word/reader.py, and three that are found here:

    note_in_caption  a footnote or a source needed in a caption, which is in no text
    long_note        a footnote that is longer than a text may hold; the words are its first
    change_in_note   a footnote with suggestions, which go if it is confirmed as a source, as the
                     source prints it then; the words are those after the changes
    """

    kind: str
    words: str
    piece: int | None


class LeftOutOut(BaseModel):
    kind: str
    title: str
    words: str


class KeptOut(BaseModel):
    """What stays beside the import until a text can hold it: how many of each."""

    index_marks: int
    links: int


class AnswerOut(BaseModel):
    kind: str
    item: str
    value: dict[str, Any]


class FoundOut(BaseModel):
    """`works` are those of matching.py: key, source_id, kind, fields, origin, words, sure."""

    pieces: list[PieceOut]
    works: list[dict[str, Any]]
    notes: list[NoteOut]
    signs: list[SignOut]
    pictures: list[PictureOut]
    doubts: list[DoubtOut]
    left_out: list[LeftOutOut]
    kept: KeptOut
    answers: list[AnswerOut]


def answers_view(answers: Answers) -> list[AnswerOut]:
    return [AnswerOut(kind=kind, item=item, value=value) for (kind, item), value in answers.items()]


def found_view(found: Saved, answers: Answers, data_dir: Path) -> FoundOut:
    pieces = found.book.pieces
    before = [_words_before(piece) for piece in pieces]
    doubts = [
        DoubtOut(kind=doubt.kind, words=doubt.words, piece=doubt.piece)
        for doubt in found.book.doubts
    ]
    return FoundOut(
        pieces=[_piece(index, piece) for index, piece in enumerate(pieces)],
        works=found.works,
        notes=list(_notes(found, before)),
        signs=[
            SignOut(
                mark_id=sign.mark_id,
                piece=index,
                before=before[index].get(sign.mark_id, ""),
                was=sign.was,
            )
            for index, piece in enumerate(pieces)
            for sign in piece.signs
        ],
        pictures=list(_pictures(found, data_dir)),
        doubts=doubts + list(_own_doubts(pieces)),
        left_out=[
            LeftOutOut(kind=each.kind, title=each.title, words=each.words)
            for each in found.book.left_out
        ],
        kept=KeptOut(
            index_marks=sum(len(piece.index_marks) for piece in pieces),
            links=sum(len(piece.links) for piece in pieces),
        ),
        answers=answers_view(answers),
    )


def _piece(index: int, piece: Piece) -> PieceOut:
    kinds = Counter(note["type"] for note in notes(piece.text["content"]))
    said = (plain_text(line, " ").strip() for line in _lines(piece))
    return PieceOut(
        index=index,
        place=piece.place,
        number=piece.number,
        title=piece.title,
        words=count_words(piece.text),
        counts=CountsOut(
            footnotes=kinds["footnote"],
            sources_needed=kinds["sourceNeeded"],
            signs=len(piece.signs),
            pictures=len(piece.pictures),
            suggestions=suggestions(piece.text),
        ),
        first_words=next(filter(None, said), "")[:EXCERPT_LENGTH],
    )


def _lines(piece: Piece) -> Iterator[list[Node]]:
    """What is in each paragraph and heading."""
    for block in piece.text["content"]:
        for textblock in textblocks(block):
            yield textblock.get("content", [])


def _words_before(piece: Piece) -> dict[str, str]:
    """The end of the sentence before each footnote and each mark, by its id. If nothing is
    before it in its paragraph, the words after it."""
    result: dict[str, str] = {}
    for line in _lines(piece):
        opening: str | None = None
        before = ""  # enough of the end to tell whether the sentence is longer than is shown
        for node in line:
            for place_id in _places(node):
                if place_id in result:
                    continue
                said = _end_of(last_sentence(before))
                if not said:
                    if opening is None:
                        opening = _beginning_of(plain_text(line, " ").strip())
                    said = opening
                result[place_id] = said
            if node["type"] in ("text", "hardBreak"):
                before = (before + plain_text([node], " "))[-2 * EXCERPT_LENGTH :]
    return result


def _end_of(words: str) -> str:
    """At most as much of the end as an excerpt has, from the beginning of a word."""
    if len(words) <= EXCERPT_LENGTH:
        return words
    end = words[-EXCERPT_LENGTH:]
    if not words[-EXCERPT_LENGTH - 1].isspace():
        end = end.partition(" ")[2].strip() or end  # one long word is cut all the same
    return f"\u2026 {end.strip()}"


def _beginning_of(words: str) -> str:
    if len(words) <= EXCERPT_LENGTH:
        return words
    beginning = words[:EXCERPT_LENGTH]
    if not words[EXCERPT_LENGTH].isspace():
        beginning = beginning.rpartition(" ")[0].strip() or beginning
    return f"{beginning.strip()} \u2026"


def _places(node: Node) -> Iterator[str]:
    if node["type"] in ("footnote", "stop"):
        yield node["attrs"]["id"]
    for mark in node.get("marks", []):
        if mark["type"] in PRIVATE_KINDS:
            yield mark["attrs"]["id"]


def _notes(found: Saved, before: list[dict[str, str]]) -> Iterator[NoteOut]:
    proposals = {proposal["note"]: proposal for proposal in found.proposals}
    for index, piece in enumerate(found.book.pieces):
        typed = (note for note in notes(piece.text["content"]) if note["type"] == "footnote")
        for number, note in enumerate(typed, 1):
            note_id = note["attrs"]["id"]
            proposal = proposals.get(note_id)
            yield NoteOut(
                id=note_id,
                piece=index,
                number=number,
                before=before[index].get(note_id, ""),
                content=[
                    node
                    for part in note["attrs"]["parts"]
                    for node in without_suggestions(part["content"])
                ],
                suggested=_suggested(note),
                proposal=proposal
                and {name: proposal[name] for name in ("group", "work", "locator", "left_over")},
            )


def _suggested(note: Node) -> str | None:
    """The words of a footnote once all that is suggested in it is accepted. None if nothing is."""
    said: list[str] = []
    ids: set[str] = set()
    for node in (node for part in note["attrs"]["parts"] for node in part["content"]):
        marks = node.get("marks", [])
        attrs = next((mark["attrs"] for mark in marks if mark["type"] == "suggestion"), None)
        if attrs is None:
            said.append(node["text"])
        elif attrs["id"] not in ids:
            ids.add(attrs["id"])
            said += [word["text"] for word in attrs["words"]]
    return "".join(said).strip() if ids else None


def _pictures(found: Saved, data_dir: Path) -> Iterator[PictureOut]:
    each = ((index, one) for index, piece in enumerate(found.book.pieces) for one in piece.pictures)
    for n, ((index, picture), name) in enumerate(zip(each, found.pictures, strict=True)):
        yield PictureOut(
            n=n,
            piece=index,
            caption=words_in(picture.caption).strip(),
            credit=picture.credit,
            can_be_shown=files.shown_type(name) is not None,
            is_sharp=_is_sharp(picture, files.pixels(data_dir, name)),
        )


def _is_sharp(picture: Picture, pixels: tuple[int, int] | None) -> bool | None:
    """Whether what is seen of it has enough dots at the size that it has in Word."""
    if pixels is None or picture.width <= 0 or picture.height <= 0:
        return None
    left, top, right, bottom = picture.crop
    across = pixels[0] * (1 - left - right) * _POINTS / picture.width
    down = pixels[1] * (1 - top - bottom) * _POINTS / picture.height
    return min(across, down) >= SHARP - _ROUNDED


def _own_doubts(pieces: list[Piece]) -> Iterator[DoubtOut]:
    for index, piece in enumerate(pieces):
        for picture in piece.pictures:
            for note in notes(picture.caption):
                yield DoubtOut(kind="note_in_caption", words=typed_in(note), piece=index)
        for note in notes(piece.text["content"]):
            if note["type"] != "footnote":
                continue
            if len(words := typed_in(note)) > FOOTNOTE_LENGTH:
                yield DoubtOut(kind="long_note", words=words[:EXCERPT_LENGTH], piece=index)
            if (suggested := _suggested(note)) is not None:
                yield DoubtOut(kind="change_in_note", words=suggested, piece=index)


# --- its pictures as photos


class BookPieceOut(BaseModel):
    """`chapter` is its number, if it is a chapter."""

    id: int
    title: str
    chapter: int | None


class WordPhotoOut(BaseModel):
    """`before` and `after` are words of the lines beside it in Word. `size` is the one that it
    gets in the text. `width` and `height` are the pixels of the file that it has now: of its
    photo, if there is one, which may be a better one. `why` it cannot be put in: photos.py."""

    n: int
    was_in: str
    before: str
    after: str
    caption: str
    credit: str
    can_be_shown: bool  # by a browser, from the file of the import
    is_cropped: bool  # Word showed only a part of it, and the photo is the whole
    size: Literal["half", "text"]
    width: int | None
    height: int | None
    photo_id: int | None
    file: str | None  # which file its photo has: photos/files.py
    piece: BookPieceOut | None
    why: photos.Why | None
    is_there: bool
    was_taken_out: bool


class WordPhotosOut(BaseModel):
    """`open` are those of the pieces that wait for some and are open for writing, and
    `open_with_photos` those that have some in their text, which undoing would take out."""

    id: int
    file_name: str
    pictures: list[WordPhotoOut]
    open: list[OpenPieceOut]
    open_with_photos: list[OpenPieceOut]


def photos_view(
    held: Import,
    every: list[PictureNow],
    pieces: Mapping[int, InBook],
    titles: list[str],
    data_dir: Path,
    person: Person,
    now: datetime,
) -> WordPhotosOut:
    numbers = {piece.id: n for n, piece in enumerate(chapters(pieces.values()), start=1)}

    def shown(one: PictureNow) -> WordPhotoOut:
        photo, piece = one.photo, None if one.piece_id is None else pieces[one.piece_id]
        width, height = files.pixels(data_dir, one.name) or (None, None)
        if photo is not None and (photo.width or photo.sha256.hex() not in one.name):
            width, height = photo.width, photo.height
        return WordPhotoOut(
            **{name: getattr(one, name) for name in ("n", "before", "after", "size", "is_there")},
            was_taken_out=one.was_taken_out,
            was_in=titles[one.index],
            caption=words_in(photos.caption_of(one.picture)).strip(),
            credit=one.picture.credit,
            can_be_shown=files.shown_type(one.name) is not None,
            is_cropped=any(part > 0 for part in one.picture.crop),
            width=width,
            height=height,
            photo_id=photo and photo.id,
            file=photo and file_mark(photo.sha256),
            piece=piece
            and BookPieceOut(id=piece.id, title=piece.title, chapter=numbers.get(piece.id)),
            why=one.why or (photos.cannot_be_one(data_dir, one.name) if photo is None else None),
        )

    def opened(ids: set[int | None]) -> list[OpenPieceOut]:
        those = [piece for piece in pieces.values() if piece.id in ids]
        return open_view(those, numbers, person, now)

    waiting = {one.piece_id for one in every if one.why is None and not one.is_there}
    return WordPhotosOut(
        id=held.id,
        file_name=held.file_name,
        pictures=[shown(one) for one in every],
        open=opened(waiting),
        open_with_photos=opened({one.piece_id for one in every if one.is_there}),
    )


# --- the marks for the index


class MarkedPieceOut(BaseModel):
    """`chapter` is its number, if it is a chapter."""

    id: int
    title: str
    chapter: int | None


class MarkedPlaceOut(BaseModel):
    """`why` it gets no tag is in index_marks.py, and null if it can have one. Then the rest is as
    find.py has it in the text of today, with `start` and `end` as the browser counts them. If not,
    the words are those of the file, and `was_in` is what the chapter was called there. `tagged`
    are the records for which it has a tag with this subheading already, and `differs` those for
    which it has only one with another. `by_word`: the name is not there, so the tag goes on the
    word before the mark. Some that get no tag are found all the same, to be looked at."""

    number: int
    sub: str
    before: str
    words: str
    after: str
    was_in: str
    why: Why | None
    piece: MarkedPieceOut | None
    where: find.Where | None
    heading_id: str | None
    note_id: str | None
    block: int | None
    start: int
    end: int
    by_word: bool
    tagged: list[int]
    differs: list[int]


class MarkedNameOut(BaseModel):
    """`sees` lead to this name with "see". Those that are `lost` had a subheading, and no pointer
    can have one. `also` is what it leads to beside its own places, which is left out. `is_sure`
    tells whether the records have exactly this name. `kin` are others with this last name."""

    name: str
    places: list[MarkedPlaceOut]
    sees: list[str]
    lost: list[str]
    also: list[str]
    subject_ids: list[int]
    is_sure: bool
    kin: list[int]


class IndexMarksOut(BaseModel):
    """`open` are those of the pieces with places that are open for writing. Without
    `tells_passages`, a mark for a passage looks like any other."""

    id: int
    file_name: str
    tells_passages: bool
    names: list[MarkedNameOut]
    open: list[OpenPieceOut]


def index_marks_view(
    held: Import,
    found: NamesNow,
    pieces: Mapping[int, InBook],
    person: Person,
    now: datetime,
) -> IndexMarksOut:
    numbers = {piece.id: n for n, piece in enumerate(chapters(pieces.values()), start=1)}

    def shown(place: PlaceNow) -> MarkedPlaceOut:
        piece = line = None
        start = end = 0
        if place.piece_id is not None and place.spot is not None:
            title = pieces[place.piece_id].title
            number = numbers.get(place.piece_id)
            piece = MarkedPieceOut(id=place.piece_id, title=title, chapter=number)
            line = place.spot.line.line
            start, end = find.Match(line, place.spot.start, place.spot.end).place()
        return MarkedPlaceOut(
            number=place.number,
            sub=place.sub,
            before=place.before,
            words=place.words,
            after=place.after,
            was_in=place.was_in,
            why=place.why,
            piece=piece,
            where=line and line.where,
            heading_id=line and line.section_id,
            note_id=line and line.note_id,
            block=line and line.block,
            start=start,
            end=end,
            by_word=place.by_word,
            tagged=sorted(place.tagged),
            differs=sorted(place.differs),
        )

    names = found.names
    having = {place.piece_id for one in names for place in one.places if place.why is None}
    return IndexMarksOut(
        open=open_view(
            [piece for piece in pieces.values() if piece.id in having], numbers, person, now
        ),
        id=held.id,
        file_name=held.file_name,
        tells_passages=found.tells_passages,
        names=[
            MarkedNameOut(
                name=one.name,
                places=[shown(place) for place in one.places],
                sees=one.sees,
                lost=one.lost,
                also=one.also,
                subject_ids=one.subject_ids,
                is_sure=one.is_sure,
                kin=one.kin,
            )
            for one in names
        ],
    )
