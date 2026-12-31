"""The library of photos over HTTP. Where a text shows one is for the routes of the texts."""

import os
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from clcbook import uploads
from clcbook.auth.guard import require
from clcbook.auth.routes import client_ip
from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.models import Photo, Role, User
from clcbook.photos import files, folder, store
from clcbook.photos.kinds import LARGEST, MEDIA_TYPES, extension_of
from clcbook.uploads.store import take
from clcbook.writing.routes import PathId, Writer

PURPOSE = uploads.Purpose("photo", LARGEST, extension_of)
uploads.register(PURPOSE)

router = APIRouter(prefix="/api/photos")

# How many pictures are looked up at once. A wall asks for more than a hundred. Each would hold a
# connection to the database and wait for a thread, and each thread would wait for a connection.
AT_ONCE = 4


async def _turn(request: Request) -> AsyncIterator[None]:
    """Not a plain function: that would need one of the threads that it is to keep free."""
    async with request.app.state.photo_turns:
        yield


in_turn = Depends(_turn, scope="function")  # over before the file is sent

Admin = Annotated[User, require(Role.ADMIN)]
SubjectId = Annotated[int, Field(ge=1, lt=2**63)]


class Body(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")


class NewPhoto(Body):
    key: Annotated[str, Field(pattern=r"^[a-z0-9]{12}$")]
    upload_id: Annotated[int, Field(ge=1, lt=2**63)]


class PhotoChange(Body):
    revision: int
    caption: Any
    credit: str
    taken: Any
    place_id: SubjectId | None
    people: list[SubjectId]
    permission: str
    note: str

    def content(self) -> store.Content:
        said = self.model_dump(exclude={"revision"})
        try:
            return store.clean(store.Content(**said))
        except ValueError:
            raise ApiError(422, "bad_photo") from None


class _ContentOut(BaseModel):
    caption: list[dict[str, Any]]
    credit: str
    taken: dict[str, Any] | None
    place_id: int | None
    people: list[int]
    permission: str
    note: str


class PhotoOut(_ContentOut):
    id: int
    revision: int
    file_name: str
    width: int | None  # not known until it was read
    height: int | None
    state: str
    problem: str | None  # why it cannot be shown, or not yet
    removed: bool
    updated_at: datetime


class AddedOut(BaseModel):
    photo: PhotoOut
    was_there: bool


class PhotosOut(BaseModel):
    photos: list[store.Short]


class PhotoVersionOut(_ContentOut):
    revision: int
    created_at: datetime
    by: str | None


class RunOut(BaseModel):
    """The last time that the photos in the folder on the server were taken in, if ever."""

    run: folder.Progress | None


class FolderOut(RunOut):
    folder: str  # as it is called on the server itself
    photos: int
    new: int
    bytes: int  # of those that are new
    needed: int
    free: int
    fits: bool


def _view(db: DbSession, photo: Photo) -> PhotoOut:
    return PhotoOut(
        **vars(store.whole(db, photo).content),
        id=photo.id,
        revision=photo.revision,
        file_name=photo.file_name,
        width=photo.width,
        height=photo.height,
        state=photo.state,
        problem=photo.problem,
        removed=photo.removed_at is not None,
        updated_at=photo.updated_at,
    )


def _data_dir(request: Request) -> Path:
    found: Path = request.app.state.settings.data_dir
    return found


@router.get("")
def list_photos(db: DbSession, user: Writer) -> PhotosOut:
    return PhotosOut(photos=store.every(db))


@router.post("")
def add_photo(body: NewPhoto, db: DbSession, user: Writer) -> AddedOut:
    file = take(db, body.upload_id, user, PURPOSE.name)
    photo, was_there = store.add(db, body.key, file, user.id, datetime.now(UTC))
    return AddedOut(photo=_view(db, photo), was_there=was_there)


@router.get("/folder")
def look_into_folder(request: Request, db: DbSession, user: Admin) -> FolderOut:
    """Looks at every file there, so it is not for asking again and again."""
    data_dir = _data_dir(request)
    # On the server it has another name than in the container. Compose passes that one.
    place = str(Path(os.environ.get("DATA_PATH") or data_dir) / "incoming")
    return FolderOut(run=folder.progress(db), **vars(folder.standing(db, data_dir, place)))


@router.get("/folder/run")
def look_at_run(db: DbSession, user: Admin) -> RunOut:
    return RunOut(run=folder.progress(db))


@router.post("/folder/take-in")
def take_folder_in(db: DbSession, user: Admin) -> RunOut:
    folder.start(db, user.id, datetime.now(UTC))
    return RunOut(run=folder.progress(db))


@router.post("/folder/stop")
def stop_folder(db: DbSession, user: Admin) -> RunOut:
    folder.stop(db, datetime.now(UTC))
    return RunOut(run=folder.progress(db))


# With :int, so that a word such as /used is free for another route.
@router.get("/{photo_id:int}")
def get_photo(photo_id: PathId, db: DbSession, user: Writer) -> PhotoOut:
    return _view(db, store.find(db, photo_id))


@router.put("/{photo_id:int}")
def save_photo(photo_id: PathId, body: PhotoChange, db: DbSession, user: Writer) -> PhotoOut:
    now = datetime.now(UTC)
    return _view(db, store.save(db, photo_id, body.revision, body.content(), user.id, now))


@router.get("/{photo_id:int}/versions")
def list_versions(photo_id: PathId, db: DbSession, user: Writer) -> list[PhotoVersionOut]:
    return [
        PhotoVersionOut(
            **vars(content), revision=version.revision, created_at=version.created_at, by=by
        )
        for version, content, by in store.versions(db, photo_id)
    ]


@router.post("/{photo_id:int}/remove")
def remove_photo(photo_id: PathId, request: Request, db: DbSession, user: Writer) -> PhotoOut:
    now, ip = datetime.now(UTC), client_ip(request)
    return _view(db, store.set_removed(db, photo_id, True, user.id, ip, now))


@router.post("/{photo_id:int}/put-back")
def put_photo_back(photo_id: PathId, request: Request, db: DbSession, user: Writer) -> PhotoOut:
    now, ip = datetime.now(UTC), client_ip(request)
    return _view(db, store.set_removed(db, photo_id, False, user.id, ip, now))


@router.post("/{photo_id:int}/try-again")
def try_photo_again(photo_id: PathId, db: DbSession, user: Writer) -> PhotoOut:
    return _view(db, store.try_again(db, photo_id, user.id, datetime.now(UTC)))


@router.get("/{photo_id:int}/file/{size}", response_class=FileResponse, dependencies=[in_turn])
def get_file(
    photo_id: PathId,
    size: Literal["small", "large", "original"],
    request: Request,
    db: DbSession,
    user: Writer,
) -> Response:
    photo = store.find(db, photo_id)
    if size != "original":
        return copy_of(request, db, photo, size, user.id)
    path = files.original(_data_dir(request), photo)
    if not path.is_file():
        raise ApiError(404, "file_gone")
    # nginx would keep much of it for a slow visitor in its /tmp, which is in memory.
    headers = {"X-Accel-Buffering": "no", "ETag": _tag(photo)}
    name = photo.file_name.rsplit("/", 1)[-1]  # without the folders it was in
    media_type = MEDIA_TYPES[photo.extension]
    return FileResponse(path, headers=headers, media_type=media_type, filename=name)


def copy_of(
    request: Request, db: DbSession, photo: Photo, size: files.Size, user_id: int
) -> Response:
    """The answer with a smaller copy. Whoever calls this has made sure that this person may see
    the photo."""
    path = store.look_for(db, _data_dir(request), photo, size, user_id, datetime.now(UTC))
    if path is None:
        # Not an ApiError, which would undo that it was asked for.
        return JSONResponse({"error": "not_ready"}, status_code=202)
    headers = {"Cache-Control": "private, max-age=31536000, immutable", "ETag": _tag(photo)}
    if _tag(photo) in request.headers.get("if-none-match", ""):
        return Response(status_code=304, headers=headers)
    return FileResponse(path, headers=headers, media_type="image/jpeg")


def _tag(photo: Photo) -> str:
    return f'"{photo.sha256.hex()}"'
