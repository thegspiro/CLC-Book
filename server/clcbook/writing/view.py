"""The outline as the screen gets it.

The sections, their words, and the places to come back to are read from the texts each time, so
they cannot disagree with them. A whole answer for 25 chapters of 5,000 words takes about 80 ms.
That is too little to pay for a stored copy, which every save would have to keep right.
"""

from collections.abc import Iterable
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.models import Piece, PieceKind, PieceStatus, Place
from clcbook.writing.document import (
    EMPTY,
    MarkPlace,
    On,
    Section,
    cited,
    marks,
    needed,
    sections,
    tags,
)
from clcbook.writing.hidden import is_hidden
from clcbook.writing.outline import (
    TRASH_LIFE,
    Code,
    chapters,
    is_expired,
    may_undo,
    members,
    newest_step,
)


class HeadingOut(BaseModel):
    """A section, or a topic: in a section's `topics`, or before the first section."""

    id: str
    level: int
    title: str
    status: PieceStatus
    note: str
    words: int
    come_back: int
    topics: list[HeadingOut]


class PieceOut(BaseModel):
    id: int
    kind: Literal[PieceKind.CHAPTER, PieceKind.PAGE]
    title: str
    number: int | None
    status: PieceStatus
    note: str
    words: int
    come_back: int
    revision: int
    updated_at: datetime
    sections: list[HeadingOut]


class PartOut(BaseModel):
    """`words` and `come_back` are those of its chapters together."""

    id: int
    kind: Literal[PieceKind.PART]
    title: str
    status: PieceStatus
    note: str
    words: int
    come_back: int
    chapters: list[PieceOut]


class CameFrom(BaseModel):
    """Where something in the trash was: in a chapter or page (`piece_id`), or in a list
    (`place`, and `part_id`). `title` is the present one of that piece or part, if it is there."""

    piece_id: int | None
    place: Place | None
    part_id: int | None
    title: str | None


class TrashOut(BaseModel):
    id: int
    kind: PieceKind
    title: str
    number: None
    status: PieceStatus
    note: str
    words: int
    come_back: int
    revision: int
    updated_at: datetime
    sections: list[HeadingOut]
    trashed_at: datetime
    removed_at: datetime
    came_from: CameFrom


class Totals(BaseModel):
    """Of the chapters in the body."""

    words: int
    chapters: int
    come_back: int


class StepOut(BaseModel):
    """The newest step, which is the one that can be undone."""

    id: int
    code: Code


class MadeOut(BaseModel):
    piece_id: int
    heading_id: str | None


class OutlineOut(BaseModel):
    front: list[PieceOut]
    body: list[PartOut | PieceOut]
    back: list[PieceOut]
    loose: list[PieceOut]
    aside: list[PieceOut]
    trash: list[TrashOut]
    can_undo: StepOut | None
    totals: Totals
    # Only after a put-back that found the old place gone.
    put_back_in: Literal[Place.LOOSE] | None = None
    # Only after a change that added something, or gave it a new id: the id it has now.
    made: MadeOut | None = None


class MarkOut(BaseModel):
    """`excerpt` is the marked words, a section's title, or for a place the words beside it.
    `heading_id` is the section or topic in which it starts."""

    id: str
    kind: str
    note: str
    excerpt: str
    on: On
    heading_id: str | None


class PieceMarksOut(BaseModel):
    """The marks in the order of the text of this revision."""

    id: int
    revision: int
    marks: list[MarkOut]


class MarksOut(BaseModel):
    """Every chapter and page outside the trash, in the order of the outline."""

    pieces: list[PieceMarksOut]


class CitedOut(BaseModel):
    """`count` is of the footnotes that cite it under this heading, or before the first one."""

    source_id: int
    count: int
    heading_id: str | None


class NeededOut(BaseModel):
    """A place that needs a source. `excerpt` is the end of the sentence before it."""

    id: str
    note: str
    excerpt: str
    heading_id: str | None


class PieceNotesOut(BaseModel):
    """Both in the order of the text of this revision."""

    id: int
    revision: int
    cited: list[CitedOut]
    needed: list[NeededOut]


class NotesOut(BaseModel):
    """Every chapter and page outside the trash, in the order of the outline."""

    pieces: list[PieceNotesOut]


class TagOut(BaseModel):
    """`excerpt` is the tagged words, or for a place without any the words beside it, and
    `section_id` the section or topic in which it starts. `note_id` is of the footnote in whose
    words it stands. `blocks` is how many paragraphs it stands on."""

    id: str
    subject_id: int
    sub: str
    listed: bool
    excerpt: str
    section_id: str | None
    note_id: str | None
    blocks: int


class PieceTagsOut(BaseModel):
    """The tags in the order of the text."""

    piece_id: int
    tags: list[TagOut]


class TagsOut(BaseModel):
    """Every chapter and page outside the trash, in the order of the outline."""

    pieces: list[PieceTagsOut]


def _come_back(found: list[MarkPlace]) -> int:
    return sum(mark.kind == "comeBack" for mark in found)


def _heading(section: Section) -> HeadingOut:
    return HeadingOut(
        id=section.id,
        level=section.level,
        title=section.title,
        status=PieceStatus(section.status),
        note=section.note,
        words=section.words,
        come_back=_come_back(section.marks),
        topics=[_heading(topic) for topic in section.topics],
    )


def _common(piece: Piece) -> dict[str, Any]:
    text = piece.text or EMPTY
    return {
        "id": piece.id,
        "kind": piece.kind,
        "title": piece.title,
        "status": piece.status,
        "note": piece.note,
        "words": piece.words,
        "come_back": _come_back(marks(text)),
        "revision": piece.revision,
        "updated_at": piece.updated_at,
        "sections": [_heading(section) for section in sections(text)],
    }


def outline_view(
    db: Session,
    pieces: Iterable[Piece],
    user_id: int,
    is_admin: bool,
    put_back_in: Literal[Place.LOOSE] | None = None,
) -> OutlineOut:
    every = {piece.id: piece for piece in pieces}
    numbers = {piece.id: n for n, piece in enumerate(chapters(every.values()), start=1)}

    def row(place: Place, part_id: int | None = None) -> list[PieceOut]:
        return [
            PieceOut(number=numbers.get(piece.id), **_common(piece))
            for piece in members(every.values(), place, part_id)
        ]

    body: list[PartOut | PieceOut] = []
    for piece in members(every.values(), Place.BODY):
        if piece.kind != PieceKind.PART:
            body.append(PieceOut(number=numbers[piece.id], **_common(piece)))
            continue
        inside = row(Place.BODY, piece.id)
        body.append(
            PartOut(
                id=piece.id,
                kind=PieceKind.PART,
                title=piece.title,
                status=piece.status,
                note=piece.note,
                words=sum(chapter.words for chapter in inside),
                come_back=sum(chapter.come_back for chapter in inside),
                chapters=inside,
            )
        )

    def trashed(piece: Piece) -> TrashOut:
        assert piece.trashed_at is not None
        origin = piece.came_from or {}
        source = every.get(origin.get("piece_id") or origin.get("part_id") or 0)
        came_from = CameFrom(
            piece_id=origin.get("piece_id"),
            place=origin.get("place"),
            part_id=origin.get("part_id"),
            title=source.title if source and not is_hidden(source) else None,
        )
        return TrashOut(
            number=None,
            trashed_at=piece.trashed_at,
            removed_at=piece.trashed_at + TRASH_LIFE,
            came_from=came_from,
            **_common(piece),
        )

    trash = [trashed(piece) for piece in members(every.values(), Place.TRASH)]
    trash.sort(key=lambda entry: (entry.trashed_at, entry.id), reverse=True)  # newest first
    step = newest_step(db)
    return OutlineOut(
        front=row(Place.FRONT),
        body=body,
        back=row(Place.BACK),
        loose=row(Place.LOOSE),
        aside=row(Place.ASIDE),
        trash=trash,
        can_undo=StepOut.model_validate({"id": step.id, "code": step.label})
        if step and may_undo(step, user_id, is_admin)
        else None,
        totals=Totals(
            words=sum(entry.words for entry in body),
            chapters=len(numbers),
            come_back=sum(entry.come_back for entry in body),
        ),
        put_back_in=put_back_in,
    )


def _in_order(db: Session) -> list[Piece]:
    """Every chapter and page outside the trash, in the order of the outline."""
    pieces = list(db.scalars(select(Piece).where(Piece.place != Place.TRASH)))
    body = chapters(pieces)
    before, after = members(pieces, Place.FRONT), members(pieces, Place.BACK)
    loose, aside = members(pieces, Place.LOOSE), members(pieces, Place.ASIDE)
    return [*before, *body, *after, *loose, *aside]


def marks_view(db: Session) -> MarksOut:
    """The private marks of all texts, so that the browser need not read the texts for them."""
    return MarksOut(
        pieces=[
            PieceMarksOut(
                id=piece.id,
                revision=piece.revision,
                marks=[
                    MarkOut(
                        id=mark.id,
                        kind=mark.kind,
                        note=mark.note,
                        excerpt=mark.excerpt,
                        on=mark.on,
                        heading_id=mark.section_id,
                    )
                    for mark in marks(piece.text or EMPTY)
                ],
            )
            for piece in _in_order(db)
        ]
    )


def notes_view(db: Session) -> NotesOut:
    """Which sources the texts cite, and where one is still needed. It is read from the texts, so
    that nothing can disagree with them."""
    found = []
    for piece in _in_order(db):
        text = piece.text or EMPTY
        found.append(
            PieceNotesOut(
                id=piece.id,
                revision=piece.revision,
                cited=[
                    CitedOut(source_id=one.source_id, count=one.count, heading_id=one.section_id)
                    for one in cited(text)
                ],
                needed=[
                    NeededOut(
                        id=one.id, note=one.note, excerpt=one.excerpt, heading_id=one.section_id
                    )
                    for one in needed(text)
                ],
            )
        )
    return NotesOut(pieces=found)


def tags_view(db: Session) -> TagsOut:
    """The tags of all texts. They name the record that was chosen, also if that was merged into
    another one since."""
    return TagsOut(
        pieces=[
            PieceTagsOut(
                piece_id=piece.id,
                tags=[TagOut(**vars(tag)) for tag in tags(piece.text or EMPTY)],
            )
            for piece in _in_order(db)
        ]
    )


def read(db: Session, now: datetime) -> list[Piece] | None:
    """All pieces, or None if some have been in the trash too long and are to be removed."""
    pieces = list(db.scalars(select(Piece)))
    return None if any(is_expired(piece, now) for piece in pieces) else pieces
