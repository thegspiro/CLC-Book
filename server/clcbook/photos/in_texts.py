"""The photos that a text shows. Whoever may read the text gets them through it, and gets nothing
of what is private about them. That is why these are not routes of the library."""

from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel

from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.photos import files, store
from clcbook.photos.routes import copy_of, in_turn
from clcbook.writing import texts
from clcbook.writing.document import photos
from clcbook.writing.routes import PathId, TextReader, Writer
from clcbook.writing.view import UsedOut, used_view

router = APIRouter(prefix="/api")


class ShownOut(BaseModel):
    """What stands under a photo if the text has no caption of its own for it, and its size."""

    photo_id: int
    caption: list[dict[str, Any]]
    credit: str
    width: int | None  # not known until it was read
    height: int | None
    state: str
    removed: bool
    file: str  # which file it has now: files.mark()


@router.get("/photos/used")
def get_used(db: DbSession, user: Writer) -> dict[int, list[UsedOut]]:
    """Where in the book each photo stands."""
    return used_view(db)


@router.get("/pieces/{piece_id}/photos")
def list_shown(piece_id: PathId, db: DbSession, user: TextReader) -> list[ShownOut]:
    """Each once, in the order of the text. One that was never in the library is left out."""
    text = texts.read_text(db, piece_id, datetime.now(UTC))
    ids = list(dict.fromkeys(placed.photo_id for placed in photos(text)))
    found = store.some(db, ids)
    return [
        ShownOut(
            photo_id=photo.id,
            caption=photo.caption,
            credit=photo.credit,
            width=photo.width,
            height=photo.height,
            state=photo.state,
            removed=photo.removed_at is not None,
            file=files.mark(photo.sha256),
        )
        for photo in (found[one] for one in ids if one in found)
    ]


@router.get(
    "/pieces/{piece_id}/photos/{photo_id}/{size}",
    response_class=FileResponse,
    dependencies=[in_turn],
)
def get_shown(
    piece_id: PathId,
    photo_id: PathId,
    size: files.Size,
    request: Request,
    db: DbSession,
    user: TextReader,
) -> Response:
    """For who may read this text, but gets nothing of the library. No screen asks for it yet: it is
    kept for the pages of such readers."""
    text = texts.read_text(db, piece_id, datetime.now(UTC))
    if photo_id not in {placed.photo_id for placed in photos(text)}:
        raise ApiError(404, "not_found")
    photo = store.find(db, photo_id)
    # It was taken away from the readers. Who works on the library still sees it there.
    if photo.removed_at is not None:
        raise ApiError(404, "not_found")
    return copy_of(request, db, photo, size, user.id)
