"""Registering passkeys and signing in with them.

A ceremony has two halves. The first makes a challenge and stores it. The second deletes it
and commits before looking at the answer, so each challenge gets one try, whatever the outcome.
"""

import json
import os
import re
import unicodedata
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, NoReturn

from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    options_to_json,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import (
    base64url_to_bytes,
    bytes_to_base64url,
    parse_authentication_credential_json,
    parse_registration_credential_json,
)
from webauthn.helpers.structs import (
    AttestationConveyancePreference,
    AuthenticationCredential,
    AuthenticatorSelectionCriteria,
    AuthenticatorTransport,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from clcbook.auth.tokens import check_session, end_all_sessions, take_setup_link
from clcbook.auth.transactions import changed_rows, lock_user, log, refuse, sweep
from clcbook.config import Settings
from clcbook.models import Challenge, Passkey, Purpose, RecoveryCode, User

RP_NAME = "CLC Book"
CHALLENGE_LIFE = timedelta(minutes=5)
MAX_LABEL = 80
_CHALLENGE_ID = re.compile(r"[A-Za-z0-9_-]{43}")  # 32 bytes, unpadded base64url
_MAX_CREDENTIAL_ID = 1023  # WebAuthn's limit, and the column's
_MAX_PUBLIC_KEY = 65535  # the column's
_DUPLICATE_KEY = 1062


@dataclass(frozen=True)
class Ceremony:
    challenge_id: str
    options: dict[str, Any]  # for navigator.credentials, with bytes in base64url


def clean_label(label: str, max_length: int = MAX_LABEL) -> str:
    """The label, or other short name, as it will be stored. ValueError if it will not do."""
    label = label.strip()
    # Cs is half a character, which the database cannot take.
    if not 1 <= len(label) <= max_length or any(
        unicodedata.category(c) in ("Cc", "Cs") for c in label
    ):
        raise ValueError(f"a label needs 1 to {max_length} characters and no control characters")
    return label


def _new_challenge(
    db: Session, purpose: Purpose, user_id: int | None, now: datetime
) -> tuple[str, bytes]:
    sweep(db, Challenge.id, Challenge.expires_at <= now)
    row_id, challenge = os.urandom(32), os.urandom(32)
    db.add(
        Challenge(
            id=row_id,
            user_id=user_id,
            purpose=purpose,
            challenge=challenge,
            expires_at=now + CHALLENGE_LIFE,
        )
    )
    db.commit()
    return bytes_to_base64url(row_id), challenge


def _consume_challenge(
    db: Session, challenge_id: str, purpose: Purpose, user_id: int | None, now: datetime
) -> bytes | None:
    """Deletes the challenge, commits, and returns it; None if it was not there to delete.

    One made for another purpose or user is not there, and stays for its owner.
    """
    if not _CHALLENGE_ID.fullmatch(challenge_id):
        return None
    conditions = (
        Challenge.id == base64url_to_bytes(challenge_id),
        Challenge.purpose == purpose,
        Challenge.user_id == user_id,  # "IS NULL" when there is none
        Challenge.expires_at > now,
    )
    challenge = db.scalar(select(Challenge.challenge).where(*conditions))
    # The row never changes, so what was read is good if this request is the one to delete it.
    if challenge is None or changed_rows(db, delete(Challenge).where(*conditions)) != 1:
        return None
    db.commit()
    return challenge


def begin_registration(
    db: Session, user: User, settings: Settings, now: datetime, *, ip: str | None = None
) -> Ceremony:
    user_id, handle, name = user.id, user.handle, user.display_name
    if user.disabled_at is not None:
        refuse(db, "passkey_refused", "account_disabled", user_id, ip, now)
    existing = db.execute(
        select(Passkey.credential_id, Passkey.transports).where(Passkey.user_id == user_id)
    ).all()
    challenge_id, challenge = _new_challenge(db, Purpose.REGISTER, user_id, now)
    options = generate_registration_options(
        rp_id=settings.rp_id,
        rp_name=RP_NAME,
        user_id=handle,
        user_name=name,
        user_display_name=name,
        challenge=challenge,
        attestation=AttestationConveyancePreference.NONE,
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED,
            user_verification=UserVerificationRequirement.REQUIRED,
        ),
        exclude_credentials=[
            PublicKeyCredentialDescriptor(
                id=credential_id, transports=[AuthenticatorTransport(t) for t in transports]
            )
            for credential_id, transports in existing
        ],
    )
    return Ceremony(challenge_id, json.loads(options_to_json(options)))


def finish_registration(
    db: Session,
    user: User,
    challenge_id: str,
    credential: dict[str, Any],
    label: str,
    settings: Settings,
    now: datetime,
    *,
    setup_token: str | None = None,
    session_token: str | None = None,
    ip: str | None = None,
    commit: bool = True,
) -> Passkey:
    """Saves the new passkey.

    With `setup_token`, the link is used up, the user's sessions are ended and their recovery
    code is deleted in the same commit that saves the passkey: none happens without the others,
    and of two attempts with one link only one succeeds. Raises ValueError for a label that will
    not do, before anything is used up. With `session_token`, the passkey is saved only if that
    session is still there. With `commit=False` the caller must commit, and holds the user's
    lock until then; the challenge stays used up either way.
    """
    label = clean_label(label)
    user_id = user.id

    def no(code: str) -> NoReturn:
        refuse(db, "passkey_refused", code, user_id, ip, now)

    if user.disabled_at is not None:
        no("account_disabled")
    challenge = _consume_challenge(db, challenge_id, Purpose.REGISTER, user_id, now)
    if challenge is None:
        no("challenge_used_or_expired")

    try:
        parsed = parse_registration_credential_json(credential)
        verified = verify_registration_response(
            credential=parsed,
            expected_challenge=challenge,
            expected_rp_id=settings.rp_id,
            expected_origin=settings.public_origin,
            require_user_verification=True,
        )
    except Exception:
        # The library fails in many ways on hostile input, and its messages quote it.
        verified = None
    if (
        verified is None
        or len(verified.credential_id) > _MAX_CREDENTIAL_ID
        or len(verified.credential_public_key) > _MAX_PUBLIC_KEY
    ):
        no("not_verified")

    disabled_at = lock_user(db, user_id)
    if session_token is not None:
        check_session(db, "passkey_refused", user_id, session_token, disabled_at, now, ip)
    if disabled_at is not None:
        no("account_disabled")
    if setup_token is not None and take_setup_link(db, setup_token, now, ip=ip).id != user_id:
        no("bad_setup_link")  # the rollback in there gives the link back

    passkey = Passkey(
        user_id=user_id,
        credential_id=verified.credential_id,
        public_key=verified.credential_public_key,
        sign_count=verified.sign_count,
        label=label,
        transports=list(dict.fromkeys(t.value for t in parsed.response.transports or [])),
        created_at=now,
    )
    db.add(passkey)
    duplicate = False
    try:
        db.flush()
    except IntegrityError as error:
        if error.orig is None or error.orig.args[0] != _DUPLICATE_KEY:
            raise
        duplicate = True
    if duplicate:
        # Outside the except block: MySQL's message quotes the credential id.
        no("passkey_exists")
    if setup_token is not None:
        # A setup link is how a lost device is replaced, so whatever it signed in is ended, and
        # a recovery code that may have been lost with it stops working.
        changed_rows(db, delete(RecoveryCode).where(RecoveryCode.user_id == user_id))
        end_all_sessions(db, user_id)
        log(db, "setup_link_used", user_id, ip)
    log(db, "passkey_added", user_id, ip, {"passkey_id": str(passkey.id)})
    if commit:
        db.commit()
    return passkey


def delete_passkey(
    db: Session,
    user: User,
    passkey_id: int,
    session_token: str,
    now: datetime,
    *,
    ip: str | None = None,
) -> None:
    """Removes one of the user's own passkeys, but never their last.

    The same commit ends the user's sessions other than `session_token`'s, so that a device
    whose passkey is removed does not stay signed in.
    """
    user_id = user.id
    # Held until the commit, so that two removals cannot each leave the other's passkey.
    disabled_at = lock_user(db, user_id)
    check_session(db, "passkey_refused", user_id, session_token, disabled_at, now, ip)
    owned = db.scalars(select(Passkey.id).where(Passkey.user_id == user_id)).all()
    if passkey_id not in owned:
        refuse(db, "passkey_refused", "not_found", user_id, ip, now)
    if len(owned) == 1:
        refuse(db, "passkey_refused", "last_passkey", user_id, ip, now)
    changed_rows(db, delete(Passkey).where(Passkey.id == passkey_id, Passkey.user_id == user_id))
    # Sessions are not tied to passkeys, so all but the one asking are ended.
    end_all_sessions(db, user_id, keep=session_token)
    log(db, "passkey_removed", user_id, ip, {"passkey_id": str(passkey_id)})
    db.commit()


def begin_sign_in(db: Session, settings: Settings, now: datetime) -> Ceremony:
    """No user is named: the authenticator offers the passkeys it holds for this site."""
    challenge_id, challenge = _new_challenge(db, Purpose.SIGN_IN, None, now)
    options = generate_authentication_options(
        rp_id=settings.rp_id,
        challenge=challenge,
        allow_credentials=[],
        user_verification=UserVerificationRequirement.REQUIRED,
    )
    return Ceremony(challenge_id, json.loads(options_to_json(options)))


def _verified_count(
    credential: AuthenticationCredential,
    challenge: bytes,
    passkey: Passkey,
    current_count: int,
    settings: Settings,
) -> int | None:
    """The authenticator's counter if the answer passes every check, else None."""
    try:
        return verify_authentication_response(
            credential=credential,
            expected_challenge=challenge,
            expected_rp_id=settings.rp_id,
            expected_origin=settings.public_origin,
            credential_public_key=passkey.public_key,
            credential_current_sign_count=current_count,
            require_user_verification=True,
        ).new_sign_count
    except Exception:
        return None


def finish_sign_in(
    db: Session,
    challenge_id: str,
    credential: dict[str, Any],
    settings: Settings,
    now: datetime,
    *,
    ip: str | None = None,
    commit: bool = True,
) -> User:
    """Who signed in. With `commit=False` the caller must commit, and holds the user's lock
    until then; the challenge stays used up either way.
    """

    def no(code: str, user_id: int | None = None, reason: str | None = None) -> NoReturn:
        refuse(db, "sign_in_refused", code, user_id, ip, now, reason=reason)

    challenge = _consume_challenge(db, challenge_id, Purpose.SIGN_IN, None, now)
    if challenge is None:
        no("challenge_used_or_expired")
    try:
        parsed = parse_authentication_credential_json(credential)
    except Exception:
        parsed = None
    if parsed is None:
        no("not_verified")
    passkey = db.scalar(select(Passkey).where(Passkey.credential_id == parsed.raw_id))
    if passkey is None:
        no("unknown_passkey")
    user = db.get_one(User, passkey.user_id)
    user_id, passkey_id, old_count = user.id, passkey.id, passkey.sign_count

    new_count = _verified_count(parsed, challenge, passkey, old_count, settings)
    if new_count is None:
        # Say so in the log if only the counter is wrong: it may mean the key was copied.
        stale = old_count and _verified_count(parsed, challenge, passkey, 0, settings) is not None
        no("not_verified", user_id, "sign_count" if stale else None)
    if parsed.response.user_handle not in (None, user.handle):
        no("not_verified", user_id)

    # Checked again under the lock: the passkey may have been removed, or the account
    # disabled, since they were read.
    disabled_at = lock_user(db, user_id)
    if db.scalar(select(Passkey.id).where(Passkey.id == passkey_id)) is None:
        no("unknown_passkey", user_id)
    if disabled_at is not None:
        no("account_disabled", user_id)
    # Only if the counter is still the one checked against: another sign-in may have moved it.
    saved = changed_rows(
        db,
        update(Passkey)
        .where(Passkey.id == passkey_id, Passkey.sign_count == old_count)
        .values(sign_count=new_count, last_used_at=now),
    )
    if saved != 1:
        no("not_verified", user_id, "sign_count_changed")
    log(db, "sign_in", user_id, ip, {"passkey_id": str(passkey_id)})
    if commit:
        db.commit()
    return user
