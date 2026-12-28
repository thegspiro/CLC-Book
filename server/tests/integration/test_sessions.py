"""Sessions, setup links, and recovery codes."""

import hashlib
import re
from collections.abc import Callable
from datetime import datetime, timedelta

import pytest
from sqlalchemy import Engine, func, select, text
from sqlalchemy.orm import Session

from clcbook.auth.passkeys import begin_sign_in
from clcbook.auth.sessions import end_session, find_session, start_session
from clcbook.auth.tokens import (
    AuthError,
    confirm_recovery_code,
    create_setup_link,
    find_setup_link,
    hash_token,
    issue_recovery_code,
    needs_recovery_code,
    new_token,
    use_recovery_code,
    use_setup_link,
)
from clcbook.config import Settings
from clcbook.models import LoginSession, RecoveryCode, SetupLink, User
from tests.integration.conftest import NOW, actions, race


def count(db: Session, model: type) -> int:
    db.rollback()
    return db.scalar(select(func.count()).select_from(model)) or 0


def disable(db: Session, user: User) -> None:
    user.disabled_at = NOW
    db.commit()


def test_new_token() -> None:
    token, digest = new_token()
    assert re.fullmatch(r"[A-Za-z0-9_-]{43}", token)
    assert digest == hash_token(token) == hashlib.sha256(token.encode()).digest()
    assert new_token()[0] != token


def test_setup_link_works_once_for_one_hour(db: Session, admin: User) -> None:
    token = create_setup_link(db, admin, NOW)
    assert use_setup_link(db, token, NOW + timedelta(minutes=59)).id == admin.id
    with pytest.raises(AuthError) as e:
        use_setup_link(db, token, NOW + timedelta(minutes=59))
    assert e.value.code == "bad_setup_link"
    assert actions(db)[-2:] == [
        ("setup_link_used", None),
        ("setup_link_refused", "bad_setup_link"),
    ]


def test_setup_link_expires_and_is_swept_up(db: Session, admin: User) -> None:
    token = create_setup_link(db, admin, NOW)
    for call in (find_setup_link, use_setup_link):
        with pytest.raises(AuthError):
            call(db, token, NOW + timedelta(hours=1))
    create_setup_link(db, admin, NOW + timedelta(hours=1))
    assert count(db, SetupLink) == 1


def test_finding_a_setup_link_does_not_use_it(db: Session, admin: User) -> None:
    token = create_setup_link(db, admin, NOW)
    assert find_setup_link(db, token, NOW).id == admin.id
    assert find_setup_link(db, token, NOW).id == admin.id
    assert use_setup_link(db, token, NOW).id == admin.id
    with pytest.raises(AuthError):
        find_setup_link(db, token, NOW)


@pytest.mark.parametrize("token", ["", "nonsense", "é", "\udcff"])
def test_unknown_setup_link(db: Session, token: str) -> None:
    with pytest.raises(AuthError) as e:
        use_setup_link(db, token, NOW)
    assert e.value.code == "bad_setup_link"


def test_disabled_user_cannot_use_a_setup_link(db: Session, admin: User) -> None:
    token = create_setup_link(db, admin, NOW)
    disable(db, admin)
    for call in (find_setup_link, use_setup_link):
        with pytest.raises(AuthError) as e:
            call(db, token, NOW)
        assert e.value.code == "account_disabled"


def test_session_slides_and_expires(db: Session, admin: User) -> None:
    token = start_session(db, admin, "test", NOW)
    assert find_session(db, token, NOW + timedelta(days=29)) is not None
    assert find_session(db, token, NOW + timedelta(days=58)) is not None
    assert find_session(db, token, NOW + timedelta(days=89)) is None


def test_session_is_written_at_most_once_a_minute(db: Session, admin: User) -> None:
    token = start_session(db, admin, "u" * 300, NOW)

    def seen() -> timedelta:
        db.rollback()
        row = db.scalars(select(LoginSession)).one()
        assert row.expires_at == row.last_seen_at + timedelta(days=30)
        assert row.user_agent == "u" * 255
        return row.last_seen_at - NOW

    find_session(db, token, NOW + timedelta(seconds=59))
    assert seen() == timedelta(0)
    find_session(db, token, NOW + timedelta(seconds=60))
    assert seen() == timedelta(seconds=60)


def test_session_stores_only_a_hash(db: Session, admin: User) -> None:
    token = start_session(db, admin, "test", NOW)
    assert db.scalars(select(LoginSession.token_hash)).one() == hash_token(token)
    assert find_session(db, "not-the-token", NOW) is None


def test_ended_session_stops_working(db: Session, admin: User) -> None:
    token = start_session(db, admin, "one", NOW)
    other = start_session(db, admin, "two", NOW)
    end_session(db, token)
    end_session(db, token)
    assert find_session(db, token, NOW) is None
    assert find_session(db, other, NOW) is not None
    assert [a for a, _ in actions(db)] == ["session_started", "session_started", "session_ended"]


def test_disabled_user_with_a_live_session(db: Session, admin: User) -> None:
    token = start_session(db, admin, "test", NOW)
    disable(db, admin)
    assert find_session(db, token, NOW + timedelta(days=1)) is None
    with pytest.raises(AuthError) as e:
        start_session(db, admin, "test", NOW)
    assert e.value.code == "account_disabled"


def test_expired_sessions_are_swept_up(db: Session, admin: User) -> None:
    start_session(db, admin, "old", NOW)
    start_session(db, admin, "new", NOW + timedelta(days=30))
    assert count(db, LoginSession) == 1


def test_recovery_code_shape(db: Session, admin: User) -> None:
    code = issue_recovery_code(db, admin, NOW)
    group = "[0-9A-HJKMNP-TV-Z]"
    assert re.fullmatch(rf"({group}{{5}}-){{4}}{group}{{6}}", code)
    stored = db.scalars(select(RecoveryCode.code_hash)).one()
    assert stored == hashlib.sha256(code.replace("-", "").encode()).digest()


def test_recovery_code_is_forgiving_to_type_and_works_once(db: Session, admin: User) -> None:
    code = issue_recovery_code(db, admin, NOW)
    assert use_recovery_code(db, code.lower().replace("-", " "), NOW).id == admin.id
    assert needs_recovery_code(db, admin)
    with pytest.raises(AuthError) as e:
        use_recovery_code(db, code, NOW)
    assert e.value.code == "bad_recovery_code"
    assert actions(db)[-2:] == [
        ("recovery_code_used", None),
        ("recovery_refused", "bad_recovery_code"),
    ]


def test_look_alike_letters_are_read_as_digits(db: Session, admin: User) -> None:
    code = ""
    while "0" not in code or code.count("1") < 2:
        code = issue_recovery_code(db, admin, NOW)
    typed = code.replace("0", "o").replace("1", "I", 1).replace("1", "l")
    assert use_recovery_code(db, f" {typed}\n", NOW).id == admin.id


@pytest.mark.parametrize("code", ["", "nonsense", "U" * 26, "0" * 25, "0" * 27, "é", "\udcff"])
def test_nonsense_recovery_code(db: Session, admin: User, code: str) -> None:
    issue_recovery_code(db, admin, NOW)
    with pytest.raises(AuthError) as e:
        use_recovery_code(db, code, NOW)
    assert e.value.code == "bad_recovery_code"
    assert count(db, RecoveryCode) == 1


def test_new_recovery_code_replaces_the_old_one(db: Session, admin: User) -> None:
    old = issue_recovery_code(db, admin, NOW)
    confirm_recovery_code(db, admin, NOW)
    new = issue_recovery_code(db, admin, NOW)
    assert needs_recovery_code(db, admin)
    with pytest.raises(AuthError):
        use_recovery_code(db, old, NOW)
    assert use_recovery_code(db, new, NOW).id == admin.id


def test_admin_without_saved_code_still_needs_one(db: Session, signed_up_admin: User) -> None:
    confirm_recovery_code(db, signed_up_admin, NOW)  # nothing to confirm
    assert needs_recovery_code(db, signed_up_admin)
    issue_recovery_code(db, signed_up_admin, NOW)
    assert needs_recovery_code(db, signed_up_admin)  # shown is not the same as saved
    confirm_recovery_code(db, signed_up_admin, NOW)
    assert not needs_recovery_code(db, signed_up_admin)


def test_disabled_user_cannot_recover_and_keeps_the_code(db: Session, admin: User) -> None:
    code = issue_recovery_code(db, admin, NOW)
    disable(db, admin)
    with pytest.raises(AuthError) as e:
        use_recovery_code(db, code, NOW)
    assert e.value.code == "account_disabled"
    assert count(db, RecoveryCode) == 1


def test_one_recovery_code_used_twice_at_once(
    db: Session, engine: Engine, root_engine: Engine, admin: User
) -> None:
    code = issue_recovery_code(db, admin, NOW)

    def attempt(session: Session) -> None:
        use_recovery_code(session, code, NOW)

    ends = race(engine, root_engine, "SELECT * FROM recovery_codes FOR UPDATE", [attempt, attempt])
    assert ends == ["bad_recovery_code", "ok"]


def test_one_setup_link_taken_twice_at_once(
    db: Session, engine: Engine, root_engine: Engine, admin: User
) -> None:
    token = create_setup_link(db, admin, NOW)

    def attempt(session: Session) -> None:
        use_setup_link(session, token, NOW)

    ends = race(engine, root_engine, "SELECT * FROM setup_links FOR UPDATE", [attempt, attempt])
    assert ends == ["bad_setup_link", "ok"]


def test_nothing_secret_is_stored(db: Session, admin: User) -> None:
    link = create_setup_link(db, admin, NOW)
    session = start_session(db, admin, "test", NOW)
    code = issue_recovery_code(db, admin, NOW)
    logged = str(db.execute(text("SELECT * FROM audit_log")).all())
    for secret in (link, session, code, code.replace("-", "")):
        assert secret not in logged


@pytest.mark.parametrize("table", ["challenges", "login_sessions", "setup_links"])
def test_sweeping_expired_rows_never_waits_on_live_ones(
    db: Session, engine: Engine, settings: Settings, admin: User, table: str
) -> None:
    """A range delete locks the live rows next to the expired ones, and can then deadlock."""
    make: dict[str, Callable[[datetime], object]] = {
        "challenges": lambda now: begin_sign_in(db, settings, now),
        "login_sessions": lambda now: start_session(db, admin, "test", now),
        "setup_links": lambda now: create_setup_link(db, admin, now),
    }
    later = NOW + timedelta(days=31)
    make[table](NOW)  # expired by then
    make[table](later)  # live
    db.commit()
    key = "id" if table == "challenges" else "token_hash"
    live = db.scalar(
        text(f"SELECT {key} FROM {table} WHERE expires_at > :later"),
        {"later": later.replace(tzinfo=None)},
    )
    db.commit()
    with engine.connect() as holder:
        # By primary key, so that the row alone is locked and not the gap an insert needs.
        lock = text(f"SELECT * FROM {table} WHERE {key} = :live FOR UPDATE")
        assert len(holder.execute(lock, {"live": live}).all()) == 1
        db.execute(text("SET innodb_lock_wait_timeout = 2"))
        db.commit()
        make[table](later)
        holder.rollback()
    assert db.scalar(text(f"SELECT COUNT(*) FROM {table}")) == 2
