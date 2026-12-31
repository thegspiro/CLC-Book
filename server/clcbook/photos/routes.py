"""The library of photos over HTTP. Where a text shows one is for the routes of the texts."""

import os
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any, Literal, Self

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator

from clcbook import uploads
from clcbook.auth.guard import require
from clcbook.auth.routes import client_ip
from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.models import Photo, PhotoLook, Role, User
from clcbook.photos import files, folder, other_file, store
from clcbook.photos.kinds import LARGEST, MEDIA_TYPES, extension_of
from clcbook.uploads.store import sent, take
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


class WhichFile(Body):
    """One of the three: a file that was sent, that of another photo, or one that it had before."""

    upload_id: SubjectId | None = None
    photo_id: SubjectId | None = None
    file_id: SubjectId | None = None

    @model_validator(mode="after")
    def _one(self) -> Self:
        if [self.upload_id, self.photo_id, self.file_id].count(None) != 2:
            raise ValueError("one of the three")
        return self


class OtherFile(WhichFile):
    agreed: bool = False  # that the photo that has this file is hidden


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
    file: str  # which file it has now: files.mark()
    updated_at: datetime


class FormerFileOut(BaseModel):
    id: int
    file_name: str
    width: int | None
    height: int | None
    bytes: int
    replaced_at: datetime
    by: str | None
    hidden_photo_id: int | None  # the photo that is put back if this one is used again


class LookOut(BaseModel):
    """A file before a photo gets it. As long as it waits, it is asked for again."""

    id: int
    file: str  # files.mark()
    file_name: str
    state: str
    problem: str | None
    width: int | None
    height: int | None
    hides: int | None  # the photo that has this file, and is hidden if this one gets it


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
        file=files.mark(photo.sha256),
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


@router.get("/{photo_id:int}/files")
def list_former_files(photo_id: PathId, db: DbSession, user: Writer) -> list[FormerFileOut]:
    return [
        FormerFileOut.model_validate({**vars(former), "by": by})
        for former, by in other_file.formers(db, photo_id)
    ]


@router.post("/{photo_id:int}/files/look")
def look_at_file(
    photo_id: PathId, body: WhichFile, request: Request, db: DbSession, user: Writer
) -> LookOut:
    """Nothing changes by it."""
    if body.upload_id is not None:
        file = other_file.File(**vars(sent(db, body.upload_id, user, PURPOSE.name)))
    elif body.photo_id is not None:
        file = other_file.that_of(db, body.photo_id)
    else:
        its = [former for former, _ in other_file.formers(db, photo_id)]
        file = other_file.one_of(body.file_id or 0)(its)
    seen, hides = other_file.about(db, _data_dir(request), photo_id, file, user.id)
    return LookOut(
        **{name: getattr(seen, name) for name in ("id", "state", "problem", "width", "height")},
        **{"file": files.mark(file.sha256), "file_name": file.file_name, "hides": hides},
    )


@router.get("/looks/{look_id:int}/{size}", response_class=FileResponse)
def get_looked_at(
    look_id: PathId, size: files.Size, file: str, request: Request, db: DbSession, user: Writer
) -> Response:
    seen = db.get(PhotoLook, look_id)
    path = None if seen is None else files.copy(_data_dir(request), seen, size)
    # The number can be that of another file by now, as after a restore.
    if seen is None or path is None or files.mark(seen.sha256) != file or not path.is_file():
        raise ApiError(404, "not_found")
    headers = {"Cache-Control": "private, max-age=31536000, immutable"}
    return FileResponse(path, headers=headers, media_type="image/jpeg")


@router.post("/{photo_id:int}/files")
def use_other_file(
    photo_id: PathId, body: OtherFile, request: Request, db: DbSession, user: Writer
) -> PhotoOut:
    if body.file_id is not None:
        wanted = other_file.one_of(body.file_id)
    else:
        if body.upload_id is not None:
            file = other_file.File(**vars(take(db, body.upload_id, user, PURPOSE.name)))
        else:
            file = other_file.that_of(db, body.photo_id or 0)

        def wanted(_: object) -> other_file.File:
            return file

    now, ip = datetime.now(UTC), client_ip(request)
    photo = other_file.use(db, photo_id, wanted, user.id, ip, now, agreed=body.agreed)
    return _view(db, photo)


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
    # The photo can be given another file, and then has another address. Only the one that names the
    # file is kept without asking again.
    is_named = request.query_params.get("file") == files.mark(photo.sha256)
    kept = "max-age=31536000, immutable" if is_named else "no-cache"
    headers = {"Cache-Control": f"private, {kept}", "ETag": _tag(photo)}
    if _tag(photo) in request.headers.get("if-none-match", ""):
        return Response(status_code=304, headers=headers)
    return FileResponse(path, headers=headers, media_type="image/jpeg")


def _tag(photo: Photo) -> str:
    return f'"{photo.sha256.hex()}"'
