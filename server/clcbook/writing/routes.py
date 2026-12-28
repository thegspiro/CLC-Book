"""The outline over HTTP. Every answer is the whole outline as it now is."""

from collections.abc import Callable
from datetime import UTC, datetime
from typing import Annotated, Literal, Self

from fastapi import APIRouter, Path, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator
from sqlalchemy.orm import Session

from clcbook.auth.guard import require
from clcbook.auth.passkeys import clean_label
from clcbook.auth.routes import client_ip
from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.models import PieceKind, PieceStatus, Place, Role, User
from clcbook.writing.document import HEADING_NOTE_LENGTH, DocumentError
from clcbook.writing.headings import TITLE_LENGTH
from clcbook.writing.outline import Item, Outline
from clcbook.writing.view import OutlineOut, outline_view, read

router = APIRouter(prefix="/api/outline")
Writer = Annotated[User, require(Role.ADMIN, Role.CONTRIBUTOR)]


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
    return outline_view(
        db,
        outline.pieces.values(),
        outline.user_id,
        outline.is_admin,
        outline.put_back_in,
    )


@router.get("")
def get_outline(request: Request, db: DbSession, user: Writer) -> OutlineOut:
    pieces = read(db, datetime.now(UTC))
    if pieces is None:  # opening the outline to change it empties the trash of what is too old
        return _changed(request, db, user, lambda outline: None)
    return outline_view(db, pieces, user.id, user.role == Role.ADMIN)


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
