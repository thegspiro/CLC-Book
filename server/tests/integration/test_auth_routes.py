"""The sign-in routes, through HTTP, against a real database."""

import json
import logging
import re
import socket
import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, suppress
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

import httpx
import pytest
import uvicorn
from fastapi import FastAPI
from fastapi.routing import APIRoute, iter_route_contexts
from fastapi.testclient import TestClient
from sqlalchemy import Engine, TextClause, func, select, text, update
from sqlalchemy.orm import Session
from webauthn.helpers import base64url_to_bytes

from clcbook.app import create_app
from clcbook.auth.guard import COOKIE, is_public, public, require
from clcbook.auth.tokens import create_setup_link
from clcbook.config import Settings
from clcbook.db import DbSession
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


SOCKET = "192.0.2.1"  # where the test's requests come from


def browser(app: FastAPI, socket: str = SOCKET) -> TestClient:
    return TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN}, client=(socket, 50000))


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


def test_signed_out_cookie_stops_working(signed_in: TestClient, app: FastAPI, db: Session) -> None:
    old = signed_in.cookies[COOKIE]
    response = signed_in.post("/api/auth/sign-out")
    assert response.status_code == 204
    assert "Max-Age=0" in response.headers["set-cookie"]
    # The photos that the browser kept. Not "storage", which has words that were not sent yet.
    assert response.headers["clear-site-data"] == '"cache"'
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


def test_a_request_in_the_name_of_someone_else_is_refused_everywhere(
    app: FastAPI, signed_in: TestClient
) -> None:
    """A page may still show one person when another has signed in in the same browser."""
    mine = signed_in.get("/api/me").json()["user_key"]
    swept = 0
    for route in iter_route_contexts(app.routes):
        assert isinstance(route.original_route, APIRoute)
        if is_public(route.dependant):
            continue
        path = re.sub(r"\{\w+(:int)?\}", "1", route.path or "")
        for method in route.original_route.methods or ():
            for other in ("c29tZW9uZQ", "", mine + "x"):
                response = signed_in.request(method, path, json={}, headers={"X-User-Key": other})
                assert_refused(response, 401, "other_person")
                swept += 1
    assert swept > 50
    # And without it, or with the right one, it works as it always did.
    assert signed_in.get("/api/me", headers={"X-User-Key": mine}).status_code == 200
    changed = signed_in.post("/api/recovery-code", headers={"X-User-Key": mine})
    assert changed.status_code == 200
    assert signed_in.post("/api/recovery-code").status_code == 200
    signed_in.cookies.clear()
    response = signed_in.get("/api/me", headers={"X-User-Key": mine})
    assert_refused(response, 401, "not_signed_in")


@pytest.mark.parametrize(
    ("socket", "headers", "logged"),
    [
        (SOCKET, {"CF-Connecting-IP": "203.0.113.7"}, "203.0.113.7"),
        (SOCKET, {"CF-Connecting-IP": "2001:DB8::0001"}, "2001:db8::1"),
        (SOCKET, {"CF-Connecting-IP": "203.0.113.7, 198.51.100.1"}, SOCKET),
        (SOCKET, {"CF-Connecting-IP": "fe80::1%made-up text"}, SOCKET),
        (SOCKET, {"CF-Connecting-IP": "<script>"}, SOCKET),
        (SOCKET, {}, SOCKET),
        ("2001:DB8::0002", {}, "2001:db8::2"),
        ("made-up text", {}, None),
        ("fe80::1%made-up text", {}, None),
    ],
)
def test_the_logged_address(
    app: FastAPI, db: Session, socket: str, headers: dict[str, str], logged: str | None
) -> None:
    browser(app, socket).post("/api/auth/recover", json={"code": "nonsense"}, headers=headers)
    db.rollback()
    assert db.scalars(select(AuditEntry.ip)).one() == logged


def test_the_address_header_gives_no_access(client: TestClient) -> None:
    response = client.get("/api/me", headers={"CF-Connecting-IP": "127.0.0.1"})
    assert_refused(response, 401, "not_signed_in")


def serve(app: FastAPI, port: int = 0) -> tuple[uvicorn.Server, threading.Thread, str]:
    config = uvicorn.Config(
        app, host="127.0.0.1", port=port, log_config=None, lifespan="off", ws="none"
    )
    server = uvicorn.Server(config)

    def run() -> None:
        # uvicorn exits when it cannot start; the check below reports that instead.
        with suppress(SystemExit):
            server.run()

    thread = threading.Thread(target=run)
    thread.start()
    deadline = time.monotonic() + 10
    while not server.started and thread.is_alive() and time.monotonic() < deadline:
        time.sleep(0.01)
    if not server.started:
        server.should_exit = True
        thread.join(10)
        raise AssertionError("uvicorn did not start; see the captured log")
    port = server.servers[0].sockets[0].getsockname()[1]
    return server, thread, f"http://127.0.0.1:{port}"


def test_a_server_that_cannot_start_fails_clearly(app: FastAPI) -> None:
    before = threading.active_count()
    with socket.socket() as taken:
        taken.bind(("127.0.0.1", 0))
        taken.listen()
        with pytest.raises(AssertionError, match="did not start"):
            serve(app, taken.getsockname()[1])
    assert threading.active_count() == before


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
            recovered = post("/api/auth/recover", json={"code": code})
            assert recovered.status_code == 200
            second = recovered.cookies[COOKIE]
            http.headers["Cookie"] = f"{COOKIE}={second}"
            assert http.get("/api/me").status_code == 200
            assert post("/api/auth/sign-out").status_code == 204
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
    assert "/api/auth/sign-out" in logged and "/api/me" in logged
    for secret in (setup_token, code, code.replace("-", ""), session, second):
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


def test_removing_a_passkey_ends_that_users_other_sessions(
    signed_in: TestClient,
    app: FastAPI,
    db: Session,
    soft_passkey: SoftPasskey,
    other_user: User,
    settings: Settings,
    own_id: int,
) -> None:
    lost = SoftPasskey(settings.rp_id, ORIGIN)
    lost_id = add_passkey(signed_in, lost).json()["id"]
    phone, desk, theirs = browser(app), browser(app), browser(app)
    assert sign_in(phone, lost).status_code == 200
    assert sign_in(desk, soft_passkey).status_code == 200
    stranger = SoftPasskey(settings.rp_id, ORIGIN)
    register(db, other_user, settings, stranger)
    assert sign_in(theirs, stranger).status_code == 200

    assert signed_in.delete(f"/api/passkeys/{lost_id}").status_code == 204

    assert signed_in.get("/api/me").status_code == 200
    assert theirs.get("/api/me").status_code == 200
    for ended in (phone, desk):
        assert_refused(ended.get("/api/me"), 401, "not_signed_in")
    assert count(db, LoginSession) == 2


def test_a_refused_removal_ends_no_session(
    signed_in: TestClient,
    other_client: TestClient,
    soft_passkey: SoftPasskey,
    own_id: int,
    db: Session,
) -> None:
    assert sign_in(other_client, soft_passkey).status_code == 200
    assert_refused(signed_in.delete(f"/api/passkeys/{own_id}"), 409, "last_passkey")
    assert_refused(signed_in.delete("/api/passkeys/999999"), 404, "not_found")
    assert other_client.get("/api/me").status_code == 200
    assert count(db, LoginSession) == 2


def test_a_bad_label_leaves_the_challenge_usable(signed_in: TestClient, settings: Settings) -> None:
    options = signed_in.post("/api/passkeys/options").json()
    body = {
        "challenge_id": options["challenge_id"],
        "credential": SoftPasskey(settings.rp_id, ORIGIN).create(options["options"]),
        "label": "x" * 81,
    }
    assert_refused(signed_in.post("/api/passkeys/verify", json=body), 422, "invalid_label")
    response = signed_in.post("/api/passkeys/verify", json=body | {"label": "Phone"})
    assert response.status_code == 200


def test_an_account_disabled_during_setup_is_refused(
    client: TestClient, setup_token: str, soft_passkey: SoftPasskey, db: Session, admin: User
) -> None:
    body = setup_body(client, setup_token, soft_passkey)
    disable(db, admin)
    assert_refused(client.post("/api/setup/verify", json=body), 403, "account_disabled")
    assert count(db, Passkey) == 0
    assert db.scalars(select(SetupLink.used_at)).one() is None


def database_failure(app: FastAPI, fail: Callable[[Session], None]) -> Response:
    @app.get("/api/test/database", dependencies=[public()])
    def route(db: DbSession) -> None:
        fail(db)

    return browser(app).get("/api/test/database")


def signal(number: int) -> Callable[[Session], None]:
    """MySQL raises the error with this number, with text that must not be passed on."""

    def fail(db: Session) -> None:
        statement = f"SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO = {number}, MESSAGE_TEXT = 'SECRET'"
        db.execute(text(statement))

    return fail


@pytest.mark.parametrize("number", [1205, 1213])
def test_a_deadlock_or_lock_timeout_is_busy(
    app: FastAPI, caplog: pytest.LogCaptureFixture, number: int
) -> None:
    response = database_failure(app, signal(number))
    assert_refused(response, 503, "busy")
    assert "SECRET" not in caplog.text


def test_waiting_too_long_for_a_real_lock_is_busy(
    app: FastAPI, engine: Engine, admin: User
) -> None:
    lock = text(f"SELECT id FROM users WHERE id = {int(admin.id)} FOR UPDATE")

    def wait(db: Session) -> None:
        db.execute(text("SET SESSION innodb_lock_wait_timeout = 1"))
        db.execute(lock)

    with engine.connect() as holder:
        assert holder.execute(lock).all()
        assert_refused(database_failure(app, wait), 503, "busy")


def test_a_lost_connection_is_unavailable(app: FastAPI, root_engine: Engine) -> None:
    def cut(db: Session) -> None:
        number = db.scalar(text("SELECT CONNECTION_ID()"))
        with root_engine.connect() as root:
            root.execute(text(f"KILL {int(number)}"))
        db.execute(text("SELECT 1"))

    assert_refused(database_failure(app, cut), 503, "unavailable")


@pytest.mark.parametrize(
    ("statement", "number"),
    [
        ("SELECT SECRET_column FROM users", "1054"),  # OperationalError, as an outage is
        ("SELECT 1 FROM SECRET_table", "1146"),
    ],
)
def test_any_other_database_error_is_a_server_error(
    app: FastAPI, db: Session, caplog: pytest.LogCaptureFixture, statement: str, number: str
) -> None:
    def fail(session: Session) -> None:
        session.execute(text(statement))

    assert_refused(database_failure(app, fail), 500, "server_error")
    [record] = [r for r in caplog.records if r.name == "clcbook"]
    message = record.getMessage()
    assert number in message and "/api/test/database" in message
    assert "Error" in message
    assert "SECRET" not in caplog.text


@contextmanager
def sessions_cannot_be_saved(root_engine: Engine) -> Iterator[None]:
    """MySQL refuses every new session row."""
    with root_engine.connect() as root:
        root.execute(
            text(
                "CREATE TRIGGER clcbook.no_session BEFORE INSERT ON clcbook.login_sessions "
                "FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'test'"
            )
        )
    try:
        yield
    finally:
        with root_engine.connect() as root:
            root.execute(text("DROP TRIGGER clcbook.no_session"))


def assert_nothing_signed_in(response: Response) -> None:
    assert_refused(response, 500, "server_error")
    assert "set-cookie" not in response.headers


def test_a_recovery_code_survives_a_session_that_cannot_be_saved(
    signed_in: TestClient, other_client: TestClient, db: Session, root_engine: Engine
) -> None:
    code = signed_in.post("/api/recovery-code").json()["code"]
    with sessions_cannot_be_saved(root_engine):
        assert_nothing_signed_in(other_client.post("/api/auth/recover", json={"code": code}))
    assert count(db, RecoveryCode) == 1
    assert signed_in.get("/api/me").status_code == 200  # not signed out either
    assert other_client.post("/api/auth/recover", json={"code": code}).status_code == 200


def test_a_setup_link_survives_a_session_that_cannot_be_saved(
    signed_in: TestClient,
    other_client: TestClient,
    db: Session,
    admin: User,
    settings: Settings,
    root_engine: Engine,
) -> None:
    signed_in.post("/api/recovery-code")
    token = new_link(db, admin)
    device = SoftPasskey(settings.rp_id, ORIGIN)
    body = setup_body(other_client, token, device)
    with sessions_cannot_be_saved(root_engine):
        assert_nothing_signed_in(other_client.post("/api/setup/verify", json=body))
    assert (count(db, Passkey), count(db, RecoveryCode)) == (1, 1)
    assert signed_in.get("/api/me").status_code == 200
    device = SoftPasskey(settings.rp_id, ORIGIN)
    assert complete_setup(other_client, token, device)["passkey_count"] == 2


def test_a_sign_in_that_cannot_save_its_session_changes_nothing(
    signed_in: TestClient,
    other_client: TestClient,
    soft_passkey: SoftPasskey,
    db: Session,
    root_engine: Engine,
) -> None:
    soft_passkey.counter = 5
    with sessions_cannot_be_saved(root_engine):
        assert_nothing_signed_in(sign_in(other_client, soft_passkey))
    db.rollback()
    assert db.scalars(select(Passkey.sign_count)).one() == 0
    assert "sign_in" not in [action for action, _ in actions(db)]
    assert sign_in(other_client, soft_passkey).status_code == 200


def lock_user_row(user: User) -> TextClause:
    return text(f"SELECT id FROM users WHERE id = {int(user.id)} FOR UPDATE")


@pytest.mark.parametrize(
    ("change", "status", "code"),
    [
        ("DELETE FROM passkeys", 400, "unknown_passkey"),
        ("UPDATE users SET disabled_at = UTC_TIMESTAMP(6)", 403, "account_disabled"),
    ],
)
def test_sign_in_checks_again_once_it_holds_the_user(
    signed_in: TestClient,
    other_client: TestClient,
    soft_passkey: SoftPasskey,
    db: Session,
    admin: User,
    engine: Engine,
    root_engine: Engine,
    change: str,
    status: int,
    code: str,
) -> None:
    lock = lock_user_row(admin)
    db.rollback()
    with ThreadPoolExecutor(1) as pool, engine.connect() as holder:
        assert holder.execute(lock).all()
        future = pool.submit(sign_in, other_client, soft_passkey)
        wait_for_lock_waits(root_engine, 1)
        holder.execute(text(change))  # happens after the passkey was verified
        holder.commit()
        assert_refused(future.result(timeout=30), status, code)
    assert count(db, LoginSession) == 1


@pytest.mark.parametrize("first", ["sign_in", "removal"])
def test_a_removed_passkey_leaves_no_session_behind(
    signed_in: TestClient,
    other_client: TestClient,
    db: Session,
    admin: User,
    settings: Settings,
    engine: Engine,
    root_engine: Engine,
    first: str,
) -> None:
    lost = SoftPasskey(settings.rp_id, ORIGIN)
    lost_id = add_passkey(signed_in, lost).json()["id"]
    lock = lock_user_row(admin)
    db.rollback()
    with ThreadPoolExecutor(2) as pool, engine.connect() as holder:
        assert holder.execute(lock).all()
        jobs: dict[str, Callable[[], Response]] = {
            "sign_in": lambda: sign_in(other_client, lost),
            "removal": lambda: signed_in.delete(f"/api/passkeys/{lost_id}"),
        }
        second = "removal" if first == "sign_in" else "sign_in"
        futures = {}
        for waiting, name in enumerate((first, second), start=1):
            futures[name] = pool.submit(jobs[name])
            wait_for_lock_waits(root_engine, waiting)
        holder.rollback()
        ends = {name: f.result(timeout=30).status_code for name, f in futures.items()}
    # Whichever MySQL let go first: no deadlock, and the lost device is signed out.
    assert ends["removal"] == 204 and ends["sign_in"] in (200, 400), ends
    assert other_client.get("/api/me").status_code == 401
    assert signed_in.get("/api/me").status_code == 200


@pytest.mark.parametrize("action", ["add_passkey", "remove_passkey", "new_code", "confirm_code"])
def test_a_session_ended_while_waiting_changes_nothing(
    signed_in: TestClient,
    db: Session,
    admin: User,
    settings: Settings,
    engine: Engine,
    root_engine: Engine,
    action: str,
) -> None:
    second_id = add_passkey(signed_in, SoftPasskey(settings.rp_id, ORIGIN)).json()["id"]
    code = signed_in.post("/api/recovery-code").json()["code"]
    options = signed_in.post("/api/passkeys/options").json()
    body = {
        "challenge_id": options["challenge_id"],
        "credential": SoftPasskey(settings.rp_id, ORIGIN).create(options["options"]),
        "label": "Third",
    }
    jobs: dict[str, Callable[[], Response]] = {
        "add_passkey": lambda: signed_in.post("/api/passkeys/verify", json=body),
        "remove_passkey": lambda: signed_in.delete(f"/api/passkeys/{second_id}"),
        "new_code": lambda: signed_in.post("/api/recovery-code"),
        "confirm_code": lambda: signed_in.post("/api/recovery-code/confirm", json={"code": code}),
    }

    def state() -> object:
        db.rollback()
        passkeys = db.scalars(select(Passkey.id).order_by(Passkey.id)).all()
        stored = db.execute(select(RecoveryCode.code_hash, RecoveryCode.confirmed_at)).one()
        return passkeys, tuple(stored)

    before = state()
    lock = lock_user_row(admin)
    db.rollback()
    with ThreadPoolExecutor(1) as pool, engine.connect() as holder:
        assert holder.execute(lock).all()
        future = pool.submit(jobs[action])
        wait_for_lock_waits(root_engine, 1)
        holder.execute(text("DELETE FROM login_sessions"))  # signed out elsewhere
        holder.commit()
        response = future.result(timeout=30)
    assert_refused(response, 401, "not_signed_in")
    assert "set-cookie" not in response.headers
    assert state() == before


def not_used_for_two_minutes(db: Session) -> datetime:
    then = datetime.now(UTC) - timedelta(minutes=2)
    db.rollback()
    db.execute(update(LoginSession).values(last_seen_at=then))
    db.commit()
    return then


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("GET", "/api/me", None),
        ("GET", "/api/passkeys", None),
        ("POST", "/api/passkeys/options", None),
        ("POST", "/api/recovery-code", None),
    ],
)
def test_the_cookie_is_renewed_whenever_the_session_is(
    signed_in: TestClient, db: Session, method: str, path: str, body: object
) -> None:
    token = signed_in.cookies[COOKIE]
    then = not_used_for_two_minutes(db)
    cookie = signed_in.request(method, path, json=body).headers["set-cookie"]
    assert cookie.startswith(f"{COOKIE}={token};")
    assert "Max-Age=2592000" in cookie and "Secure" in cookie
    db.rollback()
    assert db.scalars(select(LoginSession.last_seen_at)).one() > then


def test_an_answer_without_content_renews_the_cookie_too(
    signed_in: TestClient, db: Session
) -> None:
    code = signed_in.post("/api/recovery-code").json()["code"]
    not_used_for_two_minutes(db)
    response = signed_in.post("/api/recovery-code/confirm", json={"code": code})
    assert response.status_code == 204
    assert response.headers["set-cookie"].startswith(f"{COOKIE}=")


@pytest.mark.parametrize(
    ("method", "path", "body", "status"),
    [
        ("DELETE", "/api/passkeys/999999", None, 404),
        ("POST", "/api/recovery-code/confirm", {"code": "wrong"}, 400),
        ("POST", "/api/recovery-code/confirm", {}, 422),
    ],
)
def test_a_refusal_carries_no_renewed_cookie(
    signed_in: TestClient, db: Session, method: str, path: str, body: object, status: int
) -> None:
    not_used_for_two_minutes(db)
    response = signed_in.request(method, path, json=body)
    assert response.status_code == status
    assert "set-cookie" not in response.headers


def cookie_life(cookie: str) -> int:
    found = re.search(r"Max-Age=(\d+)", cookie)
    assert found is not None, cookie
    return int(found[1])


def test_the_answer_after_a_refusal_brings_the_renewed_cookie(
    signed_in: TestClient, db: Session
) -> None:
    then = not_used_for_two_minutes(db)
    assert signed_in.delete("/api/passkeys/999999").status_code == 404
    db.rollback()
    seen = db.scalars(select(LoginSession.last_seen_at)).one()
    assert seen > then  # renewed there, with nothing to tell the browser
    response = signed_in.get("/api/me")
    db.rollback()
    assert db.scalars(select(LoginSession.last_seen_at)).one() == seen  # nothing written now
    assert response.headers["set-cookie"].startswith(f"{COOKIE}={signed_in.cookies[COOKIE]};")
    assert 2592000 - 60 <= cookie_life(response.headers["set-cookie"]) <= 2592000


def test_the_cookie_ends_when_the_stored_session_does(signed_in: TestClient, db: Session) -> None:
    db.execute(update(LoginSession).values(expires_at=datetime.now(UTC) + timedelta(hours=1)))
    db.commit()
    assert 3540 <= cookie_life(signed_in.get("/api/me").headers["set-cookie"]) <= 3600


def test_signing_out_only_clears_the_cookie(signed_in: TestClient, db: Session) -> None:
    not_used_for_two_minutes(db)
    response = signed_in.post("/api/auth/sign-out")
    [cookie] = response.headers.get_list("set-cookie")
    assert "Max-Age=0" in cookie
