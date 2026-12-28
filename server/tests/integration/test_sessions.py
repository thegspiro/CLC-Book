"""Sessions, setup links, and recovery codes."""

import hashlib
import re
from concurrent.futures import ThreadPoolExecutor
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
from clcbook.auth.transactions import REFUSAL_ACTIONS, SWEEP_LIMIT
from clcbook.config import Settings
from clcbook.models import AuditEntry, LoginSession, RecoveryCode, SetupLink, User
from tests.integration.conftest import NOW, actions, make_user, race, wait_for_lock_waits


def count(db: Session, model: type) -> int:
    db.rollback()
    return db.scalar(select(func.count()).select_from(model)) or 0


def add_user(db: Session) -> User:
    user = make_user()
    db.add(user)
    db.commit()
    return user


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
    confirm_recovery_code(db, admin, old, NOW)
    new = issue_recovery_code(db, admin, NOW)
    assert needs_recovery_code(db, admin)
    with pytest.raises(AuthError):
        use_recovery_code(db, old, NOW)
    assert use_recovery_code(db, new, NOW).id == admin.id


def test_admin_without_saved_code_still_needs_one(db: Session, signed_up_admin: User) -> None:
    assert needs_recovery_code(db, signed_up_admin)
    code = issue_recovery_code(db, signed_up_admin, NOW)
    assert needs_recovery_code(db, signed_up_admin)  # shown is not the same as saved
    confirm_recovery_code(db, signed_up_admin, code, NOW)
    assert not needs_recovery_code(db, signed_up_admin)


def test_only_the_current_code_can_be_confirmed(db: Session, admin: User) -> None:
    first_tab = issue_recovery_code(db, admin, NOW)
    second_tab = issue_recovery_code(db, admin, NOW)
    with pytest.raises(AuthError) as e:
        confirm_recovery_code(db, admin, first_tab, NOW)
    assert e.value.code == "bad_recovery_code"
    assert needs_recovery_code(db, admin)
    assert actions(db)[-1] == ("recovery_refused", "bad_recovery_code")
    typed = second_tab.lower().replace("-", " ")
    confirm_recovery_code(db, admin, typed, NOW)
    confirm_recovery_code(db, admin, typed, NOW)  # again is harmless
    assert not needs_recovery_code(db, admin)
    assert [a for a, _ in actions(db)].count("recovery_code_confirmed") == 1


@pytest.mark.parametrize("code", ["", "nonsense", "0" * 26])
def test_confirming_nonsense_or_nothing(db: Session, admin: User, code: str) -> None:
    with pytest.raises(AuthError):
        confirm_recovery_code(db, admin, code, NOW)
    assert needs_recovery_code(db, admin)


def test_anothers_code_cannot_be_confirmed(db: Session, admin: User) -> None:
    other = add_user(db)
    theirs = issue_recovery_code(db, other, NOW)
    issue_recovery_code(db, admin, NOW)
    with pytest.raises(AuthError):
        confirm_recovery_code(db, admin, theirs, NOW)
    assert needs_recovery_code(db, other)


def test_disabled_user_gets_no_new_link_or_code(db: Session, admin: User) -> None:
    disable(db, admin)
    for call in (create_setup_link, issue_recovery_code):
        with pytest.raises(AuthError) as e:
            call(db, admin, NOW)
        assert e.value.code == "account_disabled"
    assert count(db, SetupLink) == count(db, RecoveryCode) == 0
    assert actions(db) == [
        ("setup_link_refused", "account_disabled"),
        ("recovery_refused", "account_disabled"),
    ]


def test_a_new_setup_link_voids_the_earlier_unused_ones(db: Session, admin: User) -> None:
    other = add_user(db)
    theirs = create_setup_link(db, other, NOW)
    used = create_setup_link(db, admin, NOW)
    use_setup_link(db, used, NOW)
    first = create_setup_link(db, admin, NOW)
    second = create_setup_link(db, admin, NOW)
    with pytest.raises(AuthError) as e:
        find_setup_link(db, first, NOW)
    assert e.value.code == "bad_setup_link"
    assert find_setup_link(db, second, NOW).id == admin.id
    assert find_setup_link(db, theirs, NOW).id == other.id
    assert count(db, SetupLink) == 3  # the used one is kept until it expires


def test_a_recovery_code_ends_the_users_sessions(db: Session, admin: User) -> None:
    other = add_user(db)
    mine = start_session(db, admin, "lost device", NOW)
    theirs = start_session(db, other, "theirs", NOW)
    code = issue_recovery_code(db, admin, NOW)
    with pytest.raises(AuthError):
        use_recovery_code(db, "0" * 26, NOW)
    assert find_session(db, mine, NOW) is not None
    use_recovery_code(db, code, NOW)
    db.rollback()  # it is already committed
    assert find_session(db, mine, NOW) is None
    assert find_session(db, theirs, NOW) is not None


def test_a_late_request_does_not_move_a_session_back(
    db: Session, engine: Engine, root_engine: Engine, admin: User
) -> None:
    token = start_session(db, admin, "test", NOW)
    newer = NOW + timedelta(minutes=10)

    def late() -> None:
        with Session(engine) as session:
            assert find_session(session, token, NOW + timedelta(minutes=2)) is not None

    with ThreadPoolExecutor(1) as pool, engine.connect() as holder:
        # A later request has noted its use and not yet committed.
        holder.execute(
            text("UPDATE login_sessions SET last_seen_at = :at"), {"at": newer.replace(tzinfo=None)}
        )
        future = pool.submit(late)
        wait_for_lock_waits(root_engine, 1)
        holder.commit()
        future.result(timeout=30)
    db.rollback()
    assert db.scalars(select(LoginSession.last_seen_at)).one() == newer


def add_entry(db: Session, action: str, age: timedelta, user_id: int | None = None) -> None:
    db.add(AuditEntry(at=NOW - age, action=action, user_id=user_id, ip=None, detail=None))


def kept(db: Session) -> list[tuple[str, bool]]:
    db.rollback()
    entries = db.scalars(select(AuditEntry).order_by(AuditEntry.id))
    return [(e.action, e.user_id is None) for e in entries]


def refused_by_a_stranger(db: Session) -> None:
    with pytest.raises(AuthError):
        use_recovery_code(db, "nonsense", NOW)


def test_old_anonymous_refusals_are_swept_up(db: Session, admin: User) -> None:
    old, young = timedelta(days=91), timedelta(days=89)
    for action in REFUSAL_ACTIONS:
        add_entry(db, action, old)
    add_entry(db, "sign_in_refused", young)
    add_entry(db, "sign_in_refused", old, admin.id)
    add_entry(db, "sign_in", old)  # no user, but not a refusal
    add_entry(db, "sign_in", old, admin.id)
    db.commit()
    refused_by_a_stranger(db)
    assert kept(db) == [
        ("sign_in_refused", True),
        ("sign_in_refused", False),
        ("sign_in", True),
        ("sign_in", False),
        ("recovery_refused", True),  # the one just made
    ]


def test_the_sweep_of_refusals_is_bounded(db: Session) -> None:
    for _ in range(SWEEP_LIMIT + 5):
        add_entry(db, "sign_in_refused", timedelta(days=91))
    db.commit()
    refused_by_a_stranger(db)
    assert len(kept(db)) == 5 + 1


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
    other = add_user(db)

    def make(now: datetime, user: User) -> None:
        if table == "challenges":
            begin_sign_in(db, settings, now)
        elif table == "login_sessions":
            start_session(db, user, "test", now)
        else:
            create_setup_link(db, user, now)

    later = NOW + timedelta(days=31)
    make(later, other)  # live
    make(NOW, admin)  # expired by then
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
        make(later, admin)
        holder.rollback()
    assert db.scalar(text(f"SELECT COUNT(*) FROM {table}")) == 2
