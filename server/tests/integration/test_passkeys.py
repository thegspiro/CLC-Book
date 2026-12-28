"""Registering and signing in with passkeys, against py_webauthn's real checks."""

import logging
from collections.abc import Callable
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session
from webauthn.helpers import base64url_to_bytes

from clcbook.auth.passkeys import (
    Ceremony,
    begin_registration,
    begin_sign_in,
    finish_registration,
    finish_sign_in,
)
from clcbook.auth.sessions import find_session, start_session
from clcbook.auth.tokens import AuthError, create_setup_link, find_setup_link, use_setup_link
from clcbook.config import Settings
from clcbook.models import AuditEntry, Challenge, Passkey, User
from tests.integration.conftest import NOW, SignedUp, actions, make_user, race, register
from tests.soft_passkey import SoftPasskey


def refused(code: str, call: Callable[[], object]) -> None:
    with pytest.raises(AuthError) as e:
        call()
    assert e.value.code == code


def passkeys(db: Session) -> list[Passkey]:
    db.rollback()
    return list(db.scalars(select(Passkey)))


def finish(db: Session, user: User, settings: Settings, c: Ceremony, answer: Any) -> Passkey:
    return finish_registration(db, user, c.challenge_id, answer, "Laptop", settings, NOW)


def test_register_then_sign_in(
    db: Session, admin: User, settings: Settings, soft_passkey: SoftPasskey
) -> None:
    c = begin_registration(db, admin, settings, NOW)
    finish_registration(
        db, admin, c.challenge_id, soft_passkey.create(c.options), "Laptop", settings, NOW
    )
    s = begin_sign_in(db, settings, NOW)
    user = finish_sign_in(db, s.challenge_id, soft_passkey.get(s.options), settings, NOW)
    assert user.id == admin.id


def test_registration_options(
    db: Session, admin: User, settings: Settings, soft_passkey: SoftPasskey
) -> None:
    register(db, admin, settings, soft_passkey)
    c = begin_registration(db, admin, settings, NOW)
    options = c.options
    assert options["rp"] == {"id": "book.example.org", "name": "CLC Book"}
    assert base64url_to_bytes(options["user"]["id"]) == admin.handle
    assert options["user"]["name"] == options["user"]["displayName"] == "Test Admin"
    assert options["authenticatorSelection"]["userVerification"] == "required"
    assert options["authenticatorSelection"]["residentKey"] == "required"
    assert options["attestation"] == "none"
    (excluded,) = options["excludeCredentials"]
    assert base64url_to_bytes(excluded["id"]) == passkeys(db)[0].credential_id
    assert len(base64url_to_bytes(c.challenge_id)) == 32 and "=" not in c.challenge_id


def test_sign_in_options_name_no_one(db: Session, signed_up: SignedUp) -> None:
    options = begin_sign_in(db, signed_up.settings, NOW).options
    assert options["allowCredentials"] == []
    assert options["userVerification"] == "required"
    assert options["rpId"] == "book.example.org"


def use_challenge_twice(s: SignedUp) -> None:
    c = begin_sign_in(s.db, s.settings, NOW)
    answer = s.passkey.get(c.options)
    finish_sign_in(s.db, c.challenge_id, answer, s.settings, NOW)
    finish_sign_in(s.db, c.challenge_id, answer, s.settings, NOW)


def wait_six_minutes(s: SignedUp) -> None:
    s.sign_in(now=NOW + timedelta(minutes=6))


def sign_with_other_origin(s: SignedUp) -> None:
    s.passkey.origin = "https://evil.example.org"
    s.sign_in()


def sign_for_other_site(s: SignedUp) -> None:
    s.passkey.rp_id = "evil.example.org"
    s.sign_in()


def skip_user_verification(s: SignedUp) -> None:
    s.passkey.user_verified = False
    s.sign_in()


def name_another_user(s: SignedUp) -> None:
    s.passkey.user_handle = b"x" * 64
    s.sign_in()


def sign_with_unknown_key(s: SignedUp) -> None:
    s.sign_in(SoftPasskey(s.settings.rp_id, s.settings.public_origin))


def disable_user(s: SignedUp) -> None:
    s.user.disabled_at = NOW
    s.db.commit()
    s.sign_in()


@pytest.mark.parametrize(
    ("change", "code"),
    [
        (use_challenge_twice, "challenge_used_or_expired"),
        (wait_six_minutes, "challenge_used_or_expired"),
        (sign_with_other_origin, "not_verified"),
        (sign_for_other_site, "not_verified"),
        (skip_user_verification, "not_verified"),
        (name_another_user, "not_verified"),
        (sign_with_unknown_key, "unknown_passkey"),
        (disable_user, "account_disabled"),
    ],
)
def test_sign_in_refusals(
    change: Callable[[SignedUp], None], code: str, signed_up: SignedUp
) -> None:
    refused(code, lambda: change(signed_up))
    assert actions(signed_up.db)[-1] == ("sign_in_refused", code)


def test_a_refused_answer_uses_up_the_challenge(signed_up: SignedUp) -> None:
    s = signed_up
    c = begin_sign_in(s.db, s.settings, NOW)
    good = s.passkey.get(c.options)
    bad = good | {"response": good["response"] | {"signature": "AAAA"}}
    refused("not_verified", lambda: finish_sign_in(s.db, c.challenge_id, bad, s.settings, NOW))
    refused(
        "challenge_used_or_expired",
        lambda: finish_sign_in(s.db, c.challenge_id, good, s.settings, NOW),
    )


@pytest.mark.parametrize(
    "credential",
    [{}, {"id": 1}, {"id": "é", "rawId": "é", "type": "public-key", "response": {}}],
)
def test_nonsense_is_not_verified(signed_up: SignedUp, credential: dict[str, Any]) -> None:
    s = signed_up
    c = begin_sign_in(s.db, s.settings, NOW)
    refused(
        "not_verified",
        lambda: finish_sign_in(s.db, c.challenge_id, credential, s.settings, NOW),
    )


@pytest.mark.parametrize("challenge_id", ["", "nonsense", "é" * 43, "A" * 43, "\udcff"])
def test_nonsense_challenge_id(signed_up: SignedUp, challenge_id: str) -> None:
    s = signed_up
    refused(
        "challenge_used_or_expired",
        lambda: finish_sign_in(s.db, challenge_id, {}, s.settings, NOW),
    )


def test_counter_is_kept_and_may_not_go_backwards(signed_up: SignedUp) -> None:
    s = signed_up
    s.passkey.counter = 5
    s.sign_in(now=NOW + timedelta(minutes=1))
    (passkey,) = passkeys(s.db)
    assert passkey.sign_count == 5 and passkey.last_used_at == NOW + timedelta(minutes=1)
    for stale in (5, 4, 0):
        s.passkey.counter = stale
        refused("not_verified", s.sign_in)
        assert actions(s.db)[-1] == ("sign_in_refused", "sign_count")
    assert passkeys(s.db)[0].sign_count == 5
    s.passkey.counter = 6
    s.sign_in()
    assert passkeys(s.db)[0].sign_count == 6


def test_no_counter_is_fine(signed_up: SignedUp) -> None:
    signed_up.sign_in()
    signed_up.sign_in()


def test_a_challenge_serves_only_its_purpose(db: Session, signed_up: SignedUp) -> None:
    s = signed_up
    other = SoftPasskey(s.settings.rp_id, s.settings.public_origin)
    signing_in = begin_sign_in(db, s.settings, NOW)
    registering = begin_registration(db, s.user, s.settings, NOW)
    answer = other.create(registering.options)
    refused(
        "challenge_used_or_expired",
        lambda: finish_registration(
            db, s.user, signing_in.challenge_id, answer, "Phone", s.settings, NOW
        ),
    )
    refused(
        "challenge_used_or_expired",
        lambda: finish_sign_in(
            db, registering.challenge_id, s.passkey.get(registering.options), s.settings, NOW
        ),
    )
    # Neither wrong use spent them.
    finish(db, s.user, s.settings, registering, answer)
    finish_sign_in(db, signing_in.challenge_id, s.passkey.get(signing_in.options), s.settings, NOW)


def test_a_registration_challenge_serves_only_its_user(
    db: Session, admin: User, settings: Settings, soft_passkey: SoftPasskey
) -> None:
    other = make_user()
    db.add(other)
    db.commit()
    c = begin_registration(db, admin, settings, NOW)
    answer = soft_passkey.create(c.options)
    refused("challenge_used_or_expired", lambda: finish(db, other, settings, c, answer))
    assert finish(db, admin, settings, c, answer).user_id == admin.id


@pytest.mark.parametrize(
    ("switch", "value"),
    [
        ("origin", "https://evil.example.org"),
        ("rp_id", "evil.example.org"),
        ("user_verified", False),
    ],
)
def test_registration_refusals(
    db: Session,
    admin: User,
    settings: Settings,
    soft_passkey: SoftPasskey,
    switch: str,
    value: object,
) -> None:
    setattr(soft_passkey, switch, value)
    refused("not_verified", lambda: register(db, admin, settings, soft_passkey))
    assert passkeys(db) == []
    assert actions(db) == [("passkey_refused", "not_verified")]


def test_same_authenticator_cannot_register_twice(
    db: Session, admin: User, settings: Settings, soft_passkey: SoftPasskey, caplog: Any
) -> None:
    caplog.set_level(logging.DEBUG)
    register(db, admin, settings, soft_passkey)
    soft_passkey.reuse_credential = True
    with pytest.raises(AuthError) as e:
        register(db, admin, settings, soft_passkey)
    assert e.value.code == "passkey_exists"
    # MySQL's duplicate-key error quotes the value, so it must not travel with ours.
    assert e.value.__context__ is None and e.value.__cause__ is None
    assert len(passkeys(db)) == 1
    assert actions(db)[-1] == ("passkey_refused", "passkey_exists")


def test_disabled_user_cannot_register(
    db: Session, admin: User, settings: Settings, soft_passkey: SoftPasskey
) -> None:
    c = begin_registration(db, admin, settings, NOW)
    admin.disabled_at = NOW
    db.commit()
    refused(
        "account_disabled",
        lambda: finish(db, admin, settings, c, soft_passkey.create(c.options)),
    )
    refused("account_disabled", lambda: begin_registration(db, admin, settings, NOW))
    assert passkeys(db) == []


@pytest.mark.parametrize("label", ["", "   ", "x" * 81, "a\nb", "a\x00b", "a\x7fb", "\udcff"])
def test_bad_label_costs_nothing(
    db: Session, admin: User, settings: Settings, soft_passkey: SoftPasskey, label: str
) -> None:
    c = begin_registration(db, admin, settings, NOW)
    answer = soft_passkey.create(c.options)
    with pytest.raises(ValueError, match="label"):
        finish_registration(db, admin, c.challenge_id, answer, label, settings, NOW)
    finish(db, admin, settings, c, answer)


def test_label_is_trimmed(
    db: Session, admin: User, settings: Settings, soft_passkey: SoftPasskey
) -> None:
    register(db, admin, settings, soft_passkey, label=f"  {'é' * 80}\n")
    assert passkeys(db)[0].label == "é" * 80
    assert passkeys(db)[0].transports == ["internal", "hybrid"]


def test_expired_challenges_are_swept_up(db: Session, settings: Settings) -> None:
    begin_sign_in(db, settings, NOW)
    begin_sign_in(db, settings, NOW + timedelta(minutes=5))
    db.commit()
    assert len(db.scalars(select(Challenge)).all()) == 1


def test_setup_link_is_used_with_the_passkey(
    db: Session, admin: User, settings: Settings, soft_passkey: SoftPasskey
) -> None:
    token = create_setup_link(db, admin, NOW)

    def attempt(passkey: SoftPasskey) -> Passkey:
        user = find_setup_link(db, token, NOW)
        c = begin_registration(db, user, settings, NOW)
        return finish_registration(
            db,
            user,
            c.challenge_id,
            passkey.create(c.options),
            "Laptop",
            settings,
            NOW,
            setup_token=token,
        )

    soft_passkey.origin = "https://evil.example.org"
    refused("not_verified", lambda: attempt(soft_passkey))
    soft_passkey.origin = settings.public_origin
    assert find_setup_link(db, token, NOW).id == admin.id  # not burned
    attempt(SoftPasskey(settings.rp_id, settings.public_origin))
    db.rollback()  # it is already committed
    assert len(passkeys(db)) == 1
    assert [a for a, _ in actions(db)][-2:] == ["setup_link_used", "passkey_added"]
    refused("bad_setup_link", lambda: use_setup_link(db, token, NOW))


def test_failed_save_does_not_burn_the_setup_link(
    db: Session, admin: User, settings: Settings, soft_passkey: SoftPasskey
) -> None:
    register(db, admin, settings, soft_passkey)
    token = create_setup_link(db, admin, NOW)
    c = begin_registration(db, admin, settings, NOW)
    soft_passkey.reuse_credential = True
    refused(
        "passkey_exists",
        lambda: finish_registration(
            db,
            admin,
            c.challenge_id,
            soft_passkey.create(c.options),
            "Again",
            settings,
            NOW,
            setup_token=token,
        ),
    )
    assert use_setup_link(db, token, NOW).id == admin.id


def test_setup_link_of_another_user_is_refused_and_kept(
    db: Session, admin: User, settings: Settings, soft_passkey: SoftPasskey
) -> None:
    other = make_user()
    db.add(other)
    db.commit()
    token = create_setup_link(db, other, NOW)
    c = begin_registration(db, admin, settings, NOW)
    refused(
        "bad_setup_link",
        lambda: finish_registration(
            db,
            admin,
            c.challenge_id,
            soft_passkey.create(c.options),
            "Laptop",
            settings,
            NOW,
            setup_token=token,
        ),
    )
    assert passkeys(db) == []
    assert use_setup_link(db, token, NOW).id == other.id


def test_one_challenge_used_twice_at_once(
    engine: Engine, root_engine: Engine, signed_up: SignedUp
) -> None:
    s = signed_up
    c = begin_sign_in(s.db, s.settings, NOW)
    s.db.commit()
    answer = s.passkey.get(c.options)

    def attempt(session: Session) -> None:
        finish_sign_in(session, c.challenge_id, answer, s.settings, NOW)

    ends = race(engine, root_engine, "SELECT * FROM challenges FOR UPDATE", [attempt, attempt])
    assert ends == ["challenge_used_or_expired", "ok"]


def test_one_setup_link_used_twice_at_once(
    db: Session, engine: Engine, root_engine: Engine, admin: User, settings: Settings
) -> None:
    token = create_setup_link(db, admin, NOW)
    admin_id = admin.id

    def attempt() -> Callable[[Session], None]:
        passkey = SoftPasskey(settings.rp_id, settings.public_origin)
        c = begin_registration(db, admin, settings, NOW)
        db.commit()
        answer = passkey.create(c.options)

        def run(session: Session) -> None:
            user = session.get_one(User, admin_id)
            finish_registration(
                session, user, c.challenge_id, answer, "Laptop", settings, NOW, setup_token=token
            )

        return run

    ends = race(engine, root_engine, "SELECT * FROM setup_links FOR UPDATE", [attempt(), attempt()])
    assert ends == ["bad_setup_link", "ok"]
    assert len(passkeys(db)) == 1


def test_audit_log_and_errors_hold_no_secrets(
    db: Session, admin: User, settings: Settings, soft_passkey: SoftPasskey, caplog: Any
) -> None:
    caplog.set_level(logging.DEBUG)
    token = create_setup_link(db, admin, NOW)
    c = begin_registration(db, admin, settings, NOW)
    answer = soft_passkey.create(c.options)
    finish_registration(
        db,
        admin,
        c.challenge_id,
        answer,
        "Laptop",
        settings,
        NOW,
        setup_token=token,
        ip="203.0.113.9",
    )
    s = begin_sign_in(db, settings, NOW)
    finish_sign_in(db, s.challenge_id, soft_passkey.get(s.options), settings, NOW, ip="2001:db8::1")
    errors = []
    for call in (
        lambda: use_setup_link(db, token, NOW),
        lambda: finish(db, admin, settings, c, answer),
    ):
        with pytest.raises(AuthError) as e:
            call()
        errors.append(f"{e.value!s} {e.value!r}")

    db.rollback()
    entries = db.scalars(select(AuditEntry).order_by(AuditEntry.id)).all()
    assert [(e.action, e.ip) for e in entries] == [
        ("setup_link_created", None),
        ("setup_link_used", "203.0.113.9"),
        ("passkey_added", "203.0.113.9"),
        ("sign_in", "2001:db8::1"),
        ("setup_link_refused", None),
        ("passkey_refused", None),
    ]
    assert all(e.user_id == admin.id for e in entries[:4])
    written = str([row for row in db.execute(text("SELECT * FROM audit_log"))])
    written += caplog.text + "".join(errors)
    for secret in (token, c.challenge_id, c.options["challenge"], answer["id"]):
        assert secret not in written


def test_a_credential_without_a_user_handle_signs_in(signed_up: SignedUp) -> None:
    signed_up.passkey.send_user_handle = False
    assert signed_up.sign_in().id == signed_up.user.id


def test_counter_moved_by_another_sign_in_at_once(
    engine: Engine, root_engine: Engine, signed_up: SignedUp
) -> None:
    s = signed_up
    s.passkey.counter = 5

    def attempt() -> Callable[[Session], None]:
        c = begin_sign_in(s.db, s.settings, NOW)
        answer = s.passkey.get(c.options)

        def run(session: Session) -> None:
            finish_sign_in(session, c.challenge_id, answer, s.settings, NOW)

        return run

    attempts: list[Callable[[Session], object]] = [attempt(), attempt()]
    ends = race(engine, root_engine, "SELECT * FROM passkeys FOR UPDATE", attempts)
    assert ends == ["not_verified", "ok"]
    assert ("sign_in_refused", "sign_count_changed") in actions(s.db)


def test_a_setup_link_passkey_ends_the_users_sessions(
    db: Session, admin: User, settings: Settings, soft_passkey: SoftPasskey
) -> None:
    other = make_user()
    db.add(other)
    db.commit()
    mine = start_session(db, admin, "old device", NOW)
    theirs = start_session(db, other, "theirs", NOW)

    register(db, admin, settings, soft_passkey)  # added while signed in
    assert find_session(db, mine, NOW) is not None

    token = create_setup_link(db, admin, NOW)

    def attempt(passkey: SoftPasskey) -> None:
        c = begin_registration(db, admin, settings, NOW)
        finish_registration(
            db,
            admin,
            c.challenge_id,
            passkey.create(c.options),
            "New",
            settings,
            NOW,
            setup_token=token,
        )

    soft_passkey.reuse_credential = True
    refused("passkey_exists", lambda: attempt(soft_passkey))
    assert find_session(db, mine, NOW) is not None  # nothing was saved, so nothing ends

    attempt(SoftPasskey(settings.rp_id, settings.public_origin))
    db.rollback()  # it is already committed
    assert find_session(db, mine, NOW) is None
    assert find_session(db, theirs, NOW) is not None
