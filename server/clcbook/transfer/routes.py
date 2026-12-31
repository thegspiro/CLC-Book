"""Bringing in a Word file over HTTP. Only an admin may."""

import errno
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path as FilePath
from typing import Annotated, Any, Self

from fastapi import APIRouter, Depends, Path, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.auth.routes import client_ip
from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.exports import jobs
from clcbook.models import Import, Piece, Role
from clcbook.subjects.routes import NewSubject
from clcbook.transfer import (
    WORD_IMPORT,
    answers,
    bring_in,
    files,
    index_marks,
    photos,
    saved,
    store,
    view,
)
from clcbook.writing.document import DocumentError
from clcbook.writing.outline import Outline
from clcbook.writing.pieces import Person
from clcbook.writing.routes import Admin, PathId, PieceId
from clcbook.writing.view import OutlineOut, outline_view

router = APIRouter(prefix="/api/imports")

MOST_BYTES = 100_000_000
# Below the limits of nginx and of clcbook/app.py, which stay as they are.
MOST_AT_ONCE = 1_000_000
MOST_ANSWERS = 100
MOST_NAMES = 5000  # of an index, for all of which at once something can be chosen
MOST_PLACES = 100_000  # of one name
MOST_FILES = 20  # pictures that are copied for one request
MOST_PICTURES = 10_000


class NewImport(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    file_name: str
    bytes: Annotated[int, Field(ge=0)]


class BroughtIn(BaseModel):
    id: int
    title: str


class Stayed(BroughtIn):
    in_trash: bool  # somebody had put it there before


class ImportOut(BaseModel):
    """`received` is how many of the bytes are here. The next piece begins there. `stayed` is what
    was left when it was taken out, and is still in the outline: see bring_in.still_there()."""

    id: int
    file_name: str
    bytes: int
    received: int
    state: store.State
    error: str | None
    created_at: datetime
    brought_in_at: datetime | None
    stayed: list[Stayed]


class CurrentOut(BaseModel):
    """In JSON its key is `import`, which Python keeps for itself."""

    found: Annotated[ImportOut | None, Field(serialization_alias="import")]


class ReceivedOut(BaseModel):
    received: int


async def _raw(request: Request) -> bytes:
    """The body as it is. FastAPI would read one that says so as JSON."""
    return await request.body()


Chunk = Annotated[bytes, Depends(_raw)]


def _data_dir(request: Request) -> FilePath:
    found: FilePath = request.app.state.settings.data_dir
    return found


def _view(db: Session, data_dir: FilePath, found: Import) -> ImportOut:
    state, error = store.state_of(db, found)
    is_whole = found.sha256 is not None
    return ImportOut(
        id=found.id,
        file_name=found.file_name,
        bytes=found.bytes,
        received=found.bytes if is_whole else files.received(data_dir, found.id),
        state=state,
        error=error,
        created_at=found.created_at,
        brought_in_at=found.brought_in_at,
        stayed=[Stayed(**piece) for piece in bring_in.still_there(db, found)],
    )


@contextmanager
def _room() -> Iterator[None]:
    try:
        yield
    except OSError as error:
        if error.errno in (errno.ENOSPC, errno.EDQUOT):
            raise ApiError(507, "no_room") from None
        raise


@router.post("", status_code=201)
def add_import(body: NewImport, request: Request, db: DbSession, user: Admin) -> ImportOut:
    if body.bytes > MOST_BYTES:
        raise ApiError(413, "too_big")
    if body.bytes == 0:
        raise ApiError(422, "not_word")
    made = store.add(db, body.file_name, body.bytes, user.id, datetime.now(UTC))
    # No other is being sent now. But one that a restore took out of the database may have left
    # its file.
    files.clear_unfinished(_data_dir(request))
    return _view(db, _data_dir(request), made)


@router.get("/current")
def get_current(request: Request, db: DbSession, user: Admin) -> CurrentOut:
    found = store.current(db)
    return CurrentOut(found=found and _view(db, _data_dir(request), found))


@router.put("/{import_id}/file")
def put_file(
    import_id: PathId,
    at: Annotated[int, Query(ge=0)],
    chunk: Chunk,
    request: Request,
    db: DbSession,
    user: Admin,
    before: Annotated[str | None, Query(pattern=r"^[0-9a-f]{64}$")] = None,
) -> ReceivedOut:
    """A piece of the file. One that was sent before may be sent again.

    With the last one the worker gets its job. If the server stopped just before that, everything
    is here and an empty piece at the end does it.

    `before` goes with the first piece of a file that was chosen again: files.append.
    """
    if len(chunk) > MOST_AT_ONCE:
        raise ApiError(413, "too_large")
    found = store.hold(db, import_id)
    if found.discarded_at is not None:
        raise ApiError(404, "not_found")
    if at + len(chunk) > found.bytes:
        raise ApiError(409, "wrong_place")
    if found.sha256 is not None:
        return ReceivedOut(received=found.bytes)
    data_dir = _data_dir(request)
    with _room():
        received = files.append(data_dir, import_id, at, chunk, before)
        if received == found.bytes:
            # If this is not stored, everything is still here, and the same piece does it again.
            found.sha256 = files.keep(data_dir, import_id)
            found.job_id = jobs.add(db, WORD_IMPORT, user.id, datetime.now(UTC)).id
            db.commit()
            files.drop(data_dir, import_id)
    return ReceivedOut(received=received)


@router.post("/{import_id}/discard", status_code=204)
def discard(import_id: PathId, request: Request, db: DbSession, user: Admin) -> None:
    """Hides it, so that another can be sent. If it is just being read, that comes to nothing."""
    found = store.hold(db, import_id)
    if found.brought_in_at is not None:
        raise ApiError(409, "brought_in")
    found.discarded_at = found.discarded_at or datetime.now(UTC)
    files.drop(_data_dir(request), import_id)


@router.get("/{import_id}/pictures/{n}", response_class=FileResponse)
def get_picture(
    import_id: PathId,
    n: Annotated[int, Path(ge=0)],
    request: Request,
    db: DbSession,
    user: Admin,
) -> FileResponse:
    """Picture `n` of the file, counted from 0 through all the pieces."""
    found = db.scalar(
        select(Import.found).where(Import.id == import_id, Import.discarded_at.is_(None))
    )
    names = saved.picture_names(found) if found is not None else []
    if n >= len(names):
        raise ApiError(404, "not_found")
    content_type = files.shown_type(names[n])
    if content_type is None:
        raise ApiError(404, "cannot_be_shown")
    path = files.picture_path(_data_dir(request), names[n])
    if not path.is_file():
        raise ApiError(404, "file_gone")
    return FileResponse(path, media_type=content_type)


@router.get("/{import_id}/found")
def get_found(import_id: PathId, request: Request, db: DbSession, user: Admin) -> view.FoundOut:
    """What was found, with what was answered so far."""
    found = db.get(Import, import_id)
    if found is None:
        raise ApiError(404, "not_found")
    given = answers.stored(db, import_id)
    return view.found_view(store.read(db, found), given, _data_dir(request))


class NewAnswer(BaseModel):
    """What the value may be is in answers.py. Null takes the answer back."""

    model_config = ConfigDict(strict=True, extra="forbid")

    kind: str
    item: str
    value: Any


class NewAnswers(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    answers: Annotated[list[NewAnswer], Field(max_length=MOST_ANSWERS)]


class AnswersOut(BaseModel):
    answers: list[view.AnswerOut]


@router.put("/{import_id}/answers")
def put_answers(import_id: PathId, body: NewAnswers, db: DbSession, user: Admin) -> AnswersOut:
    """Stores all of these or none. The answer is every one that there is now."""
    given = [(each.kind, each.item, each.value) for each in body.answers]
    now_there = answers.put(db, import_id, given, user.id, datetime.now(UTC))
    return AnswersOut(answers=view.answers_view(now_there))


class BroughtInOut(BaseModel):
    pieces: list[BroughtIn]


@router.post("/{import_id}/bring-in")
def bring_it_in(import_id: PathId, request: Request, db: DbSession, user: Admin) -> BroughtInOut:
    now, ip = datetime.now(UTC), client_ip(request)
    pieces = bring_in.bring_in(db, user, import_id, _data_dir(request), now, ip)
    return BroughtInOut(pieces=[BroughtIn(**piece) for piece in pieces])


class TakenOutOut(BaseModel):
    """The pieces that were left as they are, because they were changed since."""

    stayed: list[Stayed]


@router.post("/{import_id}/take-out")
def take_it_out(import_id: PathId, request: Request, db: DbSession, user: Admin) -> TakenOutOut:
    stayed = bring_in.take_out(db, user, import_id, datetime.now(UTC), client_ip(request))
    return TakenOutOut(stayed=[Stayed(**piece) for piece in stayed])


# --- its pictures as photos

PictureNumber = Annotated[int, Field(ge=0, lt=2**31)]


class SomePictures(BaseModel):
    """By their numbers, counted from 0 through all the pieces."""

    model_config = ConfigDict(strict=True, extra="forbid")

    numbers: Annotated[list[PictureNumber], Field(min_length=1, max_length=MOST_FILES)]


class ChosenPictures(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    numbers: Annotated[list[PictureNumber], Field(min_length=1, max_length=MOST_PICTURES)]


class InLibraryOut(BaseModel):
    photos: dict[int, int]  # the photo of each picture
    without: list[int]


class PutOut(BaseModel):
    """`open` are those whose piece is open for writing, and `without` those with no place. What
    was in the text already is in none of the three."""

    put: list[int]
    open: list[int]
    without: list[int]
    outline: OutlineOut


@router.get("/{import_id}/photos")
def get_photos(
    import_id: PathId, request: Request, db: DbSession, user: Admin
) -> view.WordPhotosOut:
    """Every picture of the file, with where it is or would be in the texts of today."""
    found = db.get(Import, import_id)
    if found is None:
        raise ApiError(404, "not_found")
    pieces = {piece.id: piece for piece in db.scalars(select(Piece))}
    titles = [piece.title for piece in store.read(db, found).book.pieces]
    person = Person(user.id, user.role == Role.ADMIN)
    every = photos.read(db, found, pieces, _data_dir(request))
    return view.photos_view(
        found, every, pieces, titles, _data_dir(request), person, datetime.now(UTC)
    )


@router.post("/{import_id}/photos/library")
def take_into_library(
    import_id: PathId, body: SomePictures, request: Request, db: DbSession, user: Admin
) -> InLibraryOut:
    """Also for a file that is not in the book yet, whose texts then come in with their photos."""
    now, data_dir = datetime.now(UTC), _data_dir(request)
    with _room():
        made, without = photos.add_to_library(db, data_dir, import_id, body.numbers, user.id, now)
    return InLibraryOut(photos=made, without=without)


@router.post("/{import_id}/photos/text")
def put_into_texts(
    import_id: PathId, body: ChosenPictures, request: Request, db: DbSession, user: Admin
) -> PutOut:
    now = datetime.now(UTC)
    outline = Outline(db, user, now, client_ip(request))
    try:
        done = photos.put_into_texts(db, outline, import_id, body.numbers, _data_dir(request), now)
    except DocumentError:
        raise ApiError(409, "not_possible") from None
    shown = outline_view(db, outline.pieces.values(), outline.user_id, outline.is_admin, None)
    return PutOut(**vars(done), outline=shown)


# --- the marks for the index


class InBookOut(BaseModel):
    id: int
    file_name: str


class InBooksOut(BaseModel):
    imports: list[InBookOut]


@router.get("/in-the-book")
def list_in_book(db: DbSession, user: Admin) -> InBooksOut:
    """The files that have something in the outline, the newest first: also one that was taken out
    again, if some of it stayed. What became of that since is not asked."""
    found = db.scalars(
        select(Import)
        .where(Import.pieces.is_not(None), Import.discarded_at.is_(None))
        .order_by(Import.id.desc())
    )
    return InBooksOut(
        imports=[InBookOut(id=one.id, file_name=one.file_name) for one in found if _is_in(one)]
    )


def _is_in(found: Import) -> bool:
    made = found.pieces or {"pieces": []}
    return found.brought_in_at is not None or any(not one["taken_out"] for one in made["pieces"])


@router.get("/{import_id}/index-marks")
def get_index_marks(
    import_id: PathId, request: Request, db: DbSession, user: Admin
) -> view.IndexMarksOut:
    """Every name that was marked for the index, with where its places are today."""
    found = db.get(Import, import_id)
    if found is None:
        raise ApiError(404, "not_found")
    pieces = {piece.id: piece for piece in db.scalars(select(Piece))}
    return view.index_marks_view(
        found,
        index_marks.read(db, found, pieces, _data_dir(request)),
        pieces,
        Person(user.id, user.role == Role.ADMIN),
        datetime.now(UTC),
    )


class NameChoice(BaseModel):
    """What this name becomes: a record that is there, or a new one. With that come the records
    that were offered in its place. `without` are the numbers of places that get no tag."""

    model_config = ConfigDict(strict=True, extra="forbid")

    name: str
    subject_id: PieceId | None = None
    new: NewSubject | None = None
    seen: Annotated[list[PieceId], Field(max_length=MOST_NAMES)] = []
    without: Annotated[list[Annotated[int, Field(ge=0)]], Field(max_length=MOST_PLACES)] = []

    @model_validator(mode="after")
    def one_of_them(self) -> Self:
        if (self.subject_id is None) == (self.new is None):
            raise ValueError("a record or a new one")
        return self

    def chosen(self) -> index_marks.Chosen:
        without = frozenset(self.without)
        if self.new is None:
            return index_marks.Chosen(self.name, self.subject_id, without=without)
        content, seen = self.new.content(), frozenset(self.seen)
        return index_marks.Chosen(self.name, None, self.new.key, content, seen, without)


class NameChoices(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    names: Annotated[list[NameChoice], Field(min_length=1, max_length=MOST_NAMES)]

    @model_validator(mode="after")
    def each_once(self) -> Self:
        if len({one.name for one in self.names}) != len(self.names):
            raise ValueError("a name comes twice")
        return self


class TakenOverOut(BaseModel):
    """How many of each were made. `full` are places that can have no more tags, and `unpointed`
    other names for which a record has no room."""

    records: int
    pointers: int
    unpointed: int
    tags: int
    full: int
    outline: OutlineOut


@router.post("/{import_id}/index-marks")
def take_index_marks_over(
    import_id: PathId, body: NameChoices, request: Request, db: DbSession, user: Admin
) -> TakenOverOut:
    chosen = [one.chosen() for one in body.names]
    now = datetime.now(UTC)
    outline = Outline(db, user, now, client_ip(request))
    try:
        done = index_marks.take_over(db, outline, import_id, chosen, now, _data_dir(request))
    except DocumentError:
        raise ApiError(409, "not_possible") from None
    shown = outline_view(db, outline.pieces.values(), outline.user_id, outline.is_admin, None)
    return TakenOverOut(**asdict(done), outline=shown)
