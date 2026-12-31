"""The outline and the texts over HTTP. Every answer of the outline is the whole of it as it
now is."""

import unicodedata
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Annotated, Any, Literal, Self

from fastapi import APIRouter, Path, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator
from sqlalchemy.orm import Session

from clcbook.auth.guard import require
from clcbook.auth.passkeys import clean_label
from clcbook.auth.routes import client_ip
from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.models import PieceKind, PieceStatus, Place, Role, User
from clcbook.writing import find, mentions, texts
from clcbook.writing.document import HEADING_NOTE_LENGTH, DocumentError
from clcbook.writing.headings import TITLE_LENGTH
from clcbook.writing.outline import Item, Outline
from clcbook.writing.pieces import Person
from clcbook.writing.view import (
    MOST_FOUND,
    FoundOut,
    MadeOut,
    MarksOut,
    MentionsOut,
    NotesOut,
    OutlineOut,
    TagsOut,
    found_view,
    marks_view,
    mentions_view,
    notes_view,
    outline_view,
    read,
    tags_view,
)

router = APIRouter(prefix="/api/outline")
texts_router = APIRouter(prefix="/api")
Writer = Annotated[User, require(Role.ADMIN, Role.CONTRIBUTOR)]
Admin = Annotated[User, require(Role.ADMIN)]
TextReader = Writer  # who may read a text, and so gets the photos that it shows


def _storable(note: str) -> str:
    """Refuses NUL and half a character, which a text may not hold either."""
    if "\0" in note:
        raise ValueError("not text")
    note.encode()  # its error is a ValueError
    return note


PieceId = Annotated[int, Field(ge=1, lt=2**63)]
HeadingId = Annotated[str, Field(pattern=r"^[a-z0-9]{12}$")]
PathId = Annotated[int, Path(ge=1, lt=2**63)]
Note = Annotated[str, Field(max_length=HEADING_NOTE_LENGTH), AfterValidator(_storable)]
# Where a person can put something. The trash has routes of its own.
Shelf = Literal["front", "body", "back", "loose", "aside"]


class _Request(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")


class ItemBody(_Request):
    piece_id: PieceId
    heading_id: HeadingId | None = None

    def item(self) -> Item:
        return Item(self.piece_id, self.heading_id)


class NewPiece(_Request):
    kind: Literal["part", "chapter", "page"]
    place: Shelf
    title: str
    part_id: PieceId | None = None
    before: PieceId | None = None


class NewSection(_Request):
    piece_id: PieceId
    title: str
    level: Literal[1, 2]
    before: HeadingId | None = None


class ItemChange(_Request):
    item: ItemBody
    title: str | None = None
    status: Literal["not_started", "drafting", "ready", "done"] | None = None
    note: Note | None = None


class Target(_Request):
    place: Shelf | None = None
    part_id: PieceId | None = None
    piece_id: PieceId | None = None
    before: PieceId | HeadingId | None = None

    @model_validator(mode="after")
    def one_place(self) -> Self:
        if self.piece_id is not None and (self.place is not None or self.part_id is not None):
            raise ValueError("in a list or in a piece, not both")
        return self


class Move(_Request):
    item: ItemBody
    to: Target


class Reshape(_Request):
    item: ItemBody
    into: Literal["topic", "section", "chapter", "loose"] | None = None
    combine_with_previous: Literal[True] | None = None
    split_before: HeadingId | None = None

    @model_validator(mode="after")
    def one_thing(self) -> Self:
        if [self.into, self.combine_with_previous, self.split_before].count(None) != 2:
            raise ValueError("one of the three")
        return self


def _one_line(words: str) -> str:
    """Refuses what cannot be in a line of a text, such as a tab or a new line."""
    if any(unicodedata.category(char) in ("Cc", "Cs", "Zl", "Zp") for char in words):
        raise ValueError("not one line of text")
    return words


Sought = Annotated[str, Field(min_length=1, max_length=200), AfterValidator(_one_line)]
NewWords = Annotated[str, Field(max_length=1_000), AfterValidator(_one_line)]


class FindBody(_Request):
    words: Sought
    match_case: bool = False
    whole_words: bool = False

    def query(self) -> find.Query:
        return find.Query(self.words, self.match_case, self.whole_words)


class LookBody(FindBody):
    """With `new`, the answer says of each place what it would become."""

    new: NewWords | None = None


class Chosen(_Request):
    piece_id: PieceId
    state: Annotated[str, Field(max_length=64)]
    numbers: Annotated[
        list[Annotated[int, Field(ge=0, lt=MOST_FOUND)]],
        Field(min_length=1, max_length=MOST_FOUND),
    ]


class ReplaceBody(FindBody):
    new: NewWords
    pieces: Annotated[list[Chosen], Field(min_length=1, max_length=MOST_FOUND)]

    @model_validator(mode="after")
    def each_once(self) -> Self:
        if len({one.piece_id for one in self.pieces}) != len(self.pieces):
            raise ValueError("a piece is named twice")
        return self


class OneItem(_Request):
    item: ItemBody


class OneStep(_Request):
    step_id: PieceId


def _title(title: str) -> str:
    try:
        return clean_label(title, TITLE_LENGTH)
    except ValueError:
        raise ApiError(422, "bad_title") from None


def _changed(
    request: Request, db: Session, user: User, change: Callable[[Outline], None]
) -> OutlineOut:
    outline = Outline(db, user, datetime.now(UTC), client_ip(request))
    try:
        change(outline)
    except DocumentError as error:
        # A heading that is not there, or a text that would not be allowed, such as one too long.
        if error.code == "not_found":
            raise ApiError(404, "not_found") from None
        raise ApiError(409, "not_possible") from None
    view = outline_view(
        db,
        outline.pieces.values(),
        outline.user_id,
        outline.is_admin,
        outline.put_back_in,
    )
    view.tags_left = outline.tags_left
    view.photos_left = outline.photos_left
    if outline.made is not None:
        piece_id, heading_id = outline.made
        view.made = MadeOut(piece_id=piece_id, heading_id=heading_id)
    return view


@router.get("")
def get_outline(request: Request, db: DbSession, user: Writer) -> OutlineOut:
    pieces = read(db, datetime.now(UTC))
    if pieces is None:  # opening the outline to change it empties the trash of what is too old
        return _changed(request, db, user, lambda outline: None)
    return outline_view(db, pieces, user.id, user.role == Role.ADMIN)


@router.get("/marks")
def get_marks(db: DbSession, user: Writer) -> MarksOut:
    """The one answer here that is not the outline. Reviewers and guests never see a mark."""
    return marks_view(db)


@router.post("/pieces")
def add_piece(body: NewPiece, request: Request, db: DbSession, user: Writer) -> OutlineOut:
    title = _title(body.title)
    kind, place = PieceKind(body.kind), Place(body.place)
    return _changed(
        request, db, user, lambda o: o.add_piece(kind, place, title, body.part_id, body.before)
    )


@router.post("/sections")
def add_section(body: NewSection, request: Request, db: DbSession, user: Writer) -> OutlineOut:
    title = _title(body.title)
    return _changed(
        request, db, user, lambda o: o.add_section(body.piece_id, title, body.level, body.before)
    )


@router.patch("/items")
def change_item(body: ItemChange, request: Request, db: DbSession, user: Writer) -> OutlineOut:
    title = None if body.title is None else _title(body.title)
    status = None if body.status is None else PieceStatus(body.status)
    item = body.item.item()
    return _changed(request, db, user, lambda o: o.change_item(item, title, status, body.note))


@router.post("/move")
def move(body: Move, request: Request, db: DbSession, user: Writer) -> OutlineOut:
    to = body.to
    place = None if to.place is None else Place(to.place)
    item = body.item.item()
    return _changed(
        request, db, user, lambda o: o.move(item, place, to.part_id, to.piece_id, to.before)
    )


@router.post("/reshape")
def reshape(body: Reshape, request: Request, db: DbSession, user: Writer) -> OutlineOut:
    item = body.item.item()

    def change(outline: Outline) -> None:
        if body.into is not None:
            outline.reshape(item, body.into)
        elif body.split_before is not None:
            outline.split(item, body.split_before)
        else:
            outline.combine(item)

    return _changed(request, db, user, change)


@router.post("/find")
def find_words(body: LookBody, db: DbSession, user: Writer) -> FoundOut:
    """It changes nothing. It is a POST so that no log has the words, which can be a name."""
    return found_view(db, body.query(), body.new)


@router.post("/replace")
def replace_words(body: ReplaceBody, request: Request, db: DbSession, user: Writer) -> OutlineOut:
    chosen = {one.piece_id: (one.state, one.numbers) for one in body.pieces}
    return _changed(
        request, db, user, lambda outline: outline.replace(body.query(), body.new, chosen)
    )


@router.post("/trash")
def trash(body: OneItem, request: Request, db: DbSession, user: Writer) -> OutlineOut:
    return _changed(request, db, user, lambda o: o.trash(body.item.item()))


@router.post("/put-back")
def put_back(body: OneItem, request: Request, db: DbSession, user: Writer) -> OutlineOut:
    return _changed(request, db, user, lambda o: o.put_back(body.item.item()))


@router.post("/undo")
def undo(body: OneStep, request: Request, db: DbSession, user: Writer) -> OutlineOut:
    return _changed(request, db, user, lambda o: o.undo(body.step_id))


@router.delete("/trash/{piece_id}")
def delete_for_good(piece_id: PathId, request: Request, db: DbSession, user: Writer) -> OutlineOut:
    return _changed(request, db, user, lambda o: o.delete_for_good(piece_id))


# --- texts. All of these are plain functions, which run in a thread: checking and counting the
# longest text takes up to a second, and must not hold up anyone else.


@texts_router.get("/notes")
def get_notes(db: DbSession, user: Writer) -> NotesOut:
    """What the texts cite, and where they still need a source, for those who may see the marks."""
    return notes_view(db)


@texts_router.get("/tags")
def get_tags(db: DbSession, user: Writer) -> TagsOut:
    """Which people, places, and things the texts are tagged with, and where."""
    return tags_view(db)


class MentionsBody(_Request):
    """With a record, only its places. `refused` asks for those that were said no to instead."""

    subject_id: PieceId | None = None
    refused: bool = False


class TagPlace(_Request):
    """As an answer to a search for mentions has it: `start` and `end` as the browser counts."""

    line: Annotated[int, Field(ge=0, lt=2**31)]
    start: Annotated[int, Field(ge=0, lt=2**31)]
    end: Annotated[int, Field(ge=0, lt=2**31)]
    subject_id: PieceId


class PieceTagging(_Request):
    piece_id: PieceId
    state: Annotated[str, Field(max_length=64)]
    places: Annotated[list[TagPlace], Field(min_length=1, max_length=MOST_FOUND)]


class TagBody(_Request):
    pieces: Annotated[list[PieceTagging], Field(min_length=1, max_length=MOST_FOUND)]

    @model_validator(mode="after")
    def each_once(self) -> Self:
        if len({one.piece_id for one in self.pieces}) != len(self.pieces):
            raise ValueError("a piece is named twice")
        return self


class RefusedPlace(_Request):
    key: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
    subject_id: PieceId


class RefuseBody(_Request):
    places: Annotated[list[RefusedPlace], Field(min_length=1, max_length=MOST_FOUND)]

    def each(self) -> list[tuple[int, str]]:
        return [(one.subject_id, one.key) for one in self.places]


@texts_router.post("/mentions/find")
def find_mentions(body: MentionsBody, db: DbSession, user: Writer) -> MentionsOut:
    """It changes nothing. It looks for the names of all records, also when asked about one."""
    return mentions_view(db, _person(user), body.subject_id, body.refused, datetime.now(UTC))


@texts_router.post("/mentions/tag")
def tag_mentions(body: TagBody, request: Request, db: DbSession, user: Writer) -> OutlineOut:
    chosen = {
        one.piece_id: (
            one.state,
            [mentions.Tagging(at.line, at.start, at.end, at.subject_id) for at in one.places],
        )
        for one in body.pieces
    }
    return _changed(request, db, user, lambda outline: outline.tag(chosen))


@texts_router.post("/mentions/refuse", status_code=204)
def refuse_mentions(body: RefuseBody, db: DbSession, user: Writer) -> None:
    try:
        mentions.refuse(db, body.each(), user.id, datetime.now(UTC))
    except KeyError:
        raise ApiError(404, "not_found") from None


@texts_router.post("/mentions/unrefuse", status_code=204)
def unrefuse_mentions(body: RefuseBody, db: DbSession, user: Writer) -> None:
    mentions.take_back(db, body.each())


VERSION_NAME_LENGTH = 120
Token = Annotated[str, Field(max_length=200)]


class OpenBody(_Request):
    device: str
    take: bool


class SaveBody(_Request):
    token: Token
    revision: int
    text: Any


class LeaveBody(_Request):
    token: Token


class KeepBody(_Request):
    """A text that could not be saved, or a name for the present one."""

    text: Any = None
    reason: Literal["unsent"] | None = None
    name: str | None = None
    device: str | None = None

    @model_validator(mode="after")
    def one_thing(self) -> Self:
        given = self.model_fields_set - {"device"}
        if given == {"name"} and self.name is not None:
            return self
        if given == {"text", "reason"} and self.reason is not None:
            return self
        raise ValueError("a text and its reason, or a name")


class NameBody(_Request):
    name: str | None


class RestoreBody(_Request):
    version_id: PieceId
    token: Token | None = None
    take: bool = False
    title: bool = False


def _person(user: User) -> Person:
    return Person(user.id, user.role == Role.ADMIN)


def _version_name(name: str) -> str:
    try:
        return clean_label(name, VERSION_NAME_LENGTH)
    except ValueError:
        raise ApiError(422, "bad_name") from None


@texts_router.get("/pieces/{piece_id}")
def get_piece(piece_id: PathId, db: DbSession, user: TextReader) -> texts.PieceTextOut:
    return texts.read_piece(db, _person(user), piece_id, datetime.now(UTC))


@texts_router.post("/pieces/{piece_id}/editing")
def open_piece(piece_id: PathId, body: OpenBody, db: DbSession, user: Writer) -> texts.OpenedOut:
    now = datetime.now(UTC)
    return texts.open_piece(db, _person(user), piece_id, body.device, body.take, now)


@texts_router.post("/pieces/{piece_id}/editing/leave", status_code=204)
def leave_piece(piece_id: PathId, body: LeaveBody, db: DbSession, user: Writer) -> None:
    texts.leave(db, _person(user), piece_id, body.token, datetime.now(UTC))


@texts_router.put("/pieces/{piece_id}/text")
def save_text(piece_id: PathId, body: SaveBody, db: DbSession, user: Writer) -> texts.SavedOut:
    now = datetime.now(UTC)
    return texts.save(db, _person(user), piece_id, body.token, body.revision, body.text, now)


@texts_router.get("/pieces/{piece_id}/versions")
def list_versions(piece_id: PathId, db: DbSession, user: Writer) -> list[texts.VersionOut]:
    return texts.list_versions(db, piece_id, datetime.now(UTC))


@texts_router.post("/pieces/{piece_id}/versions")
def keep_version(piece_id: PathId, body: KeepBody, db: DbSession, user: Writer) -> texts.KeptOut:
    now, person = datetime.now(UTC), _person(user)
    if body.name is not None:
        name = _version_name(body.name)
        return texts.name_present(db, person, piece_id, name, body.device, now)
    return texts.keep_unsent(db, person, piece_id, body.text, body.device, now)


@texts_router.post("/pieces/{piece_id}/restore")
def restore(piece_id: PathId, body: RestoreBody, db: DbSession, user: Admin) -> texts.RestoredOut:
    return texts.restore(
        db,
        _person(user),
        piece_id,
        body.version_id,
        datetime.now(UTC),
        token=body.token,
        take=body.take,
        with_title=body.title,
    )


@texts_router.get("/versions/{version_id}")
def get_version(version_id: PathId, db: DbSession, user: Writer) -> texts.VersionTextOut:
    return texts.read_version(db, version_id, datetime.now(UTC))


@texts_router.patch("/versions/{version_id}")
def name_version(
    version_id: PathId, body: NameBody, db: DbSession, user: Writer
) -> texts.VersionOut:
    name = None if body.name is None else _version_name(body.name)
    return texts.name_version(db, version_id, name, datetime.now(UTC))


class LoosePieceOut(BaseModel):
    piece_id: int
    outline: OutlineOut


@texts_router.post("/versions/{version_id}/as-loose-piece")
def version_as_loose_piece(
    version_id: PathId, request: Request, db: DbSession, user: Admin
) -> LoosePieceOut:
    made: list[int] = []
    outline = _changed(request, db, user, lambda o: made.append(o.add_from_version(version_id)))
    return LoosePieceOut(piece_id=made[0], outline=outline)
