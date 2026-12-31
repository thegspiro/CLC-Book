"""The texts and recordings of the sources over HTTP. No reviewer is told that there are any."""

import threading
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path as FilePath
from typing import Annotated, Literal

from fastapi import APIRouter, Path, Query, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field

from clcbook.attached import find, kinds, outside, store
from clcbook.attached.words import ReadingError
from clcbook.auth.guard import require
from clcbook.auth.routes import client_ip
from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.models import Role, SourceFile, SourcePart, User

router = APIRouter(prefix="/api/source-files")
Writer = Annotated[User, require(Role.ADMIN, Role.CONTRIBUTOR)]
Admin = Annotated[User, require(Role.ADMIN)]
PathId = Annotated[int, Path(ge=1, lt=2**63)]
BodyId = Annotated[int, Field(ge=1, lt=2**63)]
Number = Annotated[int, Path(ge=0, lt=2**31)]
MOST_PARTS = 50_000  # as many as a transcript can have
MOST_WORDS = 200  # letters that are looked for
MOST_SENT = 100_000  # letters of one part


class _Request(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")


class NewFile(_Request):
    key: Annotated[str, Field(pattern=r"^[a-z0-9]{12}$")]
    source_id: BodyId
    kind: Literal["text", "recording", "transcript"]
    upload_id: BodyId
    recording_id: BodyId | None = None


class FileChange(_Request):
    """`first_page` is the number printed on the first of its pages."""

    first_page: Annotated[int, Field(ge=-100_000, le=100_000)]
    recording_id: BodyId | None


class Correction(_Request):
    """`before` are the words that the person saw."""

    before: Annotated[str, Field(max_length=MOST_SENT)]
    words: Annotated[str, Field(max_length=MOST_SENT)]


class Sought(_Request):
    words: Annotated[str, Field(max_length=MOST_WORDS)]
    source_id: BodyId | None = None
    file_id: BodyId | None = None


class FileOut(BaseModel):
    """`parts` is how many pages or lines it has, `waiting` how many scanned pages are still to be
    read, and `failed` how many could not be."""

    id: int
    source_id: int
    kind: str
    recording_id: int | None
    file_name: str
    extension: str
    bytes: int
    first_page: int
    has_pages: bool
    is_ready: bool
    error: str | None
    parts: int
    waiting: int
    failed: int
    created_at: datetime
    removed: bool


class FilesOut(BaseModel):
    files: list[FileOut]


class PartOut(BaseModel):
    n: int
    words: str
    was: str | None
    starts_ms: int | None
    ends_ms: int | None
    scan: str | None


class PartsOut(BaseModel):
    parts: list[PartOut]


class MatchOut(BaseModel):
    n: int
    last: int
    start: int
    end: int
    starts_ms: int | None
    ends_ms: int | None
    before: str
    words: str
    after: str


class InFileOut(BaseModel):
    file_id: int
    count: int
    matches: list[MatchOut]


class FoundOut(BaseModel):
    total: int
    files: list[InFileOut]


class Drawing:
    """How many pages are drawn at once. Each takes some hundred megabytes for a moment."""

    MOST = 2
    SECONDS = 20
    # Each holds one of the server's 40 threads while it waits, so there is an end to it.
    MOST_ASKING = 12

    def __init__(self) -> None:
        self._turn = threading.BoundedSemaphore(self.MOST)
        self._asking = threading.BoundedSemaphore(self.MOST_ASKING)

    def draw(self, path: FilePath, n: int, width: int) -> bytes:
        if not self._asking.acquire(blocking=False):
            raise ApiError(503, "busy")
        try:
            if not self._turn.acquire(timeout=self.SECONDS):
                raise ApiError(503, "busy")
            try:
                return outside.draw(path, n, width)
            finally:
                self._turn.release()
        finally:
            self._asking.release()


def _data_dir(request: Request) -> FilePath:
    found: FilePath = request.app.state.settings.data_dir
    return found


def _view(file: SourceFile, state: store.State) -> FileOut:
    return FileOut(
        id=file.id,
        source_id=file.source_id,
        kind=file.kind,
        recording_id=file.recording_id,
        file_name=file.file_name,
        extension=file.extension,
        bytes=file.bytes,
        first_page=file.first_page,
        has_pages=file.has_pages,
        created_at=file.created_at,
        removed=file.removed_at is not None,
        **asdict(state),
    )


def _one(db: DbSession, file: SourceFile) -> FileOut:
    return _view(file, store.states(db, [file])[file.id])


def _part_view(part: SourcePart) -> PartOut:
    return PartOut(
        n=part.n,
        words=part.words,
        was=part.was,
        starts_ms=part.starts_ms,
        ends_ms=part.ends_ms,
        scan=part.scan,
    )


@router.get("")
def list_files(db: DbSession, user: Writer) -> FilesOut:
    """Of all sources. Only an admin is shown those that were removed, and can put them back."""
    files = [file for file in store.every(db) if file.removed_at is None or user.role == Role.ADMIN]
    states = store.states(db, files)
    return FilesOut(files=[_view(file, states[file.id]) for file in files])


@router.post("")
def attach_file(body: NewFile, request: Request, db: DbSession, user: Writer) -> FileOut:
    new = store.New(body.key, body.source_id, body.kind, body.upload_id, body.recording_id)
    return _one(db, store.attach(db, _data_dir(request), new, user, datetime.now(UTC)))


@router.post("/find")
def find_words(body: Sought, db: DbSession, user: Writer) -> FoundOut:
    found = find.find(db, body.words, body.source_id, body.file_id)
    return FoundOut.model_validate(asdict(found))


@router.put("/{file_id}")
def change_file(file_id: PathId, body: FileChange, db: DbSession, user: Writer) -> FileOut:
    return _one(db, store.change(db, file_id, body.first_page, body.recording_id))


@router.post("/{file_id}/remove")
def remove_file(file_id: PathId, request: Request, db: DbSession, user: Admin) -> FileOut:
    now, ip = datetime.now(UTC), client_ip(request)
    return _one(db, store.set_removed(db, file_id, True, user.id, ip, now))


@router.post("/{file_id}/put-back")
def put_file_back(file_id: PathId, request: Request, db: DbSession, user: Admin) -> FileOut:
    now, ip = datetime.now(UTC), client_ip(request)
    return _one(db, store.set_removed(db, file_id, False, user.id, ip, now))


@router.post("/{file_id}/read-again")
def read_file_again(file_id: PathId, db: DbSession, user: Writer) -> FileOut:
    return _one(db, store.read_again(db, file_id, user.id, datetime.now(UTC)))


def _readable(db: DbSession, file_id: int, user: User) -> SourceFile:
    file = store.get(db, file_id)
    if file.removed_at is not None and user.role != Role.ADMIN:
        raise ApiError(404, "not_found")
    return file


@router.get("/{file_id}/file", response_class=FileResponse)
def get_file(
    file_id: PathId, request: Request, db: DbSession, user: Writer, download: bool = False
) -> FileResponse:
    """As it was sent. A player asks for parts of it, which FileResponse answers."""
    file = _readable(db, file_id, user)
    path = store.path_of(_data_dir(request), file)
    if not path.is_file():
        raise ApiError(404, "file_gone")
    is_shown = file.extension in kinds.SHOWN and not download
    return FileResponse(
        path,
        media_type=kinds.MEDIA_TYPES[file.extension],
        filename=file.file_name,
        content_disposition_type="inline" if is_shown else "attachment",
        # A player takes it slowly. nginx would put what waits into its /tmp, which is memory.
        headers={"X-Accel-Buffering": "no"},
    )


@router.get("/{file_id}/pages/{n}", response_class=Response)
def get_page(
    file_id: PathId,
    n: Number,
    request: Request,
    db: DbSession,
    user: Writer,
    width: Annotated[int, Query(ge=200, le=2400)] = 1200,
) -> Response:
    """A picture of the page, counted from 0."""
    file = _readable(db, file_id, user)
    if file.extension != "pdf":
        raise ApiError(404, "not_found")
    path = store.path_of(_data_dir(request), file)
    if not path.is_file():
        raise ApiError(404, "file_gone")
    db.rollback()  # no connection waits for the drawing
    drawing: Drawing = request.app.state.drawing
    try:
        made = drawing.draw(path, n, width)
    except ReadingError as error:
        if error.code == "no_page":
            raise ApiError(404, "not_found") from None
        raise ApiError(500, "cannot_be_drawn") from None
    return Response(made, media_type="image/jpeg")


@router.get("/{file_id}/parts")
def list_parts(
    file_id: PathId,
    db: DbSession,
    user: Writer,
    first: Annotated[int, Query(ge=0, lt=2**31)] = 0,
    count: Annotated[int, Query(ge=1, le=MOST_PARTS)] = MOST_PARTS,
) -> PartsOut:
    _readable(db, file_id, user)
    return PartsOut(parts=[_part_view(part) for part in store.parts(db, file_id, first, count)])


@router.put("/{file_id}/parts/{n}")
def correct_part(
    file_id: PathId, n: Number, body: Correction, db: DbSession, user: Writer
) -> PartOut:
    now = datetime.now(UTC)
    return _part_view(store.correct(db, file_id, n, body.before, body.words, user.id, now))
