"""The outline as the screen gets it.

The sections, their words, and the places to come back to are read from the texts each time, so
they cannot disagree with them. A whole answer for 25 chapters of 5,000 words takes about 80 ms.
That is too little to pay for a stored copy, which every save would have to keep right.
"""

from collections.abc import Iterable, Mapping
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.models import Piece, PieceKind, PieceStatus, Place
from clcbook.writing import find, mentions
from clcbook.writing.document import (
    EMPTY,
    MarkPlace,
    On,
    Section,
    cited,
    marks,
    needed,
    photo_blocks,
    photos,
    sections,
    suggestions,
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
from clcbook.writing.pieces import Person, idle_since


class HeadingOut(BaseModel):
    """A section, or a topic: in a section's `topics`, or before the first section."""

    id: str
    level: int
    title: str
    status: PieceStatus
    note: str
    words: int
    come_back: int
    photos: int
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
    photos: int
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
    photos: int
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
    # Only after undoing a step of tags: how many stay, because somebody has changed them since.
    tags_left: int | None = None
    # The same after a step that put the pictures of a Word file into the texts.
    photos_left: int | None = None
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
    """The marks in the order of the text of this revision, and how many suggestions it has."""

    id: int
    revision: int
    marks: list[MarkOut]
    suggestions: int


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


class UsedOut(BaseModel):
    """A place of a photo: `block_id` is its own id, and `section_id` the section or topic it is
    under."""

    piece_id: int
    block_id: str
    section_id: str | None


class MatchOut(BaseModel):
    """`number` counts the matches of the piece. In a paragraph or heading, `block` is which one
    of the text it is, and `start` and `end` are places in its words as the browser counts them.
    `becomes` is null unless new words were asked about. `tags` and `marks` are the ids of those
    that come off if this place is replaced, and every other one with the same id here."""

    number: int
    where: find.Where
    heading_id: str | None
    heading: str | None
    note_id: str | None
    block: int | None
    start: int
    end: int
    before: str
    words: str
    after: str
    becomes: str | None
    tags: list[str]
    marks: list[str]


class PieceFoundOut(BaseModel):
    """`state` goes back with what is to be replaced, so that it is refused if the piece is not
    as it was. `count` is of all its matches, of which some may not be shown."""

    id: int
    kind: PieceKind
    place: Place
    title: str
    chapter: int | None
    state: str
    count: int
    matches: list[MatchOut]


class FoundOut(BaseModel):
    """In the order of the outline. `total` is of all matches, also those that are not shown."""

    total: int
    shown: int
    pieces: list[PieceFoundOut]


class MentionOut(BaseModel):
    """A place that names one of these records. `line`, `start`, and `end` go back with a yes, and
    `key` with a no. In a paragraph or heading, `block` is which one of the text it is. `start`
    and `end` are places in its words as the browser counts them."""

    line: int
    where: find.Where
    heading_id: str | None
    heading: str | None
    note_id: str | None
    block: int | None
    start: int
    end: int
    before: str
    words: str
    after: str
    key: str
    subject_ids: list[int]


class PieceMentionsOut(BaseModel):
    """`state` goes back with a yes. `count` is as in PieceFoundOut."""

    id: int
    place: Place
    title: str
    chapter: int | None
    state: str
    count: int
    mentions: list[MentionOut]


class OpenPieceOut(BaseModel):
    """A piece that is open for writing: by this person in another window if it is `mine`, and
    if not, by somebody else, so that it can have no tag now."""

    id: int
    title: str
    chapter: int | None
    mine: bool


class MentionsOut(BaseModel):
    """In the order of the outline. `total` is of all places, also those that are not shown. For
    one record, `waiting` is how many more of its places are part of a longer name of another one,
    and wait until that is answered. `open` are those of the pieces that are open for writing."""

    total: int
    shown: int
    waiting: int
    pieces: list[PieceMentionsOut]
    open: list[OpenPieceOut]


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
        photos=section.photos,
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
        "photos": sum(1 for _ in photo_blocks(text["content"])),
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
    return _ordered(_outside_trash(db))


def _outside_trash(db: Session) -> list[Piece]:
    return list(db.scalars(select(Piece).where(Piece.place != Place.TRASH)))


def _ordered(pieces: list[Piece]) -> list[Piece]:
    """The chapters and pages among them."""
    body = chapters(pieces)
    before, after = members(pieces, Place.FRONT), members(pieces, Place.BACK)
    loose, aside = members(pieces, Place.LOOSE), members(pieces, Place.ASIDE)
    return [*before, *body, *after, *loose, *aside]


MOST_FOUND = 500


def found_view(db: Session, query: find.Query, new: str | None) -> FoundOut:
    """Every place outside the trash where these words are, or the first so many of them."""
    pieces = _outside_trash(db)
    numbers = {piece.id: n for n, piece in enumerate(chapters(pieces), start=1)}
    ordered: list[Piece] = []
    for place in (Place.FRONT, Place.BODY, Place.BACK, Place.LOOSE, Place.ASIDE):
        for piece in members(pieces, place):
            ordered.append(piece)
            if piece.kind == PieceKind.PART:
                ordered += members(pieces, place, piece.id)
    found: list[PieceFoundOut] = []
    total = shown = 0
    for piece in ordered:
        matches = find.find(query, piece.title, piece.text)
        total += len(matches)
        some = matches[: MOST_FOUND - shown]
        if not some:
            continue
        shown += len(some)
        off = find.comes_off(piece.text, matches, "" if new == "" else "new")
        titles = _titles(piece)
        found.append(
            PieceFoundOut(
                id=piece.id,
                kind=piece.kind,
                place=piece.place,
                title=piece.title,
                chapter=numbers.get(piece.id),
                state=find.state_of(piece.title, piece.revision),
                count=len(matches),
                matches=[_match(n, one, titles, query, new, off[n]) for n, one in enumerate(some)],
            )
        )
    return FoundOut(total=total, shown=shown, pieces=found)


def _titles(piece: Piece) -> dict[str, str]:
    """Those of its sections and topics."""
    return {
        one.id: one.title
        for section in sections(piece.text or EMPTY)
        for one in (section, *section.topics)
    }


def _match(
    number: int,
    match: find.Match,
    titles: dict[str, str],
    query: find.Query,
    new: str | None,
    off: find.ComesOff,
) -> MatchOut:
    line = match.line
    start, end = match.place()
    return MatchOut(
        number=number,
        where=line.where,
        heading_id=line.section_id,
        heading=None if line.section_id is None else titles.get(line.section_id),
        note_id=line.note_id,
        block=line.block,
        start=start,
        end=end,
        before=match.before,
        words=match.words,
        after=match.after,
        becomes=None if new is None else find.becomes(query, match.words, new),
        tags=off.tags,
        marks=off.marks,
    )


def open_view(
    pieces: Iterable[Piece], numbers: Mapping[int, int], person: Person, now: datetime
) -> list[OpenPieceOut]:
    return [
        OpenPieceOut(
            id=piece.id,
            title=piece.title,
            chapter=numbers.get(piece.id),
            mine=piece.editor_id == person.id,
        )
        for piece in pieces
        if idle_since(piece, person, now) is not None
    ]


def mentions_view(
    db: Session, person: Person, subject_id: int | None, refused: bool, now: datetime
) -> MentionsOut:
    """Every place outside the trash that names a record and is still to be answered, or the first
    so many of them, or else those that were said no to. With a record, only its places."""
    names = mentions.names_in_use(db)
    said_no = mentions.refusals(db, names.ends)
    if subject_id is not None:
        subject_id = names.ends.get(subject_id, subject_id)
    pieces = _outside_trash(db)
    numbers = {piece.id: n for n, piece in enumerate(chapters(pieces), start=1)}
    found: list[PieceMentionsOut] = []
    opened: list[Piece] = []
    total = shown = waiting = 0
    for piece in _ordered(pieces):
        every = mentions.look(names, piece.title, piece.text)
        places, later = mentions.to_offer(every, said_no)
        if refused:
            places, later = mentions.refused_only(every, said_no), []
        if subject_id is not None:
            places = [one for one in places if subject_id in one.subject_ids]
            waiting += sum(subject_id in one.subject_ids for one in later)
        total += len(places)
        some = places[: MOST_FOUND - shown]
        if not some:
            continue
        shown += len(some)
        opened.append(piece)
        titles = _titles(piece)
        found.append(
            PieceMentionsOut(
                id=piece.id,
                place=piece.place,
                title=piece.title,
                chapter=numbers.get(piece.id),
                state=find.state_of(piece.title, piece.revision),
                count=len(places),
                mentions=[_mention(one, titles) for one in some],
            )
        )
    return MentionsOut(
        total=total,
        shown=shown,
        waiting=waiting,
        pieces=found,
        open=open_view(opened, numbers, person, now),
    )


def _mention(one: mentions.Mention, titles: dict[str, str]) -> MentionOut:
    line = one.found_in
    start, end = find.Match(line, one.start, one.end).place()
    return MentionOut(
        line=one.line,
        where=line.where,
        heading_id=line.section_id,
        heading=None if line.section_id is None else titles.get(line.section_id),
        note_id=line.note_id,
        block=line.block,
        start=start,
        end=end,
        before=one.before,
        words=one.words,
        after=one.after,
        key=one.key,
        subject_ids=list(one.subject_ids),
    )


def marks_view(db: Session) -> MarksOut:
    """The private marks of all texts, and how many suggestions are in each, so that the browser
    need not read the texts for them."""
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
                suggestions=suggestions(piece.text or EMPTY),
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


def used_view(db: Session) -> dict[int, list[UsedOut]]:
    """Where each photo stands, in the order of the outline, also one that was removed since. Read
    from the texts, as all of these are."""
    found: dict[int, list[UsedOut]] = {}
    for piece in _in_order(db):
        for one in photos(piece.text or EMPTY):
            place = UsedOut(piece_id=piece.id, block_id=one.id, section_id=one.section_id)
            found.setdefault(one.photo_id, []).append(place)
    return found


def read(db: Session, now: datetime) -> list[Piece] | None:
    """All pieces, or None if some have been in the trash too long and are to be removed."""
    pieces = list(db.scalars(select(Piece)))
    return None if any(is_expired(piece, now) for piece in pieces) else pieces
