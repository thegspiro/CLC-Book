"""What readers are answered. These routes are open to the internet.

A part is answered from the copy in its row of shares alone. Nothing here may say more: see the
keys in test_reading.py. All that cannot be read is answered alike, so that nobody learns whether
there is, or was, such a part.
"""

import re
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.auth.guard import COOKIE, COOKIE_FLAGS, public
from clcbook.auth.routes import client_ip
from clcbook.auth.sessions import find_session
from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.models import Audience, Share
from clcbook.sharing import passwords, store

router = APIRouter(prefix="/api/read")

GUEST_COOKIE = "__Host-clc_guest"
_NO_BOOK = {"title": "", "author": ""}
# As they are made. Anything else is not sent to MySQL, which cannot compare it with one.
_SLUG = re.compile(r"[A-Za-z0-9_-]{22}")


class EnterBody(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    password: Annotated[str, Field(max_length=200)]


class ReadPart(BaseModel):
    slug: str
    title: str
    audience: Audience


class ShelfOut(BaseModel):
    """`title` and `author` are the book's, or "" if there is nothing to open. `parts` is what this
    reader may open, and `asks` says whether there is a password that works."""

    title: str
    author: str
    parts: list[ReadPart]
    is_guest: bool
    asks: bool


class ReadOut(BaseModel):
    title: str
    blocks: list[dict[str, Any]]
    published_at: datetime | None
    audience: Audience


def _set_cookie(response: Response, token: str) -> None:
    life = int(passwords.COOKIE_LIFE.total_seconds())
    response.set_cookie(GUEST_COOKIE, token, max_age=life, **COOKIE_FLAGS)


def _is_guest(request: Request, response: Response, db: Session) -> bool:
    """Whether they may read what is for guests: with a password, or because they are signed in.
    It may commit, so what was read before is not to be used after it."""
    now = datetime.now(UTC)
    if token := request.cookies.get(GUEST_COOKIE):
        is_in, noted = passwords.is_in(db, token, now)
        if noted:
            _set_cookie(response, token)
        if is_in:
            return True
    # This extends the session, but the cookie of it is not sent from here.
    session = request.cookies.get(COOKIE)
    return bool(session) and find_session(db, session or "", now) is not None


def _book_of(shares: list[Share]) -> dict[str, str]:
    """The title and the author of the book as they were published last, among what this reader
    may open. As they are now, nobody may have looked at them yet."""
    published = [
        (share.published_at, share.id, share.body)
        for share in shares
        if share.published_at is not None and share.body is not None
    ]
    newest = max(published, key=lambda one: one[:2], default=None)
    return _NO_BOOK if newest is None else newest[2].get("book", _NO_BOOK)


@router.get("", dependencies=[public()])
def get_shelf(request: Request, response: Response, db: DbSession) -> ShelfOut:
    is_guest = _is_guest(request, response, db)
    audiences = (Audience.PUBLIC, Audience.GUESTS) if is_guest else (Audience.PUBLIC,)
    shares = store.readable_parts(db, *audiences)
    book = _book_of(shares)
    return ShelfOut(
        title=book["title"],
        author=book["author"],
        parts=[
            ReadPart(slug=share.slug, title=share.title, audience=share.audience)
            for share in shares
        ],
        is_guest=is_guest,
        asks=passwords.works(db),
    )


@router.get("/{slug}", dependencies=[public()])
def get_part(slug: str, request: Request, response: Response, db: DbSession) -> ReadOut:
    share = None
    if _SLUG.fullmatch(slug):
        share = db.scalars(select(Share).where(Share.slug == slug)).one_or_none()
    if share is None or share.body is None or not store.readable(db, share):
        raise ApiError(404, "not_found")
    part = ReadOut(
        title=share.title,
        blocks=share.body["blocks"],
        published_at=share.published_at,
        audience=share.audience,
    )
    if part.audience == Audience.GUESTS and not _is_guest(request, response, db):
        raise ApiError(401, "guest_password")
    return part


async def _turn() -> AsyncIterator[None]:
    """Not a plain function: that would need one of the threads that it is to keep free."""
    with passwords.turn():
        yield


@router.post("/enter", status_code=204, dependencies=[public(), Depends(_turn, scope="function")])
def enter(body: EnterBody, request: Request, response: Response, db: DbSession) -> None:
    """nginx slows down whoever tries many: ops/nginx/site.conf."""
    known, ip = request.cookies.get(GUEST_COOKIE), client_ip(request)
    _set_cookie(response, passwords.enter(db, body.password, known, ip, datetime.now(UTC)))


@router.post("/leave", status_code=204, dependencies=[public()])
def leave(request: Request, response: Response, db: DbSession) -> None:
    if token := request.cookies.get(GUEST_COOKIE):
        passwords.leave(db, token)
    response.delete_cookie(GUEST_COOKIE, **COOKIE_FLAGS)
