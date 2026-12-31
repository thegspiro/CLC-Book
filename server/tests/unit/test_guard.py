"""Every route says who may use it, and the outage answer. No database is needed."""

import logging
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from fastapi import APIRouter, FastAPI
from fastapi.responses import PlainTextResponse
from fastapi.routing import APIRoute, RouteContext, iter_route_contexts
from fastapi.testclient import TestClient

from clcbook.app import create_app
from clcbook.auth import routes
from clcbook.auth.guard import (
    COOKIE,
    _anyone,
    check_guards,
    declarations,
    is_public,
    public,
    require,
)
from clcbook.models import Role
from tests.factories import ORIGIN, make_settings

PUBLIC = {
    "/api/health",
    "/api/site",
    "/api/setup/options",
    "/api/setup/verify",
    "/api/auth/options",
    "/api/auth/verify",
    "/api/auth/recover",
    "/api/auth/sign-out",
    "/api/read",
    "/api/read/{slug}",
    "/api/read/{slug}/comments",
    "/api/read/enter",
    "/api/read/leave",
}


@pytest.fixture
def app() -> FastAPI:
    return create_app(make_settings())


def api_routes(app: FastAPI) -> list[RouteContext]:
    """Every route, those of included routers too."""
    return list(iter_route_contexts(app.routes))


def has_guard(route: RouteContext) -> bool:
    return isinstance(route.original_route, APIRoute) and bool(list(declarations(route.dependant)))


def test_every_route_declares_who_may_use_it(app: FastAPI) -> None:
    assert len(api_routes(app)) > len(PUBLIC)  # the sweep sees the included routes
    assert [r.path for r in api_routes(app) if not has_guard(r)] == []


def test_only_these_routes_are_public(app: FastAPI) -> None:
    assert {r.path for r in api_routes(app) if is_public(r.dependant)} == PUBLIC


def test_a_public_route_says_so_before_it_asks_for_the_database(app: FastAPI) -> None:
    """Its turn is one of those for everybody then: clcbook/db.py."""
    opened = [r.dependant.dependencies for r in api_routes(app) if is_public(r.dependant)]
    assert all(first.call is _anyone for first, *_ in opened)


def test_routes_added_later_are_swept_with_either_guard(app: FastAPI) -> None:
    router = APIRouter(prefix="/api/later")
    router.get("/open", dependencies=[public()])(lambda: None)
    router.get("/closed", dependencies=[require(Role.ADMIN)])(lambda: None)
    app.include_router(router)
    later = {
        r.path: (has_guard(r), is_public(r.dependant))
        for r in api_routes(app)
        if (r.path or "").startswith("/api/later")
    }
    assert later == {"/api/later/open": (True, True), "/api/later/closed": (True, False)}


def unguarded_route() -> APIRouter:
    router = APIRouter()
    router.get("/api/forgotten")(lambda: None)
    return router


def unguarded_nested_route() -> APIRouter:
    router = APIRouter()
    router.include_router(unguarded_route(), prefix="/deeper")
    return router


def websocket_route() -> APIRouter:
    router = APIRouter()

    @router.websocket("/api/socket")
    async def socket() -> None: ...

    return router


def plain_route() -> APIRouter:
    router = APIRouter()
    router.add_route("/api/plain", lambda request: PlainTextResponse())
    return router


def mounted_app() -> APIRouter:
    router = APIRouter()
    router.mount("/api/mounted", FastAPI())
    return router


@pytest.mark.parametrize("make", [unguarded_route, unguarded_nested_route])
def test_a_route_without_a_guard_stops_the_app_being_created(
    monkeypatch: pytest.MonkeyPatch, make: object
) -> None:
    router = routes.router
    monkeypatch.setattr(routes, "router", APIRouter())
    routes.router.include_router(router)
    routes.router.include_router(make())  # type: ignore[operator]
    with pytest.raises(RuntimeError, match="forgotten"):
        create_app(make_settings())


@pytest.mark.parametrize("make", [websocket_route, plain_route, mounted_app])
def test_a_route_that_cannot_carry_a_guard_is_refused(
    monkeypatch: pytest.MonkeyPatch, make: object
) -> None:
    monkeypatch.setattr(routes, "router", make())  # type: ignore[operator]
    with pytest.raises(RuntimeError, match="public"):
        create_app(make_settings())


@pytest.fixture
def unreachable() -> Iterator[TestClient]:
    app = create_app(make_settings(db_host="127.0.0.1", db_port=1))
    with TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as client:
        yield client


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("POST", "/api/auth/options", None),
        ("POST", "/api/auth/recover", {"code": "SECRET-CODE"}),
        ("POST", "/api/auth/sign-out", None),
        ("GET", "/api/me", None),
    ],
)
def test_database_outage_is_503_without_details(
    unreachable: TestClient,
    caplog: pytest.LogCaptureFixture,
    method: str,
    path: str,
    body: object,
) -> None:
    caplog.set_level(logging.DEBUG)
    unreachable.cookies.set(COOKIE, "SECRET-TOKEN")
    response = unreachable.request(method, path, json=body)
    assert response.status_code == 503
    assert response.json() == {"error": "unavailable"}
    assert response.headers["cache-control"] == "no-store"
    assert "SECRET" not in caplog.text


@pytest.mark.parametrize("path", ["/api/me", "/api/passkeys"])
def test_no_cookie_is_refused_without_the_database(unreachable: TestClient, path: str) -> None:
    response = unreachable.get(path)
    assert response.status_code == 401
    assert response.json() == {"error": "not_signed_in"}


def test_signing_out_when_signed_out_clears_the_cookie(unreachable: TestClient) -> None:
    response = unreachable.post("/api/auth/sign-out")
    assert response.status_code == 204
    cookie = response.headers["set-cookie"]
    assert cookie.startswith(f'{COOKIE}=""')
    for flag in ("Max-Age=0", "Secure", "HttpOnly", "SameSite=lax", "Path=/"):
        assert flag in cookie
    assert "domain" not in cookie.lower()


def test_health_and_site_declare_their_answers(app: FastAPI) -> None:
    models = {r.path: getattr(r.response_model, "__name__", None) for r in api_routes(app)}
    assert (models["/api/health"], models["/api/site"]) == ("Health", "Site")


def test_site_names_the_public_address(unreachable: TestClient) -> None:
    assert unreachable.get("/api/site").json() == {"public_origin": ORIGIN}


@pytest.mark.parametrize(
    "content",
    [b'{"code": "\xff"}', b"[" * 200_000, b'{"code": ' + b"9" * 10_000 + b"}", b'{"code":'],
)
def test_an_unreadable_body_is_an_invalid_request(unreachable: TestClient, content: bytes) -> None:
    response = unreachable.post(
        "/api/auth/recover", content=content, headers={"Content-Type": "application/json"}
    )
    assert response.status_code == 422
    assert response.json() == {"error": "invalid_request"}


CREDENTIAL = {"id": "a", "rawId": "a", "type": "public-key", "response": {}}


@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("/api/auth/recover", {}),
        ("/api/auth/recover", {"code": 5}),
        ("/api/auth/recover", {"code": "x" * 101}),
        ("/api/auth/recover", {"code": "SECRET", "more": "SECRET"}),
        ("/api/setup/options", {"token": "x" * 101}),
        ("/api/auth/verify", {"challenge_id": "a", "credential": "SECRET"}),
        ("/api/auth/verify", {"challenge_id": "a", "credential": CREDENTIAL}),
        (
            "/api/auth/verify",
            {
                "challenge_id": "a",
                "credential": CREDENTIAL
                | {
                    "response": {
                        "clientDataJSON": "a",
                        "authenticatorData": "a",
                        "signature": "a" * 70_000,
                    }
                },
            },
        ),
    ],
)
def test_bodies_of_the_wrong_shape_are_refused_without_echo(
    unreachable: TestClient, caplog: pytest.LogCaptureFixture, path: str, body: object
) -> None:
    caplog.set_level(logging.DEBUG)
    response = unreachable.post(path, json=body)
    assert response.status_code == 422
    assert response.json() == {"error": "invalid_request"}
    assert "SECRET" not in caplog.text


def frontend_on_the_router(directory: Path) -> APIRouter:
    router = APIRouter()
    router.frontend("/site", directory=directory)
    return router


def frontend_two_routers_deep(directory: Path) -> APIRouter:
    router = APIRouter()
    router.include_router(frontend_on_the_router(directory), prefix="/deeper")
    return router


@pytest.mark.parametrize("make", [frontend_on_the_router, frontend_two_routers_deep])
def test_frontend_routes_are_refused(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make: Callable[[Path], APIRouter]
) -> None:
    router = routes.router
    monkeypatch.setattr(routes, "router", APIRouter())
    routes.router.include_router(router)
    routes.router.include_router(make(tmp_path))
    with pytest.raises(RuntimeError, match="frontend"):
        create_app(make_settings())


def test_a_frontend_on_the_app_is_refused(app: FastAPI, tmp_path: Path) -> None:
    app.frontend("/", directory=tmp_path)
    with pytest.raises(RuntimeError, match="frontend"):
        check_guards(app)
