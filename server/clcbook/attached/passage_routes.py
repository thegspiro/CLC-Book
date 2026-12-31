"""The passages of recordings over HTTP. As with the recordings, no reviewer is told of them."""

from datetime import UTC, datetime
from typing import Annotated, Self

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field, model_validator

from clcbook.attached import passages
from clcbook.attached.routes import BodyId, PathId, Writer, _Request
from clcbook.db import DbSession
from clcbook.models import SourcePassage, User

router = APIRouter(prefix="/api/source-passages")
MOST_LETTERS = 20_000  # of a note
Seconds = Annotated[int, Field(ge=0, le=passages.MOST_SECONDS)]


class NewPassage(_Request):
    key: Annotated[str, Field(pattern=r"^[a-z0-9]{12}$")]
    file_id: BodyId
    starts: Seconds
    ends: Seconds
    note_of: BodyId | None = None

    @model_validator(mode="after")
    def _lasts(self) -> Self:
        if self.ends <= self.starts:
            raise ValueError("it ends before it begins")
        return self


class Note(_Request):
    """`before` is the note that the person saw."""

    before: Annotated[str, Field(max_length=MOST_LETTERS)]
    note: Annotated[str, Field(max_length=MOST_LETTERS)]


class PassageOut(BaseModel):
    """`words` were copied at `words_at`. `now` is what the transcript says there today, or null if
    that is the same."""

    id: int
    file_id: int
    starts: int
    ends: int
    words: str
    words_at: datetime
    now: str | None
    note: str
    removed: bool
    can_remove: bool


class PassagesOut(BaseModel):
    passages: list[PassageOut]


def _views(db: DbSession, found: list[SourcePassage], user: User) -> list[PassageOut]:
    return [
        PassageOut(
            id=one.id,
            file_id=one.file_id,
            starts=one.starts,
            ends=one.ends,
            words=one.words,
            words_at=one.words_at,
            now=seen.now,
            note=one.note,
            removed=one.removed_at is not None,
            can_remove=passages.may_remove(one, user),
        )
        for seen in passages.seen(db, found)
        for one in [seen.passage]
    ]


def _view(db: DbSession, one: SourcePassage, user: User) -> PassageOut:
    return _views(db, [one], user)[0]


@router.get("")
def list_passages(
    db: DbSession, user: Writer, source_id: Annotated[int, Query(ge=1, lt=2**63)]
) -> PassagesOut:
    return PassagesOut(passages=_views(db, passages.of_source(db, source_id, user), user))


@router.post("")
def add_passage(body: NewPassage, db: DbSession, user: Writer) -> PassageOut:
    new = passages.New(body.key, body.file_id, body.starts, body.ends, body.note_of)
    return _view(db, passages.add(db, new, user, datetime.now(UTC)), user)


@router.put("/{passage_id}/note")
def put_note(passage_id: PathId, body: Note, db: DbSession, user: Writer) -> PassageOut:
    now = datetime.now(UTC)
    return _view(db, passages.put_note(db, passage_id, body.before, body.note, user, now), user)


@router.post("/{passage_id}/copy-words")
def copy_words(passage_id: PathId, db: DbSession, user: Writer) -> PassageOut:
    return _view(db, passages.copy_words(db, passage_id, datetime.now(UTC)), user)


@router.post("/{passage_id}/remove")
def remove_passage(passage_id: PathId, db: DbSession, user: Writer) -> PassageOut:
    return _view(db, passages.set_removed(db, passage_id, True, user, datetime.now(UTC)), user)


@router.post("/{passage_id}/put-back")
def put_passage_back(passage_id: PathId, db: DbSession, user: Writer) -> PassageOut:
    return _view(db, passages.set_removed(db, passage_id, False, user, datetime.now(UTC)), user)
