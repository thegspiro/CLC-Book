"""Sending large files over HTTP. An upload is there only for whoever began it."""

from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from clcbook.auth.routes import client_ip
from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.models import Upload
from clcbook.uploads import store
from clcbook.writing.routes import PathId, Writer

router = APIRouter(prefix="/api/uploads")

# clcbook/app.py lets no more through, and ops/nginx/site.conf a little more.
MOST_AT_ONCE = 4 * 1024 * 1024


class NewUpload(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    purpose: str
    file_name: Annotated[str, Field(max_length=1000)]
    bytes: Annotated[int, Field(ge=0, lt=2**63)]
    key: Annotated[str, Field(pattern=r"^[a-z0-9]{12}$")]


class UploadOut(BaseModel):
    """`received` is how many of the bytes are here. The next piece begins there."""

    id: int
    received: int
    done: bool


async def _raw(request: Request) -> bytes:
    """The body as it is. FastAPI would read one that says so as JSON."""
    return await request.body()


Chunk = Annotated[bytes, Depends(_raw)]


def _data_dir(request: Request) -> Path:
    found: Path = request.app.state.settings.data_dir
    return found


def _view(request: Request, found: Upload) -> UploadOut:
    received = store.received(_data_dir(request), found)
    return UploadOut(id=found.id, received=received, done=found.done_at is not None)


@router.post("")
def add_upload(body: NewUpload, request: Request, db: DbSession, user: Writer) -> UploadOut:
    found = store.add(
        db,
        _data_dir(request),
        user,
        body.purpose,
        body.file_name,
        body.bytes,
        body.key,
        datetime.now(UTC),
    )
    return _view(request, found)


@router.get("/{upload_id}")
def get_upload(upload_id: PathId, request: Request, db: DbSession, user: Writer) -> UploadOut:
    return _view(request, store.look(db, upload_id, user))


@router.put("/{upload_id}/file")
def put_file(
    upload_id: PathId,
    at: Annotated[int, Query(ge=0)],
    chunk: Chunk,
    request: Request,
    db: DbSession,
    user: Writer,
) -> UploadOut:
    if len(chunk) > MOST_AT_ONCE:
        raise ApiError(413, "too_large")
    found = store.hold(db, upload_id, user)
    now = datetime.now(UTC)
    store.receive(db, _data_dir(request), found, at, chunk, now, client_ip(request))
    return _view(request, found)


@router.delete("/{upload_id}", status_code=204)
def give_up(upload_id: PathId, request: Request, db: DbSession, user: Writer) -> None:
    now = datetime.now(UTC)
    store.give_up(db, _data_dir(request), upload_id, user, now, client_ip(request))
