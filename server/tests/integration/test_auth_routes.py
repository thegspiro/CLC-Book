"""The sign-in routes, through HTTP, against a real database."""

import json
import logging
import threading
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from typing import Annotated, Any

import httpx
import pytest
import uvicorn
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select, text
from sqlalchemy.orm import Session
from webauthn.helpers import base64url_to_bytes

from clcbook.app import create_app
from clcbook.auth.guard import COOKIE, require
from clcbook.auth.tokens import create_setup_link
from clcbook.config import Settings
from clcbook.models import AuditEntry, LoginSession, Passkey, RecoveryCode, Role, SetupLink, User
from tests.factories import ORIGIN
from tests.integration.conftest import actions, make_user, register, wait_for_lock_waits
from tests.soft_passkey import SoftPasskey

Response = Any  # an httpx.Response; TestClient's own methods are untyped


@pytest.fixture
def app(db: Session, settings: Settings) -> Iterator[FastAPI]:
    app = create_app(settings)
    yield app
    app.state.engine.dispose()


def browser(app: FastAPI) -> TestClient:
    return TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN})


@pytest.fixture
def client(app: FastAPI) -> TestClient:
    return browser(app)


@pytest.fixture
def other_client(app: FastAPI) -> TestClient:
    return browser(app)


def new_link(db: Session, user: User) -> str:
    token = create_setup_link(db, user, datetime.now(UTC))
    db.rollback()
    return token


@pytest.fixture
def setup_token(db: Session, admin: User) -> str:
    return new_link(db, admin)


def setup_body(
    client: TestClient, token: str, passkey: SoftPasskey, label: str = "Laptop"
) -> dict[str, Any]:
    options = client.post("/api/setup/options", json={"token": token}).json()
    return {
        "token": token,
        "challenge_id": options["challenge_id"],
        "credential": passkey.create(options["options"]),
        "label": label,
    }


def complete_setup_response(client: TestClient, token: str, passkey: SoftPasskey) -> Response:
    response = client.post("/api/setup/verify", json=setup_body(client, token, passkey))
    assert response.status_code == 200, response.text
    return response


def complete_setup(client: TestClient, token: str, passkey: SoftPasskey) -> dict[str, Any]:
    me: dict[str, Any] = complete_setup_response(client, token, passkey).json()
    return me


def sign_in(client: TestClient, passkey: SoftPasskey) -> Response:
    options = client.post("/api/auth/options").json()
    body = {
        "challenge_id": options["challenge_id"],
        "credential": passkey.get(options["options"]),
    }
    return client.post("/api/auth/verify", json=body)


def add_passkey(client: TestClient, passkey: SoftPasskey, label: str = "Phone") -> Response:
    options = client.post("/api/passkeys/options").json()
    body = {
        "challenge_id": options["challenge_id"],
        "credential": passkey.create(options["options"]),
        "label": label,
    }
    return client.post("/api/passkeys/verify", json=body)


@pytest.fixture
def signed_in(client: TestClient, setup_token: str, soft_passkey: SoftPasskey) -> TestClient:
    complete_setup(client, setup_token, soft_passkey)
    return client


@pytest.fixture
def own_id(signed_in: TestClient) -> int:
    passkey_id: int = signed_in.get("/api/passkeys").json()[0]["id"]
    return passkey_id


@pytest.fixture
def other_user(db: Session) -> User:
    user = make_user(display_name="Someone Else", role=Role.REVIEWER)
    db.add(user)
    db.commit()
    return user


@pytest.fixture
def other_users_id(db: Session, other_user: User, settings: Settings) -> int:
    passkey = register(db, other_user, settings, SoftPasskey(settings.rp_id, ORIGIN))
    return passkey.id


def count(db: Session, model: type) -> int:
    db.rollback()
    return db.scalar(select(func.count()).select_from(model)) or 0


def with_token(app: FastAPI, token: str) -> TestClient:
    client = browser(app)
    client.headers["Cookie"] = f"{COOKIE}={token}"
    return client


def assert_refused(response: Response, status: int, code: str) -> None:
    assert (response.status_code, response.json()) == (status, {"error": code})


def test_full_setup_then_sign_in_elsewhere(
    client: TestClient,
    other_client: TestClient,
    setup_token: str,
    soft_passkey: SoftPasskey,
    db: Session,
    admin: User,
) -> None:
    me = complete_setup(client, setup_token, soft_passkey)
    key = me.pop("user_key")  # the random handle, used only to keep viewing choices apart
    assert "=" not in key and base64url_to_bytes(key) == admin.handle
    assert me == {
        "display_name": "Test Admin",
        "role": "admin",
        "passkey_count": 1,
        "needs_recovery_code": True,
    }
    assert client.get("/api/me").json() == me | {"user_key": key}
    assert sign_in(other_client, soft_passkey).status_code == 200
    assert other_client.get("/api/me").status_code == 200
    assert count(db, LoginSession) == 2
    assert [a for a, _ in actions(db)].count("setup_link_used") == 1


def test_setup_options_name_the_person_and_leave_the_link_usable(
    client: TestClient, setup_token: str, db: Session
) -> None:
    for _ in range(2):
        body = client.post("/api/setup/options", json={"token": setup_token}).json()
        assert set(body) == {"challenge_id", "options", "display_name"}
        assert body["display_name"] == "Test Admin"
    db.rollback()
    assert db.scalars(select(SetupLink.used_at)).one() is None


def test_setup_link_works_once(
    client: TestClient, setup_token: str, soft_passkey: SoftPasskey
) -> None:
    body = setup_body(client, setup_token, soft_passkey)
    assert client.post("/api/setup/verify", json=body).status_code == 200
    assert_refused(client.post("/api/setup/verify", json=body), 400, "bad_setup_link")
    assert_refused(
        client.post("/api/setup/options", json={"token": setup_token}), 400, "bad_setup_link"
    )


def test_cookie_flags(client: TestClient, setup_token: str, soft_passkey: SoftPasskey) -> None:
    cookie = complete_setup_response(client, setup_token, soft_passkey).headers["set-cookie"]
    assert cookie.startswith("__Host-clc_session=")
    flags = ("Secure", "HttpOnly", "SameSite=lax", "Path=/", "Max-Age=2592000")
    assert all(flag in cookie for flag in flags)
    assert "domain" not in cookie.lower()


def test_reading_me_refreshes_the_cookie(signed_in: TestClient) -> None:
    token = signed_in.cookies[COOKIE]
    cookie = signed_in.get("/api/me").headers["set-cookie"]
    assert cookie.startswith(f"{COOKIE}={token};")
    assert "Max-Age=2592000" in cookie and "Secure" in cookie


def test_signed_out_cookie_stops_working(signed_in: TestClient, app: FastAPI, db: Session) -> None:
    old = signed_in.cookies[COOKIE]
    response = signed_in.post("/api/auth/sign-out")
    assert response.status_code == 204
    assert "Max-Age=0" in response.headers["set-cookie"]
    assert COOKIE not in signed_in.cookies
    assert_refused(with_token(app, old).get("/api/me"), 401, "not_signed_in")
    assert signed_in.post("/api/auth/sign-out").status_code == 204
    assert with_token(app, old).post("/api/auth/sign-out").status_code == 204
    assert [a for a, _ in actions(db)].count("session_ended") == 1


def carrying_a_session(
    how: str, client: TestClient, db: Session, admin: User, passkey: SoftPasskey
) -> Response:
    if how == "sign_in":
        return sign_in(client, passkey)
    if how == "recover":
        code = client.post("/api/recovery-code").json()["code"]
        return client.post("/api/auth/recover", json={"code": code})
    new_device = SoftPasskey(passkey.rp_id, passkey.origin)  # one the site does not know
    return complete_setup_response(client, new_link(db, admin), new_device)


@pytest.mark.parametrize("how", ["sign_in", "recover", "setup"])
def test_a_session_token_never_survives_a_change_of_identity(
    signed_in: TestClient,
    app: FastAPI,
    db: Session,
    admin: User,
    soft_passkey: SoftPasskey,
    how: str,
) -> None:
    old = signed_in.cookies[COOKIE]
    assert carrying_a_session(how, signed_in, db, admin, soft_passkey).status_code == 200
    assert signed_in.cookies[COOKIE] != old
    assert_refused(with_token(app, old).get("/api/me"), 401, "not_signed_in")
    assert count(db, LoginSession) == 1


def test_signing_in_as_someone_else_ends_the_session_carried(
    signed_in: TestClient,
    app: FastAPI,
    db: Session,
    other_user: User,
    settings: Settings,
) -> None:
    theirs = SoftPasskey(settings.rp_id, ORIGIN)
    register(db, other_user, settings, theirs)
    old = signed_in.cookies[COOKIE]
    assert sign_in(signed_in, theirs).json()["display_name"] == "Someone Else"
    assert_refused(with_token(app, old).get("/api/me"), 401, "not_signed_in")


def test_recovery_signs_in_and_asks_for_a_new_code(
    signed_in: TestClient, other_client: TestClient, app: FastAPI
) -> None:
    old = signed_in.cookies[COOKIE]
    code = signed_in.post("/api/recovery-code").json()["code"]
    assert signed_in.post("/api/recovery-code/confirm", json={"code": code}).status_code == 204
    assert signed_in.get("/api/me").json()["needs_recovery_code"] is False
    response = other_client.post("/api/auth/recover", json={"code": code.lower()})
    assert response.status_code == 200
    assert response.json()["needs_recovery_code"] is True
    assert other_client.get("/api/me").status_code == 200
    assert_refused(with_token(app, old).get("/api/me"), 401, "not_signed_in")
    assert_refused(
        other_client.post("/api/auth/recover", json={"code": code}), 400, "bad_recovery_code"
    )


def test_confirming_takes_the_current_code(signed_in: TestClient) -> None:
    old = signed_in.post("/api/recovery-code").json()["code"]
    signed_in.post("/api/recovery-code")
    for wrong in (old, "nonsense", ""):
        response = signed_in.post("/api/recovery-code/confirm", json={"code": wrong})
        assert_refused(response, 400, "bad_recovery_code")
    assert_refused(signed_in.post("/api/recovery-code/confirm"), 422, "invalid_request")
    assert signed_in.get("/api/me").json()["needs_recovery_code"] is True


def test_a_setup_link_passkey_deletes_the_recovery_code(
    signed_in: TestClient, other_client: TestClient, db: Session, admin: User, settings: Settings
) -> None:
    code = signed_in.post("/api/recovery-code").json()["code"]
    signed_in.post("/api/recovery-code/confirm", json={"code": code})
    fresh = SoftPasskey(settings.rp_id, ORIGIN)
    me = complete_setup(other_client, new_link(db, admin), fresh)
    assert me["needs_recovery_code"] is True
    assert count(db, RecoveryCode) == 0
    assert_refused(
        other_client.post("/api/auth/recover", json={"code": code}), 400, "bad_recovery_code"
    )


def test_a_refused_setup_keeps_the_recovery_code(
    signed_in: TestClient, db: Session, admin: User, soft_passkey: SoftPasskey
) -> None:
    signed_in.post("/api/recovery-code")
    token = new_link(db, admin)
    soft_passkey.reuse_credential = True
    body = setup_body(signed_in, token, soft_passkey)
    assert_refused(signed_in.post("/api/setup/verify", json=body), 409, "passkey_exists")
    assert count(db, RecoveryCode) == 1


def test_adding_a_passkey_while_signed_in_keeps_the_code_and_sessions(
    signed_in: TestClient, settings: Settings
) -> None:
    code = signed_in.post("/api/recovery-code").json()["code"]
    signed_in.post("/api/recovery-code/confirm", json={"code": code})
    response = add_passkey(signed_in, SoftPasskey(settings.rp_id, ORIGIN), "  Phone ")
    assert response.status_code == 200
    assert response.json()["label"] == "Phone"
    me = signed_in.get("/api/me").json()
    assert (me["passkey_count"], me["needs_recovery_code"]) == (2, False)


def test_passkey_list_shows_only_own_and_only_these_fields(
    signed_in: TestClient, other_users_id: int
) -> None:
    [passkey] = signed_in.get("/api/passkeys").json()
    assert set(passkey) == {"id", "label", "created_at", "last_used_at"}
    assert passkey["label"] == "Laptop" and passkey["last_used_at"] is None
    assert datetime.fromisoformat(passkey["created_at"]).utcoffset() is not None


def test_cannot_remove_last_or_someone_elses_passkey(
    signed_in: TestClient, own_id: int, other_users_id: int, db: Session
) -> None:
    assert_refused(signed_in.delete(f"/api/passkeys/{own_id}"), 409, "last_passkey")
    for unknown in (other_users_id, 999_999):
        assert_refused(signed_in.delete(f"/api/passkeys/{unknown}"), 404, "not_found")
    for impossible in ("0", "-1", "one", str(10**30)):
        assert_refused(signed_in.delete(f"/api/passkeys/{impossible}"), 422, "invalid_request")
    assert count(db, Passkey) == 2


def test_removing_a_passkey_is_recorded(
    signed_in: TestClient, own_id: int, settings: Settings, db: Session
) -> None:
    add_passkey(signed_in, SoftPasskey(settings.rp_id, ORIGIN))
    response = signed_in.delete(f"/api/passkeys/{own_id}")
    assert (response.status_code, response.content) == (204, b"")
    assert count(db, Passkey) == 1
    entry = db.scalars(select(AuditEntry).where(AuditEntry.action == "passkey_removed")).one()
    assert entry.detail == {"passkey_id": str(own_id)}


def test_two_deletes_at_once_leave_one_passkey(
    signed_in: TestClient,
    app: FastAPI,
    settings: Settings,
    db: Session,
    admin: User,
    engine: Engine,
    root_engine: Engine,
) -> None:
    add_passkey(signed_in, SoftPasskey(settings.rp_id, ORIGIN))
    ids = [p["id"] for p in signed_in.get("/api/passkeys").json()]
    token = signed_in.cookies[COOKIE]
    lock = text(f"SELECT id FROM users WHERE id = {int(admin.id)} FOR UPDATE")
    db.rollback()
    with ThreadPoolExecutor(2) as pool:
        with engine.connect() as holder:
            assert holder.execute(lock).all()
            futures = [
                pool.submit(with_token(app, token).delete, f"/api/passkeys/{i}") for i in ids
            ]
            wait_for_lock_waits(root_engine, 2)
            holder.rollback()
        statuses = sorted(f.result(timeout=30).status_code for f in futures)
    assert statuses == [204, 409]
    assert count(db, Passkey) == 1


@pytest.mark.parametrize("label", ["", "   ", "x" * 81, "a\nb"])
def test_bad_label_uses_nothing_up(
    client: TestClient, setup_token: str, soft_passkey: SoftPasskey, label: str
) -> None:
    body = setup_body(client, setup_token, soft_passkey)
    response = client.post("/api/setup/verify", json=body | {"label": label})
    assert_refused(response, 422, "invalid_label")
    assert client.post("/api/setup/verify", json=body).status_code == 200
    again = client.post("/api/passkeys/options").json()
    soft_passkey.reuse_credential = True
    credential = soft_passkey.create(again["options"])
    response = client.post(
        "/api/passkeys/verify",
        json={"challenge_id": again["challenge_id"], "credential": credential, "label": label},
    )
    assert_refused(response, 422, "invalid_label")


def disable(db: Session, user: User) -> None:
    db.get_one(User, user.id).disabled_at = datetime.now(UTC)
    db.commit()


def test_refusals(
    client: TestClient,
    setup_token: str,
    soft_passkey: SoftPasskey,
    db: Session,
    admin: User,
    settings: Settings,
) -> None:
    stranger = SoftPasskey(settings.rp_id, ORIGIN)
    assert_refused(sign_in(client, stranger), 400, "unknown_passkey")
    complete_setup(client, setup_token, soft_passkey)
    soft_passkey.user_verified = False
    assert_refused(sign_in(client, soft_passkey), 400, "not_verified")
    soft_passkey.user_verified = True
    options = client.post("/api/auth/options").json()
    body = {
        "challenge_id": options["challenge_id"],
        "credential": soft_passkey.get(options["options"]),
    }
    assert client.post("/api/auth/verify", json=body).status_code == 200
    assert_refused(client.post("/api/auth/verify", json=body), 400, "challenge_used_or_expired")
    code = client.post("/api/recovery-code").json()["code"]
    link = new_link(db, admin)
    disable(db, admin)
    assert_refused(client.get("/api/me"), 401, "not_signed_in")
    assert_refused(sign_in(client, soft_passkey), 403, "account_disabled")
    assert_refused(client.post("/api/auth/recover", json={"code": code}), 403, "account_disabled")
    assert_refused(client.post("/api/setup/options", json={"token": link}), 403, "account_disabled")


def test_the_guard_checks_the_role_and_gives_the_user(
    app: FastAPI, signed_in: TestClient, client: TestClient
) -> None:
    @app.get("/api/test/reviewers")
    def reviewers(user: Annotated[User, require(Role.REVIEWER)]) -> None: ...

    @app.get("/api/test/anyone")
    def anyone(user: Annotated[User, require()]) -> str:
        return user.display_name

    @app.get("/api/test/admins")
    def admins(user: Annotated[User, require(Role.ADMIN, Role.REVIEWER)]) -> str:
        return user.display_name

    assert_refused(signed_in.get("/api/test/reviewers"), 403, "not_allowed")
    assert signed_in.get("/api/test/anyone").json() == "Test Admin"
    assert signed_in.get("/api/test/admins").json() == "Test Admin"
    signed_in.cookies.clear()
    for path in ("/api/test/reviewers", "/api/test/anyone"):
        assert_refused(signed_in.get(path), 401, "not_signed_in")


@pytest.mark.parametrize(
    ("headers", "logged"),
    [
        ({"CF-Connecting-IP": "203.0.113.7"}, "203.0.113.7"),
        ({"CF-Connecting-IP": "2001:DB8::0001"}, "2001:db8::1"),
        ({"CF-Connecting-IP": "203.0.113.7, 198.51.100.1"}, "testclient"),
        ({"CF-Connecting-IP": "fe80::1%made-up text"}, "testclient"),
        ({"CF-Connecting-IP": "<script>"}, "testclient"),
        ({}, "testclient"),
    ],
)
def test_the_logged_address(
    client: TestClient, db: Session, headers: dict[str, str], logged: str
) -> None:
    client.post("/api/auth/recover", json={"code": "nonsense"}, headers=headers)
    db.rollback()
    assert db.scalars(select(AuditEntry.ip)).one() == logged


def test_the_address_header_gives_no_access(client: TestClient) -> None:
    response = client.get("/api/me", headers={"CF-Connecting-IP": "127.0.0.1"})
    assert_refused(response, 401, "not_signed_in")


def serve(app: FastAPI) -> tuple[uvicorn.Server, threading.Thread, str]:
    config = uvicorn.Config(
        app, host="127.0.0.1", port=0, log_config=None, lifespan="off", ws="none"
    )
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run)
    thread.start()
    deadline = time.monotonic() + 10
    while not server.started and time.monotonic() < deadline:
        time.sleep(0.01)
    port = server.servers[0].sockets[0].getsockname()[1]
    return server, thread, f"http://127.0.0.1:{port}"


def test_secrets_never_reach_the_logs(
    app: FastAPI,
    caplog: pytest.LogCaptureFixture,
    setup_token: str,
    soft_passkey: SoftPasskey,
    db: Session,
) -> None:
    """Through a real uvicorn, so that its access and error logs are covered."""
    caplog.set_level(logging.DEBUG)
    server, thread, url = serve(app)
    try:
        with httpx.Client(base_url=url, headers={"Origin": ORIGIN}, trust_env=False) as http:
            post = http.post
            options = post("/api/setup/options", json={"token": setup_token}).json()
            body = {
                "token": setup_token,
                "challenge_id": options["challenge_id"],
                "credential": soft_passkey.create(options["options"]),
                "label": "Laptop",
            }
            response = post("/api/setup/verify", json=body)
            session = response.cookies[COOKIE]
            http.headers["Cookie"] = f"{COOKIE}={session}"
            code = post("/api/recovery-code").json()["code"]
            assert post("/api/recovery-code/confirm", json={"code": code}).status_code == 204
            assert post("/api/setup/verify", json=body).status_code == 400
            assert post("/api/setup/options", json={"token": [setup_token]}).status_code == 422
            assert post("/api/auth/recover", json={"code": code, "x": 1}).status_code == 422
            broken = f'{{"code": "{code}'.encode()
            as_json = {"Content-Type": "application/json"}
            assert post("/api/auth/recover", content=broken, headers=as_json).status_code == 422
            assert post("/api/auth/recover", json={"code": code}).status_code == 200
    finally:
        server.should_exit = True
        thread.join(10)
    # The server's side only: the test's own client logs the headers it is sent.
    logged = "".join(
        caplog.handler.format(r)
        for r in caplog.records
        if not r.name.startswith(("httpx", "httpcore"))
    )
    assert "/api/setup/verify" in logged  # the access log is in what was captured
    for secret in (setup_token, code, code.replace("-", ""), session):
        assert secret not in logged


def test_hostile_text_is_refused_not_crashed_on(
    signed_in: TestClient, soft_passkey: SoftPasskey
) -> None:
    """Half a character, which JSON allows and UTF-8 does not, in every string."""
    half = "\ud800"

    def send(path: str, body: dict[str, Any]) -> int:
        content = json.dumps(body).encode()
        headers = {"Content-Type": "application/json"}
        status: int = signed_in.post(path, content=content, headers=headers).status_code
        return status

    used = soft_passkey.get(signed_in.post("/api/auth/options").json()["options"])
    for field in ("id", "rawId"):
        challenge = signed_in.post("/api/auth/options").json()["challenge_id"]
        body = {"challenge_id": challenge, "credential": used | {field: half}}
        assert send("/api/auth/verify", body) in (400, 422)
    for name in used["response"]:
        challenge = signed_in.post("/api/auth/options").json()["challenge_id"]
        response = used["response"] | {name: half}
        body = {"challenge_id": challenge, "credential": used | {"response": response}}
        assert send("/api/auth/verify", body) in (400, 422)
    assert send("/api/auth/verify", {"challenge_id": half, "credential": used}) in (400, 422)
    for path in ("/api/auth/recover", "/api/recovery-code/confirm"):
        assert send(path, {"code": half}) in (400, 422)
    assert send("/api/setup/options", {"token": half}) in (400, 422)
    body = {"challenge_id": "a", "credential": used, "label": half, "token": half}
    assert send("/api/setup/verify", body) == 422
