"""The tables. Migrations create them; a test checks that the two agree."""

import builtins
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any, ClassVar

from sqlalchemy import (
    JSON,
    BigInteger,
    Enum,
    ForeignKey,
    Index,
    LargeBinary,
    MetaData,
    String,
    Text,
    TypeDecorator,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects import mysql
from sqlalchemy.engine import Dialect
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

NAMES_NOTE = "Some names in this book have been changed."


class UTCDateTime(TypeDecorator[datetime]):
    """DATETIME(6) holding UTC. Takes and returns only datetimes that carry a time zone."""

    impl = mysql.DATETIME(fsp=6)
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        if value is None:
            return None
        if value.utcoffset() is None:
            raise ValueError("a datetime needs a time zone")
        return value.astimezone(UTC).replace(tzinfo=None)

    def process_result_value(self, value: Any, dialect: Dialect) -> datetime | None:
        return None if value is None else value.replace(tzinfo=UTC)


class Role(StrEnum):
    ADMIN = "admin"
    CONTRIBUTOR = "contributor"
    REVIEWER = "reviewer"


class Purpose(StrEnum):
    REGISTER = "register"
    SIGN_IN = "sign_in"


class PieceKind(StrEnum):
    PART = "part"
    CHAPTER = "chapter"
    PAGE = "page"  # a front, back, or loose piece that is not a chapter


class Place(StrEnum):
    FRONT = "front"
    BODY = "body"
    BACK = "back"
    LOOSE = "loose"
    ASIDE = "aside"
    TRASH = "trash"


class PieceStatus(StrEnum):
    NOT_STARTED = "not_started"
    DRAFTING = "drafting"
    READY = "ready"
    DONE = "done"


class VersionReason(StrEnum):
    WRITING = "writing"
    OUTLINE = "outline"
    RESTORE = "restore"
    UNSENT = "unsent"
    NAMED = "named"


class JobState(StrEnum):
    WAITING = "waiting"
    RUNNING = "running"
    DONE = "done"
    FAILED = "failed"


class PhotoState(StrEnum):
    WAITS = "waits"  # for its smaller copies
    READY = "ready"
    FAULTY = "faulty"  # it cannot be shown, and `problem` says why


class Layout(StrEnum):
    DRAFT = "draft"
    WORD = "word"
    EVERYTHING = "everything"  # one zip file, for admins only
    READING = "reading"  # the PDF with the photos


class Audience(StrEnum):
    """Who may read a part of the book, besides the people with accounts."""

    PRIVATE = "private"  # nobody
    GUESTS = "guests"  # anyone with a guest password
    PUBLIC = "public"


def _values(enum: type[StrEnum]) -> list[str]:
    return [member.value for member in enum]


class Base(DeclarativeBase):
    metadata = MetaData(
        naming_convention={
            "pk": "pk_%(table_name)s",
            "uq": "uq_%(table_name)s_%(column_0_name)s",
            "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
            "ix": "ix_%(table_name)s_%(column_0_name)s",
        }
    )
    type_annotation_map: ClassVar = {datetime: UTCDateTime}


_TABLE = {
    "mysql_engine": "InnoDB",
    "mysql_charset": "utf8mb4",
    "mysql_collate": "utf8mb4_0900_ai_ci",
}


def _user_id(**options: Any) -> Mapped[Any]:
    """A column that goes when its user goes."""
    return mapped_column(BigInteger, ForeignKey("users.id", ondelete="CASCADE"), **options)


def _user_or_null() -> Mapped[Any]:
    """A column that names a user, and is emptied when that user goes."""
    return mapped_column(BigInteger, ForeignKey("users.id", ondelete="SET NULL"))


class User(Base):
    __tablename__ = "users"
    __table_args__ = _TABLE

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    handle: Mapped[bytes] = mapped_column(mysql.BINARY(64), unique=True)
    display_name: Mapped[str] = mapped_column(String(120))
    role: Mapped[Role] = mapped_column(Enum(Role, values_callable=_values))
    created_at: Mapped[datetime]
    disabled_at: Mapped[datetime | None]


class Passkey(Base):
    __tablename__ = "passkeys"
    __table_args__ = _TABLE

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    user_id: Mapped[int] = _user_id(index=True)
    credential_id: Mapped[bytes] = mapped_column(mysql.VARBINARY(1023), unique=True)
    public_key: Mapped[bytes] = mapped_column(LargeBinary)
    sign_count: Mapped[int] = mapped_column(mysql.BIGINT(unsigned=True))
    label: Mapped[str] = mapped_column(String(80))
    transports: Mapped[list[str]] = mapped_column(JSON)
    created_at: Mapped[datetime]
    last_used_at: Mapped[datetime | None]


class Challenge(Base):
    __tablename__ = "challenges"
    __table_args__ = _TABLE

    id: Mapped[bytes] = mapped_column(mysql.BINARY(32), primary_key=True)
    user_id: Mapped[int | None] = _user_id(index=True)
    purpose: Mapped[Purpose] = mapped_column(Enum(Purpose, values_callable=_values))
    challenge: Mapped[bytes] = mapped_column(mysql.BINARY(32))
    expires_at: Mapped[datetime] = mapped_column(index=True)


class LoginSession(Base):
    __tablename__ = "login_sessions"
    __table_args__ = _TABLE

    token_hash: Mapped[bytes] = mapped_column(mysql.BINARY(32), primary_key=True)
    user_id: Mapped[int] = _user_id(index=True)
    created_at: Mapped[datetime]
    last_seen_at: Mapped[datetime]
    expires_at: Mapped[datetime] = mapped_column(index=True)
    user_agent: Mapped[str] = mapped_column(String(255))


class RecoveryCode(Base):
    """At most one per user. It counts only once the user has confirmed saving it."""

    __tablename__ = "recovery_codes"
    __table_args__ = _TABLE

    user_id: Mapped[int] = _user_id(primary_key=True, autoincrement=False)
    code_hash: Mapped[bytes] = mapped_column(mysql.BINARY(32), unique=True)
    created_at: Mapped[datetime]
    confirmed_at: Mapped[datetime | None]


class SetupLink(Base):
    __tablename__ = "setup_links"
    __table_args__ = _TABLE

    token_hash: Mapped[bytes] = mapped_column(mysql.BINARY(32), primary_key=True)
    user_id: Mapped[int] = _user_id(index=True)
    created_at: Mapped[datetime]
    expires_at: Mapped[datetime] = mapped_column(index=True)
    used_at: Mapped[datetime | None]


class AuditEntry(Base):
    """Kept when its user is deleted, with user_id set to null.

    Refusals that name no user are removed after 90 days; the index is for finding them.
    """

    __tablename__ = "audit_log"
    __table_args__ = (Index("ix_audit_log_user_id_at", "user_id", "at"), _TABLE)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    at: Mapped[datetime]
    user_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("users.id", ondelete="SET NULL")
    )
    action: Mapped[str] = mapped_column(String(64))
    ip: Mapped[str | None] = mapped_column(String(45))
    detail: Mapped[dict[str, str] | None] = mapped_column(JSON(none_as_null=True))


class Piece(Base):
    """A part, a chapter, or a page. Its place and position say where it is in the outline."""

    __tablename__ = "pieces"
    __table_args__ = (
        Index("ix_pieces_place_part_id_position", "place", "part_id", "position"),
        _TABLE,
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    kind: Mapped[PieceKind] = mapped_column(Enum(PieceKind, values_callable=_values))
    place: Mapped[Place] = mapped_column(Enum(Place, values_callable=_values))
    # The part it is in. A deleted part leaves its chapters.
    part_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("pieces.id", ondelete="SET NULL")
    )
    position: Mapped[int]
    title: Mapped[str] = mapped_column(String(300))
    status: Mapped[PieceStatus] = mapped_column(
        Enum(PieceStatus, values_callable=_values),
        default=PieceStatus.NOT_STARTED,
        server_default=PieceStatus.NOT_STARTED.value,
    )
    note: Mapped[str] = mapped_column(Text, default="")
    text: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True))  # None: a part
    words: Mapped[int] = mapped_column(default=0, server_default="0")
    revision: Mapped[int] = mapped_column(default=0, server_default="0")
    updated_at: Mapped[datetime]
    updated_by: Mapped[int | None] = _user_or_null()
    # Who has it open for writing: the hash of their token, and where and when.
    editor_hash: Mapped[bytes | None] = mapped_column(mysql.BINARY(32))
    editor_id: Mapped[int | None] = _user_or_null()
    editor_device: Mapped[str | None] = mapped_column(String(80))
    editor_seen_at: Mapped[datetime | None]
    # Whether anything has been saved with that token yet.
    editor_saved: Mapped[bool] = mapped_column(default=False, server_default="0")
    trashed_at: Mapped[datetime | None]
    came_from: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True))


class PieceVersion(Base):
    """An earlier state of a piece's text."""

    __tablename__ = "piece_versions"
    __table_args__ = (
        Index("ix_piece_versions_piece_id_created_at", "piece_id", "created_at"),
        _TABLE,
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    piece_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("pieces.id", ondelete="CASCADE"))
    revision: Mapped[int]
    title: Mapped[str] = mapped_column(String(300))
    text: Mapped[dict[str, Any]] = mapped_column(JSON)
    words: Mapped[int]
    created_at: Mapped[datetime]
    created_by: Mapped[int | None] = _user_or_null()
    reason: Mapped[VersionReason] = mapped_column(Enum(VersionReason, values_callable=_values))
    name: Mapped[str | None] = mapped_column(String(120))
    device: Mapped[str | None] = mapped_column(String(80))  # where it was written, if known


class OutlineStep(Base):
    """One change to the outline, with what undoes it."""

    __tablename__ = "outline_steps"
    __table_args__ = _TABLE

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    at: Mapped[datetime]
    user_id: Mapped[int | None] = _user_or_null()
    label: Mapped[str] = mapped_column(String(200))
    undo: Mapped[dict[str, Any]] = mapped_column(JSON)
    undone_at: Mapped[datetime | None]


class Source(Base):
    """A book, a letter, or anything else that footnotes cite. Nothing deletes one for good."""

    __tablename__ = "sources"
    __table_args__ = _TABLE

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    # Made by the browser with the source, so that a second try to save it makes no second one.
    made_key: Mapped[str] = mapped_column(String(12), unique=True)
    kind: Mapped[str] = mapped_column(String(20))
    fields: Mapped[dict[str, Any]] = mapped_column(JSON)
    # The longest note takes 80,000 bytes, and a Text holds 65,535.
    note: Mapped[str] = mapped_column(mysql.MEDIUMTEXT)
    always_listed: Mapped[bool]
    revision: Mapped[int]
    created_at: Mapped[datetime]
    # When and by whom what it says was written. Removing it and putting it back leave these.
    updated_at: Mapped[datetime]
    updated_by: Mapped[int | None] = _user_or_null()
    removed_at: Mapped[datetime | None]


class SourceVersion(Base):
    """An earlier state of a source, with when and by whom that state was written."""

    __tablename__ = "source_versions"
    __table_args__ = (UniqueConstraint("source_id", "revision"), _TABLE)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    source_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("sources.id", ondelete="CASCADE"))
    revision: Mapped[int]
    kind: Mapped[str] = mapped_column(String(20))
    fields: Mapped[dict[str, Any]] = mapped_column(JSON)
    note: Mapped[str] = mapped_column(mysql.MEDIUMTEXT)
    always_listed: Mapped[bool]
    created_at: Mapped[datetime]
    created_by: Mapped[int | None] = _user_or_null()


class SourceFile(Base):
    """A text, a recording, or a transcript of a source. Nothing deletes one for good, nor the file
    that was sent: see clcbook/attached/."""

    __tablename__ = "source_files"
    __table_args__ = _TABLE

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    # Made by the browser, as that of a source.
    made_key: Mapped[str] = mapped_column(String(12), unique=True)
    source_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("sources.id", ondelete="RESTRICT"), index=True
    )
    kind: Mapped[str] = mapped_column(String(20))  # text, recording, or transcript
    # Of a transcript: what it is the transcript of. That may have been removed since.
    recording_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("source_files.id", ondelete="RESTRICT"), index=True
    )
    file_name: Mapped[str] = mapped_column(String(255))
    extension: Mapped[str] = mapped_column(String(10))
    sha256: Mapped[builtins.bytes] = mapped_column(mysql.BINARY(32))
    bytes: Mapped[int] = mapped_column(BigInteger)
    first_page: Mapped[int]  # the number that is printed on the first of its pages
    has_pages: Mapped[bool]
    # What reads it, or read it last. None for what needs no reading.
    job_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("jobs.id", ondelete="SET NULL"), index=True
    )
    read_at: Mapped[datetime | None]  # once its parts are there
    # All of its parts, as they are compared: attached/folding.py. Read only where it is asked for.
    sought: Mapped[str | None] = mapped_column(
        mysql.LONGTEXT(collation="utf8mb4_bin"), deferred=True
    )
    created_at: Mapped[datetime]
    created_by: Mapped[int | None] = _user_or_null()
    removed_at: Mapped[datetime | None]


class SourcePart(Base):
    """A page of a text, a stretch of one without pages, or a line of a transcript."""

    __tablename__ = "source_parts"
    __table_args__ = _TABLE

    file_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("source_files.id", ondelete="CASCADE"),
        primary_key=True,
        autoincrement=False,
    )
    n: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)  # from 0
    begins: Mapped[int]  # which character of `sought` is the first of it
    starts_ms: Mapped[int | None]
    ends_ms: Mapped[int | None]
    words: Mapped[str] = mapped_column(mysql.MEDIUMTEXT)
    was: Mapped[str | None] = mapped_column(mysql.MEDIUMTEXT)  # before somebody corrected it
    # Of a page that was only a picture of its words: waiting, read, or failed.
    scan: Mapped[str | None] = mapped_column(String(10))
    updated_at: Mapped[datetime | None]
    updated_by: Mapped[int | None] = _user_or_null()


class SourcePassage(Base):
    """From one time in a recording to another, with what is said there and notes about it. A
    footnote does not name it: it cites the same times."""

    __tablename__ = "source_passages"
    __table_args__ = _TABLE

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    # Made by the browser, as that of a source.
    made_key: Mapped[str] = mapped_column(String(12), unique=True)
    # The recording, or the transcript if that is all there is.
    file_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("source_files.id", ondelete="RESTRICT"), index=True
    )
    starts: Mapped[int]  # in seconds, as a footnote says it
    ends: Mapped[int]
    # A copy of the transcript, a line each. It stays when the transcript is corrected.
    words: Mapped[str] = mapped_column(mysql.MEDIUMTEXT)
    words_at: Mapped[datetime]
    note: Mapped[str] = mapped_column(mysql.MEDIUMTEXT)
    created_at: Mapped[datetime]
    created_by: Mapped[int | None] = _user_or_null()
    updated_at: Mapped[datetime]
    updated_by: Mapped[int | None] = _user_or_null()
    removed_at: Mapped[datetime | None]


class Subject(Base):
    """The record of a person, a place, or a thing. Nothing deletes one for good."""

    __tablename__ = "subjects"
    __table_args__ = _TABLE

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    # Made by the browser, as that of a source.
    made_key: Mapped[str] = mapped_column(String(12), unique=True)
    kind: Mapped[str] = mapped_column(String(20))
    thing: Mapped[str | None] = mapped_column(String(20))  # what kind of thing, if it is one
    name: Mapped[str] = mapped_column(String(300))  # as the index prints it
    # What a person is called in a file with published names, in the same form. "" for no other.
    published: Mapped[str] = mapped_column(String(300), server_default=text("''"))
    others: Mapped[list[dict[str, Any]]] = mapped_column(JSON)
    note: Mapped[str] = mapped_column(mysql.MEDIUMTEXT)
    facts: Mapped[dict[str, Any]] = mapped_column(JSON)  # see subjects/facts.py
    revision: Mapped[int]
    created_at: Mapped[datetime]
    # When and by whom what it says was written. Removing and merging it leave these.
    updated_at: Mapped[datetime]
    updated_by: Mapped[int | None] = _user_or_null()
    removed_at: Mapped[datetime | None]
    # The one that took it up. That one may be merged itself: see ends() in subjects/store.py.
    merged_into: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("subjects.id", ondelete="RESTRICT")
    )


class SubjectVersion(Base):
    """An earlier state of a record, with when and by whom that state was written."""

    __tablename__ = "subject_versions"
    __table_args__ = (UniqueConstraint("subject_id", "revision"), _TABLE)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    subject_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("subjects.id", ondelete="CASCADE")
    )
    revision: Mapped[int]
    kind: Mapped[str] = mapped_column(String(20))
    thing: Mapped[str | None] = mapped_column(String(20))
    name: Mapped[str] = mapped_column(String(300))
    published: Mapped[str] = mapped_column(String(300), server_default=text("''"))
    others: Mapped[list[dict[str, Any]]] = mapped_column(JSON)
    note: Mapped[str] = mapped_column(mysql.MEDIUMTEXT)
    facts: Mapped[dict[str, Any]] = mapped_column(JSON)
    created_at: Mapped[datetime]
    created_by: Mapped[int | None] = _user_or_null()


class MentionRefusal(Base):
    """A place in the texts that names this record, and that somebody said is about another. The
    key is made of the words there: see clcbook/writing/mentions.py."""

    __tablename__ = "mention_refusals"
    __table_args__ = _TABLE

    # Also of one that was merged since. It then counts for the one that took it up, as a tag does.
    subject_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("subjects.id", ondelete="CASCADE"), primary_key=True
    )
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    refused_at: Mapped[datetime]
    refused_by: Mapped[int | None] = _user_or_null()


class SubjectLink(Base):
    """How one person is related to another. See subjects/links.py."""

    __tablename__ = "subject_links"
    __table_args__ = (
        UniqueConstraint("from_id", "to_id", "kind"),
        Index("ix_subject_links_to_id", "to_id"),
        _TABLE,
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    from_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("subjects.id", ondelete="RESTRICT"))
    to_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("subjects.id", ondelete="RESTRICT"))
    kind: Mapped[str] = mapped_column(String(20))  # parent, spouse, sibling, or other
    words: Mapped[str] = mapped_column(String(200))  # what it is, if it is another


class CitationSettings(Base):
    """At most one row, whose id is 1. Without it the edition is the 18th."""

    __tablename__ = "citation_settings"
    __table_args__ = _TABLE

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    edition: Mapped[str] = mapped_column(String(4))
    updated_at: Mapped[datetime]
    updated_by: Mapped[int | None] = _user_or_null()


class Job(Base):
    """Something for the worker to do. See clcbook/exports/jobs.py, which alone changes these."""

    __tablename__ = "jobs"
    __table_args__ = (Index("ix_jobs_state_id", "state", "id"), _TABLE)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    kind: Mapped[str] = mapped_column(String(40))
    state: Mapped[JobState] = mapped_column(Enum(JobState, values_callable=_values))
    created_at: Mapped[datetime]
    created_by: Mapped[int | None] = _user_or_null()
    # Whose it is while it is running, and when that worker last said so.
    claim: Mapped[bytes | None] = mapped_column(mysql.BINARY(16))
    seen_at: Mapped[datetime | None]
    tries: Mapped[int] = mapped_column(default=0, server_default="0")
    finished_at: Mapped[datetime | None]
    error: Mapped[str | None] = mapped_column(String(64))


class Export(Base):
    """A PDF, a Word file, or one file of everything, that was asked for. What its file is comes
    with the end of its job.

    `pages` is null for all but a PDF: only Word knows where the pages of a Word file end."""

    __tablename__ = "exports"
    __table_args__ = _TABLE

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    job_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("jobs.id", ondelete="CASCADE"), unique=True
    )
    layout: Mapped[Layout] = mapped_column(Enum(Layout, values_callable=_values))
    scope: Mapped[dict[str, Any]] = mapped_column(JSON)
    title: Mapped[str] = mapped_column(String(300))  # the book's, when it was asked for
    created_at: Mapped[datetime]
    created_by: Mapped[int | None] = _user_or_null()
    # In here `bytes` is the column below, the size of the file.
    sha256: Mapped[builtins.bytes | None] = mapped_column(mysql.BINARY(32))
    bytes: Mapped[int | None] = mapped_column(BigInteger)
    pages: Mapped[int | None]
    notices: Mapped[list[str] | None] = mapped_column(JSON(none_as_null=True))


class BookLayout(Base):
    """How the book looks, and what its title page says. One row, with the id 1."""

    __tablename__ = "book_layout"
    __table_args__ = _TABLE

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    look: Mapped[str] = mapped_column(String(40))
    page_size: Mapped[str] = mapped_column(String(40))
    title: Mapped[str] = mapped_column(String(300))
    subtitle: Mapped[str] = mapped_column(String(300))
    author: Mapped[str] = mapped_column(String(300))
    # What tells the readers that names were changed. "" for nothing.
    names_note: Mapped[str] = mapped_column(String(300), server_default=NAMES_NOTE)
    updated_at: Mapped[datetime]
    updated_by: Mapped[int | None] = _user_or_null()


class Import(Base):
    """A Word file that was sent, and what the worker found in it. Nothing deletes one."""

    __tablename__ = "imports"
    __table_args__ = _TABLE

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    # Both of these come once the whole file is here.
    job_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("jobs.id", ondelete="SET NULL")
    )
    sha256: Mapped[builtins.bytes | None] = mapped_column(mysql.BINARY(32))
    file_name: Mapped[str] = mapped_column(String(255))  # only to be shown
    bytes: Mapped[int] = mapped_column(BigInteger)  # as they were announced
    # See clcbook/transfer/saved.py. It can be large, so it is read only where it is asked for.
    found: Mapped[builtins.bytes | None] = mapped_column(mysql.LONGBLOB, deferred=True)
    created_at: Mapped[datetime]
    created_by: Mapped[int | None] = _user_or_null()
    brought_in_at: Mapped[datetime | None]
    pieces: Mapped[Any | None] = mapped_column(JSON(none_as_null=True))  # see transfer/bring_in.py
    discarded_at: Mapped[datetime | None]


class ImportAnswer(Base):
    """What a person decided about one thing that was found, or took back: transfer/answers.py."""

    __tablename__ = "import_answers"
    __table_args__ = _TABLE

    import_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("imports.id", ondelete="CASCADE"),
        primary_key=True,
        autoincrement=False,
    )
    kind: Mapped[str] = mapped_column(String(20), primary_key=True)
    item: Mapped[str] = mapped_column(String(40), primary_key=True)
    value: Mapped[dict[str, Any]] = mapped_column(JSON)
    updated_at: Mapped[datetime]
    updated_by: Mapped[int | None] = _user_or_null()


class Upload(Base):
    """A large file that is being sent, or was: a photo, a scan, a recording. See uploads/store.py,
    which alone changes these. What uses the file has a row of its own, with the sha256 in it."""

    __tablename__ = "uploads"
    __table_args__ = (UniqueConstraint("created_by", "key"), _TABLE)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    # Made by the browser, so that what was asked for twice is begun once.
    key: Mapped[str] = mapped_column(String(12))
    purpose: Mapped[str] = mapped_column(String(40))
    file_name: Mapped[str] = mapped_column(String(255))  # only to be shown
    bytes: Mapped[int] = mapped_column(BigInteger)  # as they were announced
    # Both of these come once the whole file is here.
    sha256: Mapped[builtins.bytes | None] = mapped_column(mysql.BINARY(32))
    extension: Mapped[str | None] = mapped_column(String(10))
    created_at: Mapped[datetime]
    created_by: Mapped[int | None] = _user_or_null()
    done_at: Mapped[datetime | None]
    taken_at: Mapped[datetime | None]
    given_up_at: Mapped[datetime | None]


class Share(Base):
    """A chapter, or a section of one, that was published, and the copy that its readers get.
    Readers are answered from this row alone, never from the pieces."""

    __tablename__ = "shares"
    __table_args__ = (UniqueConstraint("piece_id", "heading_id"), _TABLE)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    # Its link. In other capitals it is another one.
    slug: Mapped[str] = mapped_column(
        mysql.VARCHAR(22, charset="ascii", collation="ascii_bin"), unique=True
    )
    # The chapter it was in when it was last published or taken down. A section can be in another
    # since, so it is looked for by its heading too, and stays when this one is deleted for good.
    piece_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("pieces.id", ondelete="SET NULL")
    )
    # Of the section, or "" for the whole chapter.
    heading_id: Mapped[str] = mapped_column(String(12), server_default=text("''"))
    audience: Mapped[Audience] = mapped_column(Enum(Audience, values_callable=_values))
    title: Mapped[str] = mapped_column(String(300), server_default=text("''"))
    # The copy. Null exactly when it is private.
    body: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True))
    fine: Mapped[list[str]] = mapped_column(JSON, default=list)  # what was ticked as fine
    # What the copy was made of, so that it can be told what has changed since.
    text_digest: Mapped[bytes | None] = mapped_column(mysql.BINARY(32))
    names_digest: Mapped[bytes | None] = mapped_column(mysql.BINARY(32))
    published_at: Mapped[datetime | None]
    published_by: Mapped[int | None] = _user_or_null()


class GuestPassword(Base):
    """A password that opens every part that is for guests. Only a scrambled form is kept."""

    __tablename__ = "guest_passwords"
    __table_args__ = _TABLE

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    label: Mapped[str] = mapped_column(String(80))
    salt: Mapped[bytes] = mapped_column(mysql.BINARY(16))
    hash: Mapped[bytes] = mapped_column(mysql.BINARY(32), index=True)
    created_at: Mapped[datetime]
    created_by: Mapped[int | None] = _user_or_null()
    canceled_at: Mapped[datetime | None]
    entered: Mapped[int] = mapped_column(default=0, server_default="0")
    devices: Mapped[int] = mapped_column(default=0, server_default="0")
    last_used_at: Mapped[datetime | None]


class GuestDevice(Base):
    """A device that stays in, on the strength of one password."""

    __tablename__ = "guest_devices"
    __table_args__ = _TABLE

    token_hash: Mapped[bytes] = mapped_column(mysql.BINARY(32), primary_key=True)
    password_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("guest_passwords.id", ondelete="CASCADE"), index=True
    )
    created_at: Mapped[datetime]
    last_seen_at: Mapped[datetime]
    expires_at: Mapped[datetime]


class Comment(Base):
    """What a guest wrote about words of a part, or about all of it. It is kept until the author
    deletes it, whatever becomes of the part."""

    __tablename__ = "comments"
    __table_args__ = (UniqueConstraint("key", "writer_hash"), _TABLE)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    share_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("shares.id", ondelete="SET NULL")
    )
    part_title: Mapped[str] = mapped_column(String(300))  # when it was written
    # That the guest was in with. How many can wait is counted for each.
    password_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("guest_passwords.id", ondelete="SET NULL")
    )
    # Of the device's own cookie, which opens nothing.
    writer_hash: Mapped[bytes] = mapped_column(mysql.BINARY(32), index=True)
    # Made by the browser, so that what was sent twice is kept once. The guest knows the comment by
    # it, as the id would tell how many there are.
    key: Mapped[str] = mapped_column(mysql.CHAR(36))
    name: Mapped[str] = mapped_column(String(80))
    # As they were sent, and what the copy had on each side. All are "" for the whole part.
    words: Mapped[str] = mapped_column(Text)
    before: Mapped[str] = mapped_column(String(60))
    after: Mapped[str] = mapped_column(String(60))
    # Where they stood then, in the units of sharing/places.py. Null for the whole part.
    place: Mapped[int | None]
    said: Mapped[str] = mapped_column(Text)
    written_at: Mapped[datetime]
    dealt_with_at: Mapped[datetime | None]


class CommentReply(Base):
    """What the author answered. The guest is not told who wrote it."""

    __tablename__ = "comment_replies"
    __table_args__ = (UniqueConstraint("comment_id", "key"), _TABLE)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    comment_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("comments.id", ondelete="CASCADE")
    )
    key: Mapped[str] = mapped_column(mysql.CHAR(36))
    said: Mapped[str] = mapped_column(Text)
    written_by: Mapped[int | None] = _user_or_null()
    written_at: Mapped[datetime]


class Photo(Base):
    """A photo of the library. Nothing deletes one for good. Its original is a file of the upload
    storage, and its smaller copies stand in DATA_DIR/made/: see photos/store.py."""

    __tablename__ = "photos"
    __table_args__ = _TABLE

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    # Made by the browser, as that of a source.
    made_key: Mapped[str] = mapped_column(String(12), unique=True)
    sha256: Mapped[builtins.bytes] = mapped_column(mysql.BINARY(32), unique=True)
    extension: Mapped[str] = mapped_column(String(10))
    bytes: Mapped[int] = mapped_column(BigInteger)
    file_name: Mapped[str] = mapped_column(String(255))  # as it was sent first
    # Of the upright picture. They come once it was read.
    width: Mapped[int | None]
    height: Mapped[int | None]
    state: Mapped[PhotoState] = mapped_column(Enum(PhotoState, values_callable=_values))
    # Why it cannot be shown. If it waits, why it could not be done yet: then `tries` says how
    # often that was, and `try_at` when it is tried again.
    problem: Mapped[str | None] = mapped_column(String(40))
    tries: Mapped[int] = mapped_column(default=0, server_default="0")
    try_at: Mapped[datetime | None]
    revision: Mapped[int]
    caption: Mapped[list[dict[str, Any]]] = mapped_column(JSON)  # text nodes, as in a text
    credit: Mapped[str] = mapped_column(String(300))
    taken: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True))
    # This and those in photo_people as they were chosen. Merged ones are followed when read.
    place_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("subjects.id", ondelete="RESTRICT")
    )
    permission: Mapped[str] = mapped_column(String(1000))
    note: Mapped[str] = mapped_column(mysql.MEDIUMTEXT)
    created_at: Mapped[datetime]
    created_by: Mapped[int | None] = _user_or_null()
    # When and by whom what it says was written. Removing it and making its copies leave these.
    updated_at: Mapped[datetime]
    updated_by: Mapped[int | None] = _user_or_null()
    removed_at: Mapped[datetime | None]


class PhotoPerson(Base):
    """Someone in a photo."""

    __tablename__ = "photo_people"
    __table_args__ = _TABLE

    photo_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("photos.id", ondelete="CASCADE"), primary_key=True
    )
    subject_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("subjects.id", ondelete="RESTRICT"), primary_key=True
    )
    position: Mapped[int]


class PhotoVersion(Base):
    """An earlier state of what is written about a photo, with when and by whom it was written."""

    __tablename__ = "photo_versions"
    __table_args__ = (UniqueConstraint("photo_id", "revision"), _TABLE)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    photo_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("photos.id", ondelete="CASCADE"))
    revision: Mapped[int]
    caption: Mapped[list[dict[str, Any]]] = mapped_column(JSON)
    credit: Mapped[str] = mapped_column(String(300))
    taken: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True))
    place_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("subjects.id", ondelete="RESTRICT")
    )
    people: Mapped[list[int]] = mapped_column(JSON)
    # Of the change of many at once that ended it, so that the same one is not made twice.
    change_key: Mapped[str | None] = mapped_column(String(12))
    permission: Mapped[str] = mapped_column(String(1000))
    note: Mapped[str] = mapped_column(mysql.MEDIUMTEXT)
    created_at: Mapped[datetime]
    created_by: Mapped[int | None] = _user_or_null()


class PhotoFile(Base):
    """A file that a photo had until it was given another. The file itself is kept."""

    __tablename__ = "photo_files"
    __table_args__ = (UniqueConstraint("photo_id", "sha256"), _TABLE)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    photo_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("photos.id", ondelete="CASCADE"))
    sha256: Mapped[builtins.bytes] = mapped_column(mysql.BINARY(32), index=True)
    extension: Mapped[str] = mapped_column(String(10))
    bytes: Mapped[int] = mapped_column(BigInteger)
    file_name: Mapped[str] = mapped_column(String(255))
    width: Mapped[int | None]
    height: Mapped[int | None]
    # The better file was a photo of its own, which was hidden and has this file meanwhile.
    hidden_photo_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("photos.id", ondelete="SET NULL")
    )
    replaced_at: Mapped[datetime]
    replaced_by: Mapped[int | None] = _user_or_null()


class PhotoLook(Base):
    """A file that is looked at before a photo gets it: see photos/look.py. It says what the worker
    found, and goes again after a day. There is one for each file, whoever asked."""

    __tablename__ = "photo_looks"
    __table_args__ = _TABLE

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    sha256: Mapped[bytes] = mapped_column(mysql.BINARY(32), unique=True)
    extension: Mapped[str] = mapped_column(String(10))
    asked_at: Mapped[datetime]
    state: Mapped[PhotoState] = mapped_column(Enum(PhotoState, values_callable=_values))
    problem: Mapped[str | None] = mapped_column(String(40))
    width: Mapped[int | None]
    height: Mapped[int | None]
    # What the file says of itself: `caption`, `credit`, and `taken`, as in photos/reading.py.
    said: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True))


class FolderRun(Base):
    """One time that the photos in DATA_DIR/incoming/ were taken in: see photos/folder.py. How far
    it is, is counted from the rows of FolderFile."""

    __tablename__ = "photo_folder_runs"
    __table_args__ = _TABLE

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    # The one that does the next part of it.
    job_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("jobs.id", ondelete="SET NULL")
    )
    # Of the photos that stood there. Not known until the worker has looked.
    files: Mapped[int | None]
    started_at: Mapped[datetime]
    started_by: Mapped[int | None] = _user_or_null()
    ended_at: Mapped[datetime | None]
    stopped: Mapped[bool] = mapped_column(default=False)  # by someone, before its end


class FolderResult(StrEnum):
    """What became of a file in the folder. These values are stored."""

    NEW = "new"
    THERE = "there"
    TROUBLE = "trouble"
    OTHER = "other"  # no photo, which is passed over


class FolderFile(Base):
    """A file in DATA_DIR/incoming/ as it was when it was last looked into. As long as its size and
    time are the same, it need not be read again."""

    __tablename__ = "photo_folder_files"
    __table_args__ = _TABLE

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    # A name on the drive can be longer than an index takes, and need not be text.
    path_sha256: Mapped[builtins.bytes] = mapped_column(mysql.BINARY(32), unique=True)
    name: Mapped[str] = mapped_column(String(1000))  # only to be shown
    bytes: Mapped[int] = mapped_column(BigInteger)
    changed_ns: Mapped[int] = mapped_column(BigInteger)
    result: Mapped[FolderResult] = mapped_column(Enum(FolderResult, values_callable=_values))
    problem: Mapped[str | None] = mapped_column(String(40))
    photo_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("photos.id", ondelete="CASCADE")
    )
    # That of an earlier file with this name, which was damaged.
    damaged_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("photos.id", ondelete="SET NULL")
    )
    # The run that last came by it.
    run_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("photo_folder_runs.id", ondelete="CASCADE")
    )
