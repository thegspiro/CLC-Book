import asyncio
from collections.abc import Iterator

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from pydantic import BaseModel
from starlette.types import Message, Receive, Scope, Send

from clcbook.app import MAX_BODY_BYTES, MAX_TEXT_BYTES, RequestChecks, create_app, from_environment
from clcbook.errors import ApiError
from tests.factories import ORIGIN, make_settings

SAME_SITE = {"Origin": ORIGIN}
SECURITY_HEADERS = {
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
    "referrer-policy": "same-origin",
    "x-robots-tag": "noindex, nofollow",
}


class Note(BaseModel):
    text: str


@pytest.fixture
def client() -> TestClient:
    app = create_app(make_settings())

    # Stand-ins for the routes later work adds, to exercise the checks in front of them.
    @app.post("/test/note")
    def note(note: Note) -> dict[str, int]:
        return {"length": len(note.text)}

    @app.post("/test/ignores-body")
    def ignores_body() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/test/broken")
    def broken() -> None:
        raise RuntimeError("boom")

    return TestClient(app, raise_server_exceptions=False)


def chunks(size: int) -> Iterator[bytes]:
    """A streamed body, so no Content-Length. The test client still delivers it as one message."""
    for start in range(0, size, 65536):
        yield b"x" * min(65536, size - start)


def assert_security_headers(headers: object) -> None:
    for name, value in SECURITY_HEADERS.items():
        assert headers[name] == value  # type: ignore[index]


def test_health(client: TestClient) -> None:
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_writes_from_another_site_are_refused(client: TestClient) -> None:
    evil = client.post("/api/auth/sign-out", headers={"Origin": "https://evil.example"})
    assert evil.status_code == 403
    assert client.post("/api/auth/sign-out").status_code == 403  # no Origin at all


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
@pytest.mark.parametrize("origin", [None, "null", ORIGIN + "/", ORIGIN + ".evil.example"])
def test_every_other_method_needs_the_exact_origin(
    client: TestClient, method: str, origin: str | None
) -> None:
    headers = {} if origin is None else {"Origin": origin}
    response = client.request(method, "/test/ignores-body", headers=headers)
    assert response.status_code == 403
    assert response.json() == {"error": "wrong_origin"}


def test_two_origin_headers_are_refused(client: TestClient) -> None:
    headers = [("Origin", ORIGIN), ("Origin", "https://evil.example")]
    assert client.post("/test/ignores-body", headers=headers).status_code == 403


@pytest.mark.parametrize("method", ["GET", "HEAD"])
def test_reading_needs_no_origin(client: TestClient, method: str) -> None:
    assert client.request(method, "/api/health").status_code == 200


def test_write_from_this_site_reaches_the_route(client: TestClient) -> None:
    response = client.post("/test/note", json={"text": "hello"}, headers=SAME_SITE)
    assert response.json() == {"length": 5}


@pytest.mark.parametrize("path", ["/test/note", "/test/ignores-body", "/no/such/path"])
def test_large_body_is_refused(client: TestClient, path: str) -> None:
    response = client.post(path, content=b"x" * (MAX_BODY_BYTES + 1), headers=SAME_SITE)
    assert response.status_code == 413
    assert response.json() == {"error": "too_large"}


@pytest.mark.parametrize("claimed", [{}, {"Content-Length": "10"}, {"Content-Length": "nonsense"}])
def test_length_header_is_not_trusted(client: TestClient, claimed: dict[str, str]) -> None:
    response = client.post(
        "/test/ignores-body", content=chunks(MAX_BODY_BYTES + 1), headers=SAME_SITE | claimed
    )
    assert response.status_code == 413
    assert response.json() == {"error": "too_large"}


def test_declared_length_over_the_limit_is_refused_unread(client: TestClient) -> None:
    headers = SAME_SITE | {"Content-Length": str(MAX_BODY_BYTES + 1)}
    assert client.post("/test/ignores-body", headers=headers).status_code == 413


def test_body_at_the_limit_reaches_the_route(client: TestClient) -> None:
    body = b'{"text": "' + b"x" * (MAX_BODY_BYTES - 12) + b'"}'
    assert len(body) == MAX_BODY_BYTES
    headers = SAME_SITE | {"Content-Type": "application/json"}
    response = client.post("/test/note", content=body, headers=headers)
    assert response.json() == {"length": MAX_BODY_BYTES - 12}


LARGE = [("PUT", "/api/pieces/12/text"), ("POST", "/api/pieces/12/versions")]


@pytest.mark.parametrize(("method", "path"), LARGE)
def test_a_whole_text_may_be_larger(client: TestClient, method: str, path: str) -> None:
    assert MAX_TEXT_BYTES == 8 * 1024 * 1024
    # Without signing in, so 401 is what the route itself answers.
    body = b'{"text": "' + b"x" * (MAX_TEXT_BYTES - 12) + b'"}'
    headers = SAME_SITE | {"Content-Type": "application/json"}
    assert client.request(method, path, content=body, headers=headers).status_code in (401, 422)
    for content in (body + b" ", chunks(MAX_TEXT_BYTES + 1)):
        response = client.request(method, path, content=content, headers=headers)
        assert (response.status_code, response.json()) == (413, {"error": "too_large"})


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("POST", "/api/pieces/12/text"),
        ("PATCH", "/api/pieces/12/text"),
        ("PUT", "/api/pieces/12/versions"),
        ("PUT", "/api/pieces/12/text/"),
        ("PUT", "/api/pieces//text"),
        ("PUT", "/api/pieces/x/text"),
        ("PUT", "/api/pieces/\u0661/text"),
        ("PUT", "/x/api/pieces/12/text"),
        ("POST", "/api/pieces/12/restore"),
        ("POST", "/api/pieces/12/editing"),
        ("POST", "/api/versions/12"),
        ("POST", "/api/outline/pieces"),
        ("POST", "/api/auth/options"),
    ],
)
def test_no_other_request_may_be(client: TestClient, method: str, path: str) -> None:
    content = b"x" * (MAX_BODY_BYTES + 1)
    response = client.request(method, path, content=content, headers=SAME_SITE)
    assert (response.status_code, response.json()) == (413, {"error": "too_large"})


@pytest.mark.parametrize("depth", [1_000, 50_000, 500_000])
@pytest.mark.parametrize(("opening", "closing"), [("[", "]"), ('{"":', "}")])
def test_deeply_nested_input_is_refused(
    client: TestClient, depth: int, opening: str, closing: str
) -> None:
    depth = min(depth, 200_000 if len(opening) > 1 else depth)
    content = '{"text": ' + opening * depth + "1" + closing * depth + "}"
    headers = SAME_SITE | {"Content-Type": "application/json"}
    response = client.post("/test/note", content=content, headers=headers)
    assert (response.status_code, response.json()) == (422, {"error": "invalid_request"})


def piece(body: bytes, *, more: bool = True) -> Message:
    return {"type": "http.request", "body": body, "more_body": more}


def run_checks(incoming: list[Message]) -> tuple[list[Message], list[Message], list[Message]]:
    """Feeds RequestChecks one message at a time, as a real server does.

    Returns what the app behind it received, what was sent back, and what was never read.
    """
    unread = list(incoming)
    received: list[Message] = []
    sent: list[Message] = []

    async def receive() -> Message:
        return unread.pop(0)

    async def send(message: Message) -> None:
        sent.append(message)

    async def inner(scope: Scope, receive: Receive, send: Send) -> None:
        received.append(await receive())
        while received[-1].get("more_body") or (unread and received[-1]["type"] == "http.request"):
            received.append(await receive())

    scope = {
        "type": "http",
        "method": "POST",
        "path": "/x",
        "headers": [(b"origin", ORIGIN.encode())],
    }
    asyncio.run(RequestChecks(inner, ORIGIN)(scope, receive, send))
    return received, sent, unread


def test_pieces_are_counted_together_and_reading_stops_at_the_limit() -> None:
    half = b"x" * (MAX_BODY_BYTES // 2)
    never_read = piece(b"more", more=False)
    received, sent, unread = run_checks([piece(half), piece(half), piece(b"x"), never_read])
    assert sent[0]["status"] == 413
    assert sent[1]["body"] == b'{"error":"too_large"}'
    assert received == []
    assert unread == [never_read]


def test_pieces_at_the_limit_are_put_back_together_in_order() -> None:
    size = MAX_BODY_BYTES // 4
    parts = [bytes([letter]) * size for letter in b"abcd"]
    pieces = [piece(part) for part in parts[:-1]] + [piece(parts[-1], more=False)]
    received, sent, _ = run_checks(pieces)
    assert received == [piece(b"".join(parts), more=False)]
    assert sent == []


def test_later_messages_still_reach_the_app() -> None:
    disconnect: Message = {"type": "http.disconnect"}
    received, _, _ = run_checks([piece(b"a"), piece(b"b", more=False), disconnect])
    assert received == [piece(b"ab", more=False), disconnect]


def test_client_leaving_midway_never_reaches_the_app() -> None:
    received, sent, _ = run_checks([piece(b"half a bo"), {"type": "http.disconnect"}])
    assert received == []
    assert sent == []


def test_security_headers(client: TestClient) -> None:
    h = client.get("/api/health").headers
    assert h["x-content-type-options"] == "nosniff"
    assert h["cache-control"] == "no-store"
    assert h["referrer-policy"] == "same-origin"
    assert h["x-robots-tag"] == "noindex, nofollow"


@pytest.mark.parametrize(
    ("method", "path", "options", "status", "code"),
    [
        ("POST", "/test/note", {}, 403, "wrong_origin"),
        ("POST", "/no/such/path", {}, 403, "wrong_origin"),
        (
            "POST",
            "/test/note",
            {"headers": SAME_SITE, "content": b"x" * 2_000_000},
            413,
            "too_large",
        ),
        ("GET", "/no/such/path", {}, 404, "not_found"),
        ("GET", "/test/note", {}, 405, "method_not_allowed"),
        ("POST", "/test/note", {"headers": SAME_SITE, "json": {}}, 422, "invalid_request"),
        ("GET", "/test/broken", {}, 500, "server_error"),
    ],
)
def test_every_error_is_a_code_with_security_headers(
    client: TestClient,
    method: str,
    path: str,
    options: dict[str, object],
    status: int,
    code: str,
) -> None:
    response = client.request(method, path, **options)  # type: ignore[arg-type]
    assert response.status_code == status
    assert response.json() == {"error": code}
    assert_security_headers(response.headers)


@pytest.mark.parametrize(
    ("raised", "status", "code"),
    [
        (ApiError(409, "last_passkey"), 409, "last_passkey"),
        (HTTPException(409, detail="last_passkey"), 409, "conflict"),
        (HTTPException(599, detail="anything"), 599, "error"),
        (HTTPException(400, detail="anything"), 400, "bad_request"),
    ],
)
def test_raised_errors_become_codes(raised: Exception, status: int, code: str) -> None:
    app = create_app(make_settings())

    @app.get("/test/raises")
    def raises() -> None:
        raise raised

    response = TestClient(app).get("/test/raises")
    assert response.status_code == status
    assert response.json() == {"error": code}
    assert_security_headers(response.headers)


def test_refused_input_is_not_sent_back(client: TestClient) -> None:
    response = client.post("/test/note", json={"code": "hunter2"}, headers=SAME_SITE)
    assert response.status_code == 422
    assert "hunter2" not in response.text


def test_unexpected_errors_still_reach_the_server_log() -> None:
    app = create_app(make_settings())

    @app.get("/test/broken")
    def broken() -> None:
        raise RuntimeError("boom")

    with pytest.raises(RuntimeError, match="boom"):
        TestClient(app).get("/test/broken")


@pytest.mark.parametrize("path", ["/docs", "/redoc", "/openapi.json"])
def test_api_documentation_is_off(client: TestClient, path: str) -> None:
    assert client.get(path).status_code == 404


def test_entry_point_reads_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    for name, value in make_settings().model_dump(mode="json").items():
        monkeypatch.setenv(name.upper(), str(value))
    monkeypatch.setenv("DB_PASSWORD", "from-the-environment")
    response = TestClient(from_environment()).post("/x", headers=SAME_SITE)
    assert response.status_code == 404
