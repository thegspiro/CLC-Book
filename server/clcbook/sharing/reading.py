"""What readers are answered. These routes are open to the internet.

A part is answered from the copy in its row of shares alone. Nothing here may say more: see the
keys in test_reading.py and test_comments.py. All that cannot be read is answered alike, so that
nobody learns whether there is, or was, such a part.

A guest gets the comments of their own device. Nothing says that there are others.
"""

import re
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Annotated, Any, Self

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.auth.guard import COOKIE, COOKIE_FLAGS, public
from clcbook.auth.routes import client_ip
from clcbook.auth.sessions import find_session
from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.models import Audience, Share
from clcbook.sharing import comments, passwords, store
from clcbook.sharing.comments import SIDE_LENGTH, WORDS_LENGTH, About, Placed

router = APIRouter(prefix="/api/read")

GUEST_COOKIE = "__Host-clc_guest"
# Says which comments were written on this device. It opens nothing.
WRITER_COOKIE = "__Host-clc_writer"
_NO_BOOK = {"title": "", "author": ""}
# As they are made. Anything else is not sent to MySQL, which cannot compare it with one.
_SLUG = re.compile(r"[A-Za-z0-9_-]{22}")
_HALF = re.compile("[\ud800-\udfff]")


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


def _whole(text: Any) -> Any:
    """Without half a character, as one is left where a browser cuts an emoji in two."""
    return _HALF.sub("", text) if isinstance(text, str) else text


# What stands on one side of the words.
Side = Annotated[str, BeforeValidator(_whole), Field(max_length=SIDE_LENGTH)]
# As crypto.randomUUID() makes them: version 4, which is random. The token of a device can be made
# of it, so it has to be hard to guess.
Key = Annotated[
    str, Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
]


class CommentBody(BaseModel):
    """`place` is in the units of a browser's string. It is null for a comment on the whole part,
    and then there are no words."""

    model_config = ConfigDict(strict=True, extra="forbid")

    key: Key
    # Generous, as the spaces around them do not count.
    name: Annotated[str, Field(max_length=1000)]
    said: Annotated[str, Field(max_length=10_000)]
    words: Annotated[str, Field(max_length=WORDS_LENGTH)]
    before: Side
    after: Side
    place: Annotated[int, Field(ge=0, lt=2**31)] | None

    @model_validator(mode="after")
    def _is_about_something(self) -> Self:
        if self.place is None:
            if self.words or self.before or self.after:
                raise ValueError("words without a place")
        elif not self.words.strip():
            raise ValueError("a place without words")
        return self

    def about(self) -> About | None:
        if self.place is None:
            return None
        return About(self.words, self.before, self.after, self.place)


class ReadReply(BaseModel):
    """`id` is its key, as a number would tell how many there are."""

    id: str
    said: str
    written_at: datetime


class CommentOut(BaseModel):
    """`id` is its key, as in ReadReply. `place` is null for the whole part, and if the words are
    gone: then `is_gone`."""

    id: str
    place: int | None
    is_gone: bool
    words: str
    name: str
    said: str
    written_at: datetime
    replies: list[ReadReply]


class CommentsOut(BaseModel):
    """`name` is the one that this device gave last, or "". `can_write`: they are in with a guest
    password, and the part is for guests."""

    name: str
    comments: list[CommentOut]
    can_write: bool


def _comment_out(placed: Placed) -> CommentOut:
    one = placed.comment
    return CommentOut(
        id=one.key,
        place=placed.place,
        is_gone=placed.is_gone,
        words=one.words,
        name=one.name,
        said=one.said,
        written_at=one.written_at,
        replies=[
            ReadReply(id=reply.key, said=reply.said, written_at=reply.written_at)
            for reply in placed.replies
        ],
    )


def _set_cookie(response: Response, name: str, token: str) -> None:
    life = int(passwords.COOKIE_LIFE.total_seconds())
    response.set_cookie(name, token, max_age=life, **COOKIE_FLAGS)


def _has_password(request: Request, response: Response, db: Session) -> bool:
    """Whether they are in with a guest password. It may commit, as the two below, so what was
    read before is not to be used after it."""
    token = request.cookies.get(GUEST_COOKIE)
    if not token:
        return False
    is_in, noted = passwords.is_in(db, token, datetime.now(UTC))
    if noted:
        _set_cookie(response, GUEST_COOKIE, token)
    return is_in


def _is_signed_in(request: Request, db: Session) -> bool:
    # This extends the session, but the cookie of it is not sent from here.
    session = request.cookies.get(COOKIE)
    return bool(session) and find_session(db, session or "", datetime.now(UTC)) is not None


def _is_guest(request: Request, response: Response, db: Session) -> bool:
    """Whether they may read what is for guests."""
    return _has_password(request, response, db) or _is_signed_in(request, db)


def _part(slug: str, db: Session) -> Share:
    """A part with a copy, which is not for everybody: see its audience."""
    share = None
    if _SLUG.fullmatch(slug):
        share = db.scalars(select(Share).where(Share.slug == slug)).one_or_none()
    if share is None or share.body is None or not store.readable(db, share):
        raise ApiError(404, "not_found")
    return share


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
    share = _part(slug, db)
    assert share.body is not None
    part = ReadOut(
        title=share.title,
        blocks=share.body["blocks"],
        published_at=share.published_at,
        audience=share.audience,
    )
    if part.audience == Audience.GUESTS and not _is_guest(request, response, db):
        raise ApiError(401, "guest_password")
    return part


def _writes_here(slug: str, request: Request, response: Response, db: Session) -> bool:
    """Whether they can comment on this part: it is for guests, and they are in with a password.
    ApiError if they may not even read it. It may commit."""
    if _part(slug, db).audience != Audience.GUESTS:
        return False
    if _has_password(request, response, db):
        return True
    if not _is_signed_in(request, db):
        raise ApiError(401, "guest_password")
    return False


@router.get("/{slug}/comments", dependencies=[public()])
def get_comments(slug: str, request: Request, response: Response, db: DbSession) -> CommentsOut:
    if not _writes_here(slug, request, response, db):
        return CommentsOut(name="", comments=[], can_write=False)
    share = _part(slug, db)  # as it is after that
    name, found = comments.of_device(db, share, request.cookies.get(WRITER_COOKIE))
    return CommentsOut(name=name, comments=[_comment_out(one) for one in found], can_write=True)


@router.post("/{slug}/comments", dependencies=[public()])
def add_comment(
    slug: str, body: CommentBody, request: Request, response: Response, db: DbSession
) -> CommentOut:
    """nginx slows down whoever sends many: ops/nginx/site.conf."""
    guests_only = ApiError(403, "guests_only")
    if not _writes_here(slug, request, response, db):
        raise guests_only
    name, said = comments.clean_name(body.name), comments.clean_said(body.said)
    store.lock(db)
    share = _part(slug, db)  # it can have been taken down, or published again, until now
    if share.audience != Audience.GUESTS:
        raise guests_only
    now = datetime.now(UTC)
    password_id = passwords.in_with(db, request.cookies.get(GUEST_COOKIE, ""), now)
    if password_id is None:  # canceled until now
        raise ApiError(401, "guest_password")
    token, made = comments.write(
        db,
        share,
        password_id,
        request.cookies.get(WRITER_COOKIE),
        body.key,
        name,
        said,
        body.about(),
        now,
    )
    _set_cookie(response, WRITER_COOKIE, token)
    return _comment_out(made)


async def _turn() -> AsyncIterator[None]:
    """Not a plain function: that would need one of the threads that it is to keep free."""
    with passwords.turn():
        yield


@router.post("/enter", status_code=204, dependencies=[public(), Depends(_turn, scope="function")])
def enter(body: EnterBody, request: Request, response: Response, db: DbSession) -> None:
    """nginx slows down whoever tries many: ops/nginx/site.conf."""
    known, ip = request.cookies.get(GUEST_COOKIE), client_ip(request)
    token = passwords.enter(db, body.password, known, ip, datetime.now(UTC))
    _set_cookie(response, GUEST_COOKIE, token)


@router.post("/leave", status_code=204, dependencies=[public()])
def leave(request: Request, response: Response, db: DbSession) -> None:
    """The next person at this computer gets nothing of theirs, also not what they wrote. The
    author keeps that."""
    if token := request.cookies.get(GUEST_COOKIE):
        passwords.leave(db, token)
    for name in (GUEST_COOKIE, WRITER_COOKIE):
        response.delete_cookie(name, **COOKIE_FLAGS)
