from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from pydantic import BaseModel

from clcbook.app import MAX_BODY_BYTES, create_app, from_environment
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
    """A body sent in pieces, so the request carries no Content-Length."""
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
    assert client.request(method, "/api/health").status_code != 403


def test_write_from_this_site_reaches_the_route(client: TestClient) -> None:
    response = client.post("/test/note", json={"text": "hello"}, headers=SAME_SITE)
    assert response.json() == {"length": 5}


@pytest.mark.parametrize("path", ["/test/note", "/test/ignores-body", "/no/such/path"])
def test_large_body_is_refused(client: TestClient, path: str) -> None:
    response = client.post(path, content=b"x" * (MAX_BODY_BYTES + 1), headers=SAME_SITE)
    assert response.status_code == 413
    assert response.json() == {"error": "too_large"}


@pytest.mark.parametrize("claimed", [{}, {"Content-Length": "10"}, {"Content-Length": "nonsense"}])
def test_large_body_is_counted_as_it_arrives(client: TestClient, claimed: dict[str, str]) -> None:
    response = client.post(
        "/test/ignores-body", content=chunks(MAX_BODY_BYTES + 1), headers=SAME_SITE | claimed
    )
    assert response.status_code == 413
    assert response.json() == {"error": "too_large"}


def test_declared_length_over_the_limit_is_refused_unread(client: TestClient) -> None:
    headers = SAME_SITE | {"Content-Length": str(MAX_BODY_BYTES + 1)}
    assert client.post("/test/ignores-body", headers=headers).status_code == 413


def test_body_at_the_limit_arrives_whole_in_pieces(client: TestClient) -> None:
    body = b'{"text": "' + b"x" * (MAX_BODY_BYTES - 12) + b'"}'
    assert len(body) == MAX_BODY_BYTES
    pieces = (body[i : i + 65536] for i in range(0, len(body), 65536))
    headers = SAME_SITE | {"Content-Type": "application/json"}
    response = client.post("/test/note", content=pieces, headers=headers)
    assert response.json() == {"length": MAX_BODY_BYTES - 12}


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
