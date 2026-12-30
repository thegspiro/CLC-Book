"""The sources in the database. Every change holds the row of the source it changes."""

from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal, NoReturn

from sqlalchemy import select
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.orm import Session

from clcbook.audit import record
from clcbook.errors import ApiError
from clcbook.models import CitationSettings, Source, SourceVersion, User

Json = dict[str, Any]
Edition = Literal["18", "17"]
EDITION: Edition = "18"  # unless an admin chose the other


@dataclass(frozen=True)
class Content:
    """What a source says."""

    kind: str
    fields: Json
    note: str
    always_listed: bool


def _content(source: Source) -> Content:
    return Content(source.kind, source.fields, source.note, source.always_listed)


def _not_found() -> NoReturn:
    raise ApiError(404, "not_found")


def _hold(db: Session, source_id: int) -> Source:
    row = select(Source).where(Source.id == source_id).with_for_update()
    source = db.scalars(row.execution_options(populate_existing=True)).one_or_none()
    if source is None:
        _not_found()
    return source


def every(db: Session) -> list[Source]:
    return list(db.scalars(select(Source).order_by(Source.id)))


def keys_and_fields(db: Session) -> list[tuple[int, str, Json]]:
    """The id, key, and fields of every source, those that were removed last."""
    columns = (Source.id, Source.made_key, Source.fields, Source.removed_at)
    # Sorted here, as the memory in which MySQL sorts can be too small for one long source.
    rows = sorted(
        db.execute(select(*columns).order_by(Source.id)), key=lambda row: row.removed_at is not None
    )
    return [(row.id, row.made_key, row.fields) for row in rows]


def edition(db: Session) -> str:
    return db.scalar(select(CitationSettings.edition).where(CitationSettings.id == 1)) or EDITION


def set_edition(db: Session, chosen: Edition, user_id: int, now: datetime) -> None:
    values = {"edition": chosen, "updated_at": now, "updated_by": user_id}
    # In one statement, so that two who are the first to choose do not both add the row.
    db.execute(insert(CitationSettings).values(id=1, **values).on_duplicate_key_update(values))


def add(db: Session, key: str, content: Content, user_id: int, now: datetime) -> Source:
    """Makes it, or finds the one that was made with this key, as it is now."""
    made = select(Source).where(Source.made_key == key)
    source = db.scalars(made).one_or_none()
    if source is not None:
        return source
    # Another request may be adding it at this moment. This waits for that one, and then leaves
    # its row as it is.
    db.execute(
        insert(Source)
        .values(
            made_key=key,
            kind=content.kind,
            fields=content.fields,
            note=content.note,
            always_listed=content.always_listed,
            revision=1,
            created_at=now,
            updated_at=now,
            updated_by=user_id,
        )
        .on_duplicate_key_update(made_key=key)
    )
    # A plain read would show the rows as they were when this request began.
    return db.scalars(made.with_for_update()).one()


def add_all(
    db: Session, wanted: list[tuple[str, Content]], user_id: int, now: datetime
) -> list[Source]:
    """Adds each as `add` does, and gives them in the order asked for."""
    # By key, so that of two requests with the same sources one waits for the other. In any other
    # order each could wait for a source that the other has added.
    added = {
        key: add(db, key, content, user_id, now)
        for key, content in sorted(wanted, key=lambda source: source[0])
    }
    return [added[key] for key, _ in wanted]


def save(
    db: Session, source_id: int, revision: int, content: Content, user_id: int, now: datetime
) -> Source:
    source = _hold(db, source_id)
    if source.removed_at is not None:
        raise ApiError(409, "source_removed")
    if _content(source) == content:
        return source  # also when the answer to the first try was lost
    if source.revision != revision:
        raise ApiError(409, "source_changed")
    db.add(
        SourceVersion(
            source_id=source.id,
            revision=source.revision,
            kind=source.kind,
            fields=source.fields,
            note=source.note,
            always_listed=source.always_listed,
            created_at=source.updated_at,
            created_by=source.updated_by,
        )
    )
    source.kind, source.fields = content.kind, content.fields
    source.note, source.always_listed = content.note, content.always_listed
    source.revision += 1
    source.updated_at, source.updated_by = now, user_id
    return source


def set_removed(
    db: Session, source_id: int, removed: bool, user_id: int, ip: str | None, now: datetime
) -> Source:
    """Hides it from the list, or puts it back. What it says, and its revision, stay the same."""
    source = _hold(db, source_id)
    if (source.removed_at is not None) != removed:
        source.removed_at = now if removed else None
        action = "source_removed" if removed else "source_put_back"
        record(db, action, user_id, ip, {"source_id": str(source.id)})
    return source


def versions(db: Session, source_id: int) -> list[tuple[SourceVersion, str | None]]:
    """The earlier ones, newest first, each with the name of who wrote it."""
    if db.get(Source, source_id) is None:
        _not_found()
    rows = (
        select(SourceVersion, User.display_name)
        .outerjoin(User, User.id == SourceVersion.created_by)
        .where(SourceVersion.source_id == source_id)
        .order_by(SourceVersion.revision.desc())
    )
    return [(version, by) for version, by in db.execute(rows)]


def for_formatter(db: Session) -> tuple[str, list[Json]]:
    """The edition, and all sources. A removed one is still there for the footnotes that cite it,
    but is in the bibliography only if one does."""
    return edition(db), [
        {
            "id": source.id,
            "kind": source.kind,
            "fields": source.fields,
            "always_listed": source.always_listed and source.removed_at is None,
        }
        for source in every(db)
    ]
