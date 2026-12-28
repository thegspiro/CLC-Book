from datetime import UTC, datetime, timedelta

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from clcbook.audit import record
from clcbook.models import AuditEntry, User


def last_entry(db: Session) -> AuditEntry:
    return db.scalars(select(AuditEntry).order_by(AuditEntry.id.desc()).limit(1)).one()


def test_audit_entry_keeps_action_and_user(db: Session, admin: User) -> None:
    record(db, "sign_in", admin.id, "203.0.113.9")
    assert last_entry(db).action == "sign_in" and last_entry(db).user_id == admin.id


def test_audit_entry_keeps_time_address_and_detail(db: Session, admin: User) -> None:
    before = datetime.now(UTC)
    record(db, "passkey_added", admin.id, "2001:db8::1", {"label": "Laptop"})
    db.commit()
    entry = last_entry(db)
    assert before <= entry.at <= datetime.now(UTC)
    assert entry.at.utcoffset() == timedelta(0)
    assert (entry.ip, entry.detail) == ("2001:db8::1", {"label": "Laptop"})


def test_unknown_user_address_and_detail_are_null(db: Session) -> None:
    record(db, "sign_in_refused", None, None)
    db.commit()
    row = db.execute(text("SELECT user_id, ip, detail IS NULL FROM audit_log")).one()
    assert tuple(row) == (None, None, 1)  # SQL NULL, not the JSON word null


def test_audit_entry_is_part_of_the_callers_transaction(db: Session, admin: User) -> None:
    record(db, "sign_in", admin.id, None)
    db.rollback()
    assert db.scalars(select(AuditEntry)).all() == []
