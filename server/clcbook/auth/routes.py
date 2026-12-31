"""Setting up, signing in, passkeys, and recovery codes over HTTP."""

import json
from collections.abc import Callable
from datetime import UTC, datetime
from functools import partial
from ipaddress import ip_address
from typing import Annotated, Any

from fastapi import APIRouter, Path, Request, Response
from pydantic import AfterValidator, BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from clcbook.auth.guard import (
    COOKIE,
    clear_session_cookie,
    public,
    require,
    set_session_cookie,
    user_key,
)
from clcbook.auth.passkeys import (
    Ceremony,
    begin_registration,
    begin_sign_in,
    clean_label,
    delete_passkey,
    finish_registration,
    finish_sign_in,
)
from clcbook.auth.sessions import (
    end_session,
    log_session_ended,
    replace_session,
    sweep_sessions,
)
from clcbook.auth.tokens import (
    confirm_recovery_code,
    find_setup_link,
    issue_recovery_code,
    needs_recovery_code,
    use_recovery_code,
)
from clcbook.config import Settings
from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.models import Passkey, Role, User

# Far more than a browser sends for a passkey with no attestation.
MAX_CREDENTIAL = 64 * 1024

router = APIRouter(prefix="/api")
SignedIn = Annotated[User, require()]


class _Request(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")


def _credential(*fields: str) -> AfterValidator:
    """The general shape of what the browser sends. py_webauthn checks the rest."""

    def check(value: dict[str, Any]) -> dict[str, Any]:
        response = value.get("response")
        if not (
            isinstance(value.get("id"), str)
            and isinstance(value.get("rawId"), str)
            and value.get("type") == "public-key"
            and isinstance(response, dict)
            and all(isinstance(response.get(name), str) for name in fields)
        ):
            raise ValueError("not a credential")
        try:
            size = len(json.dumps(value))
        except RecursionError:
            raise ValueError("nested too deeply") from None
        if size > MAX_CREDENTIAL:
            raise ValueError("too large")
        return value

    return AfterValidator(check)


NewCredential = Annotated[dict[str, Any], _credential("clientDataJSON", "attestationObject")]
UsedCredential = Annotated[
    dict[str, Any], _credential("clientDataJSON", "authenticatorData", "signature")
]
Token = Annotated[str, Field(max_length=100)]
ChallengeId = Annotated[str, Field(max_length=100)]
Code = Annotated[str, Field(max_length=100)]
# Generous, so that a label that is merely too long is answered with invalid_label.
Label = Annotated[str, Field(max_length=1000)]


class TokenBody(_Request):
    token: Token


class RegistrationBody(_Request):
    challenge_id: ChallengeId
    credential: NewCredential
    label: Label


class SetupBody(RegistrationBody):
    token: Token


class SignInBody(_Request):
    challenge_id: ChallengeId
    credential: UsedCredential


class CodeBody(_Request):
    code: Code


class CeremonyOut(BaseModel):
    challenge_id: str
    options: dict[str, Any]


class SetupCeremonyOut(CeremonyOut):
    display_name: str


class Me(BaseModel):
    user_key: str
    display_name: str
    role: Role
    passkey_count: int
    needs_recovery_code: bool


class PasskeyOut(BaseModel):
    id: int
    label: str
    created_at: datetime
    last_used_at: datetime | None


class CodeOut(BaseModel):
    code: str


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def _address(text: str) -> str | None:
    """The IP address in its usual form, or None if this is not one."""
    # "%" starts an IPv6 zone, after which any text at all is accepted.
    if "%" in text:
        return None
    try:
        return str(ip_address(text))
    except ValueError:
        return None


def client_ip(request: Request) -> str | None:
    """The visitor's address, for the log only. Anyone can send the header."""
    claimed = request.headers.getlist("cf-connecting-ip")
    address = _address(claimed[0]) if len(claimed) == 1 else None
    if address is None and request.client:
        # Checked too: behind a proxy this may come from a header as well.
        address = _address(request.client.host)
    return address


def _session_token(request: Request) -> str:
    """The token of the session asking, on a route where the guard has checked there is one."""
    return request.cookies[COOKIE]


def _label(label: str) -> str:
    """Checked before anything is looked up or used up."""
    try:
        return clean_label(label)
    except ValueError:
        raise ApiError(422, "invalid_label") from None


def _ceremony(ceremony: Ceremony) -> CeremonyOut:
    return CeremonyOut(challenge_id=ceremony.challenge_id, options=ceremony.options)


def _me(db: Session, user: User) -> Me:
    passkeys = db.scalar(select(func.count()).where(Passkey.user_id == user.id))
    return Me(
        user_key=user_key(user),
        display_name=user.display_name,
        role=user.role,
        passkey_count=passkeys or 0,
        needs_recovery_code=needs_recovery_code(db, user),
    )


def _passkey(passkey: Passkey) -> PasskeyOut:
    return PasskeyOut(
        id=passkey.id,
        label=passkey.label,
        created_at=passkey.created_at,
        last_used_at=passkey.last_used_at,
    )


def _signed_in(
    request: Request,
    response: Response,
    db: Session,
    now: datetime,
    prove: Callable[[], User],
) -> Me:
    """Signs this browser in as the user that `prove` establishes, all in one transaction.

    `prove` leaves it open, holding the user's lock, so whatever it used up is used up only if
    the new session is saved. A session the browser already carried is ended with it, so no
    token survives a change of identity. The cookie is set only after the commit.
    """
    ip = client_ip(request)
    sweep_sessions(db, now)  # before any lock is held
    user = prove()
    agent = request.headers.get("user-agent", "")
    token, other = replace_session(db, user, request.cookies.get(COOKIE), agent, now, ip=ip)
    me = _me(db, user)  # read now, so that nothing can fail once the commit is made
    db.commit()
    if other is not None:
        log_session_ended(db, other, ip)
    set_session_cookie(response, token)
    return me


@router.post("/setup/options", dependencies=[public()])
def setup_options(body: TokenBody, request: Request, db: DbSession) -> SetupCeremonyOut:
    now, ip = datetime.now(UTC), client_ip(request)
    user = find_setup_link(db, body.token, now, ip=ip)
    ceremony = begin_registration(db, user, _settings(request), now, ip=ip)
    return SetupCeremonyOut(
        challenge_id=ceremony.challenge_id,
        options=ceremony.options,
        display_name=user.display_name,
    )


@router.post("/setup/verify", dependencies=[public()])
def setup_verify(body: SetupBody, request: Request, response: Response, db: DbSession) -> Me:
    label = _label(body.label)
    now, ip = datetime.now(UTC), client_ip(request)

    def prove() -> User:
        user = find_setup_link(db, body.token, now, ip=ip)
        # This ends every session the user had, so the new one is started after it.
        finish_registration(
            db,
            user,
            body.challenge_id,
            body.credential,
            label,
            _settings(request),
            now,
            setup_token=body.token,
            ip=ip,
            commit=False,
        )
        return user

    return _signed_in(request, response, db, now, prove)


@router.post("/auth/options", dependencies=[public()])
def sign_in_options(request: Request, db: DbSession) -> CeremonyOut:
    return _ceremony(begin_sign_in(db, _settings(request), datetime.now(UTC)))


@router.post("/auth/verify", dependencies=[public()])
def sign_in_verify(body: SignInBody, request: Request, response: Response, db: DbSession) -> Me:
    now = datetime.now(UTC)
    prove = partial(
        finish_sign_in,
        db,
        body.challenge_id,
        body.credential,
        _settings(request),
        now,
        ip=client_ip(request),
        commit=False,
    )
    return _signed_in(request, response, db, now, prove)


@router.post("/auth/recover", dependencies=[public()])
def recover(body: CodeBody, request: Request, response: Response, db: DbSession) -> Me:
    now = datetime.now(UTC)
    # This ends every session the user had, so the new one is started after it.
    prove = partial(use_recovery_code, db, body.code, now, ip=client_ip(request), commit=False)
    return _signed_in(request, response, db, now, prove)


@router.post("/auth/sign-out", status_code=204, dependencies=[public()])
def sign_out(request: Request, response: Response, db: DbSession) -> None:
    token = request.cookies.get(COOKIE)
    if token:
        end_session(db, token, ip=client_ip(request))
    clear_session_cookie(response)
    # The photos that the browser keeps for a year. Not its storage: words that could not be sent
    # yet are in there.
    response.headers["Clear-Site-Data"] = '"cache"'


@router.get("/me")
def me(db: DbSession, user: SignedIn) -> Me:
    return _me(db, user)


@router.get("/passkeys")
def list_passkeys(db: DbSession, user: SignedIn) -> list[PasskeyOut]:
    own = select(Passkey).where(Passkey.user_id == user.id).order_by(Passkey.id)
    return [_passkey(passkey) for passkey in db.scalars(own)]


@router.post("/passkeys/options")
def passkey_options(request: Request, db: DbSession, user: SignedIn) -> CeremonyOut:
    ceremony = begin_registration(
        db, user, _settings(request), datetime.now(UTC), ip=client_ip(request)
    )
    return _ceremony(ceremony)


@router.post("/passkeys/verify")
def passkey_verify(
    body: RegistrationBody, request: Request, db: DbSession, user: SignedIn
) -> PasskeyOut:
    passkey = finish_registration(
        db,
        user,
        body.challenge_id,
        body.credential,
        _label(body.label),
        _settings(request),
        datetime.now(UTC),
        session_token=_session_token(request),
        ip=client_ip(request),
    )
    return _passkey(passkey)


@router.delete("/passkeys/{passkey_id}", status_code=204)
def remove_passkey(
    passkey_id: Annotated[int, Path(ge=1, lt=2**63)],
    request: Request,
    db: DbSession,
    user: SignedIn,
) -> None:
    session = _session_token(request)
    delete_passkey(db, user, passkey_id, session, datetime.now(UTC), ip=client_ip(request))


@router.post("/recovery-code")
def new_recovery_code(request: Request, db: DbSession, user: SignedIn) -> CodeOut:
    session = _session_token(request)
    code = issue_recovery_code(
        db, user, datetime.now(UTC), session_token=session, ip=client_ip(request)
    )
    return CodeOut(code=code)


@router.post("/recovery-code/confirm", status_code=204)
def confirm(body: CodeBody, request: Request, db: DbSession, user: SignedIn) -> None:
    confirm_recovery_code(
        db,
        user,
        body.code,
        datetime.now(UTC),
        session_token=_session_token(request),
        ip=client_ip(request),
    )
