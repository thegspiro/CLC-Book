"""What guests wrote about the parts they read, and what the author answered.

Where a comment stands is worked out each time from the words it is about, in the copy that readers
get. So nothing here has to change when a part is published again.

A device is known by a cookie of its own, which opens nothing. Only its hash is kept.
"""

import hashlib
import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session, defer

from clcbook.auth.passkeys import clean_label
from clcbook.auth.tokens import hash_token
from clcbook.auth.transactions import changed_rows
from clcbook.errors import ApiError
from clcbook.models import Comment, CommentReply, Share
from clcbook.sharing import store
from clcbook.sharing.places import find, plain, stand, to_units

NAME_LENGTH = 80
SAID_LENGTH = 4000  # of a comment and of a reply
WORDS_LENGTH = 1000
SIDE_LENGTH = 60
MOST_A_DAY = 100  # from one device
# Not dealt with, from all who are in with one password. So whoever sends too many stops only those,
# and the author can end it with a new password.
MOST_WAITING = 2000
_TOKEN_OF = "clc_writer:"


@dataclass(frozen=True)
class About:
    """The words that a comment is about, where the guest saw them. What stood beside them helps to
    find them once, and is not kept: see write()."""

    words: str
    before: str
    after: str
    place: int


@dataclass(frozen=True)
class Placed:
    """A comment with where its words stand now. `place` is None for the whole part, if they are
    gone, and also while the part has no copy to look in. Only the second is `is_gone`."""

    comment: Comment
    place: int | None
    is_gone: bool
    replies: list[CommentReply]


# --- what was typed


def clean_name(name: str) -> str:
    return _clean(name, NAME_LENGTH, "name_missing")


def clean_said(said: str) -> str:
    """It keeps its line breaks, also those that a word processor makes. A tab is a space."""
    said = re.sub("\r\n?|[\v\f]", "\n", said).replace("\t", " ").strip()
    _clean(said.replace("\n", " "), SAID_LENGTH, "comment_missing")
    return said


def _clean(typed: str, most: int, if_empty: str) -> str:
    if not typed.strip():
        raise ApiError(422, if_empty)
    try:
        return clean_label(typed, most)
    except ValueError:
        raise ApiError(422, "invalid_request") from None


# --- where they stand


def _place(comment: Comment, text: str | None) -> tuple[int | None, bool]:
    if comment.place is None or text is None:
        return None, False
    found = find(text, comment.words, comment.before, comment.after, comment.place)
    return found, found is None


def _with_places(db: Session, comments: Sequence[Comment], text: str | None) -> list[Placed]:
    """Of one part, whose text this is."""
    replies = _replies(db, [comment.id for comment in comments])
    return [
        Placed(comment, *_place(comment, text), replies.get(comment.id, [])) for comment in comments
    ]


def _replies(db: Session, comment_ids: list[int]) -> dict[int, list[CommentReply]]:
    found: dict[int, list[CommentReply]] = {}
    asked = select(CommentReply).where(CommentReply.comment_id.in_(comment_ids))
    for reply in db.scalars(asked.order_by(CommentReply.written_at, CommentReply.id)):
        found.setdefault(reply.comment_id, []).append(reply)
    return found


def _text(share: Share) -> str | None:
    return None if share.body is None else plain(share.body["blocks"])


# --- for guests


def of_device(db: Session, share: Share, token: str | None) -> tuple[str, list[Placed]]:
    """The name this device gave last, and what it wrote about this part, the oldest first."""
    if not token:
        return "", []
    own = Comment.writer_hash == hash_token(token)
    newest = select(Comment.name).where(own).order_by(Comment.written_at.desc(), Comment.id.desc())
    asked = select(Comment).where(own, Comment.share_id == share.id)
    comments = db.scalars(asked.order_by(Comment.written_at, Comment.id)).all()
    return db.scalar(newest.limit(1)) or "", _with_places(db, comments, _text(share))


def write(
    db: Session,
    share: Share,
    password_id: int,
    token: str | None,
    key: str,
    name: str,
    said: str,
    about: About | None,
    now: datetime,
) -> tuple[str, Placed]:
    """The token for the device's cookie, and the comment. `about` is None for the whole part.

    The caller holds store.lock(), so that what is sent twice at once is kept once, and must
    commit. `share` was read since. A key that was used for anything else is refused: whoever sent
    that would take these words for kept.
    """
    # A token that nobody gave out is not taken over.
    if not token or not _is_known(db, hash_token(token)):
        token = _token_of(key)
    writer_hash, text = hash_token(token), _text(share)
    words = about.words if about else ""
    comment = _sent_before(db, key, writer_hash)
    if comment is None:
        _check_limits(db, writer_hash, password_id, now)
        before, after, place = _beside(text, about) if about else ("", "", None)
        comment = Comment(
            share_id=share.id,
            part_title=share.title,
            password_id=password_id,
            writer_hash=writer_hash,
            key=key,
            name=name,
            words=words,
            before=before,
            after=after,
            place=place,
            said=said,
            written_at=now,
        )
        db.add(comment)
        db.flush()
        return token, Placed(comment, place, False, [])
    kept = (comment.share_id, comment.name, comment.said, comment.words)
    if kept != (share.id, name, said, words):
        raise _key_used()
    comment.writer_hash = writer_hash  # see _sent_before()
    db.flush()
    return token, _with_places(db, [comment], text)[0]


def _key_used() -> ApiError:
    return ApiError(409, "key_used")


def _token_of(key: str) -> str:
    """For a device that has no token yet. Both answers to a comment that was sent twice then bring
    the same. It is as hard to guess as the key, which has 122 random bits."""
    return hashlib.sha256((_TOKEN_OF + key).encode()).hexdigest()


def _beside(text: str | None, about: About) -> tuple[str, str, int]:
    """What the copy has on each side of the words, and their place. What the guest says of the
    sides can be made up so that every later search takes long. ApiError if the words are gone."""
    found = stand(text or "", about.words, about.before, about.after, about.place)
    if text is None or found is None:
        raise ApiError(409, "words_gone")
    begin, end = found
    before = text[max(begin - SIDE_LENGTH, 0) : begin]
    return before, text[end : end + SIDE_LENGTH], to_units(text, begin)


def _is_known(db: Session, writer_hash: bytes) -> bool:
    asked = select(Comment.id).where(Comment.writer_hash == writer_hash).limit(1)
    return db.scalar(asked) is not None


def _sent_before(db: Session, key: str, writer_hash: bytes) -> Comment | None:
    """The comment with this key. If it is sent again as it was, it is this device's from then on.

    If the answer to its first comment was lost, so was the cookie that came with it. The device
    can get another with the next comment before it sends the first again. Only this browser has
    the key, as no other gets it in an answer.
    """
    is_own = Comment.writer_hash == writer_hash
    asked = select(Comment).where(Comment.key == key).order_by(is_own.desc(), Comment.id)
    return db.scalars(asked.limit(1)).one_or_none()


def _check_limits(db: Session, writer_hash: bytes, password_id: int, now: datetime) -> None:
    count = select(func.count()).select_from(Comment)
    today = count.where(
        Comment.writer_hash == writer_hash, Comment.written_at > now - timedelta(days=1)
    )
    waiting = count.where(Comment.password_id == password_id, Comment.dealt_with_at.is_(None))
    if (db.scalar(today) or 0) >= MOST_A_DAY or (db.scalar(waiting) or 0) >= MOST_WAITING:
        raise ApiError(429, "too_many_comments")


# --- for the author


@dataclass(frozen=True)
class Listed:
    """With the part it is about and the piece that this is in now, as far as they are there."""

    placed: Placed
    share: Share | None
    piece_id: int | None


def every(db: Session, piece_id: int | None = None) -> list[Listed]:
    """In the order of the outline, then of the text, then of time. What is about a whole part is
    before its words, and what stands nowhere in it is after them. With a piece, only what is
    about it or a section in it."""
    comments = db.scalars(select(Comment).order_by(Comment.written_at, Comment.id)).all()
    return _listed(db, comments, piece_id)


def _listed(db: Session, comments: Iterable[Comment], piece_id: int | None) -> list[Listed]:
    by_share: dict[int | None, list[Comment]] = {}
    for comment in comments:
        by_share.setdefault(comment.share_id, []).append(comment)
    # The copies are read one by one, and only those that are needed.
    asked = select(Share).options(defer(Share.body)).where(Share.id.in_(by_share.keys() - {None}))
    result = []
    if shares := db.scalars(asked).all():
        outline = store.read_outline(db)
        for share in outline.in_order(shares):
            its_piece = outline.spot(share).piece_id
            if piece_id is None or its_piece == piece_id:
                placed = _with_places(db, by_share[share.id], _text(share))
                result += [
                    Listed(one, share, its_piece) for one in sorted(placed, key=_order_in_part)
                ]
    if piece_id is None:
        result += [
            Listed(one, None, None) for one in _with_places(db, by_share.get(None, []), None)
        ]
    return result


def _order_in_part(one: Placed) -> tuple[int, int]:
    """Those that are alike stay in the order of time."""
    if one.comment.place is None:
        return 0, 0
    return (2, 0) if one.place is None else (1, one.place)


def waiting(db: Session) -> dict[int | None, int]:
    """How many comments on each part are not dealt with. Parts without any are not in it, and None
    is for all whose part is gone."""
    asked = (
        select(Comment.share_id, func.count())
        .where(Comment.dealt_with_at.is_(None))
        .group_by(Comment.share_id)
    )
    return {share_id: count for share_id, count in db.execute(asked)}


def has_any(db: Session) -> bool:
    return db.scalar(select(Comment.id).limit(1)) is not None


def one(db: Session, comment_id: int) -> Listed:
    """As it is after a change, which the caller must commit."""
    return _listed(db, [_get(db, comment_id)], None)[0]


def _get(db: Session, comment_id: int) -> Comment:
    found = db.get(Comment, comment_id)
    if found is None:
        raise ApiError(404, "not_found")
    return found


def _hold(db: Session, comment_id: int) -> None:
    """Commits first, so that all that is read afterwards is new. Whoever else changes this
    comment then waits."""
    db.commit()
    asked = select(Comment.id).where(Comment.id == comment_id).with_for_update()
    if db.scalar(asked) is None:
        raise ApiError(404, "not_found")


def reply(db: Session, comment_id: int, key: str, said: str, user_id: int, now: datetime) -> None:
    """In the caller's transaction, which must commit, as for all below. The same key again adds
    nothing, and with other words it is refused."""
    _hold(db, comment_id)
    asked = select(CommentReply.said).where(
        CommentReply.comment_id == comment_id, CommentReply.key == key
    )
    kept = db.scalar(asked)
    if kept is None:
        made = CommentReply(
            comment_id=comment_id, key=key, said=said, written_by=user_id, written_at=now
        )
        db.add(made)
        db.flush()
    elif kept != said:
        raise _key_used()


def delete_reply(db: Session, comment_id: int, reply_id: int) -> None:
    _hold(db, comment_id)
    found = db.get(CommentReply, reply_id)
    if found is None or found.comment_id != comment_id:
        raise ApiError(404, "not_found")
    db.delete(found)
    db.flush()


def deal_with(db: Session, comment_id: int, dealt_with: bool, now: datetime) -> None:
    """Said again, it was dealt with when it was said first."""
    _hold(db, comment_id)
    own = update(Comment).where(Comment.id == comment_id)
    if dealt_with:
        changed_rows(db, own.where(Comment.dealt_with_at.is_(None)).values(dealt_with_at=now))
    else:
        changed_rows(db, own.values(dealt_with_at=None))


def delete(db: Session, comment_id: int) -> None:
    """With the replies to it."""
    _hold(db, comment_id)
    db.delete(_get(db, comment_id))
    db.flush()
