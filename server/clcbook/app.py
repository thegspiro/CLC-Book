"""The web application, and the checks that run in front of every route."""

import asyncio
import logging
import re
from http import HTTPStatus

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy.exc import DBAPIError, InterfaceError
from sqlalchemy.exc import TimeoutError as PoolTimeoutError
from starlette.datastructures import Headers, MutableHeaders
from starlette.exceptions import HTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from clcbook import backups
from clcbook.attached import passage_routes as passages
from clcbook.attached import routes as attached
from clcbook.auth import routes
from clcbook.auth.guard import check_guards, public
from clcbook.auth.transactions import AuthError
from clcbook.config import Settings
from clcbook.db import Turns, make_engine
from clcbook.errors import ApiError
from clcbook.exports import routes as exports
from clcbook.exports.pictures import Pictures
from clcbook.photos import in_texts, many
from clcbook.photos import routes as photos
from clcbook.sharing import reading
from clcbook.sharing import routes as sharing
from clcbook.sources import routes as sources
from clcbook.subjects import routes as subjects
from clcbook.transfer import routes as transfer
from clcbook.uploads import routes as uploads
from clcbook.writing import routes as writing

MAX_BODY_BYTES = 1024 * 1024
MAX_TEXT_BYTES = 8 * MAX_BODY_BYTES
# The only requests that carry a whole text. ops/nginx/site.conf has the same paths.
_CARRY_A_TEXT = {
    "PUT": re.compile(r"/api/pieces/[0-9]+/text"),
    "POST": re.compile(r"/api/pieces/[0-9]+/versions"),
}
# And those that carry a piece of a large file.
_CARRY_A_PIECE = re.compile(r"/api/uploads/[0-9]+/file")
# What a refusal is answered with, when it is not 400.
_AUTH_STATUS = {
    "not_signed_in": 401,
    "account_disabled": 403,
    "not_found": 404,
    "last_passkey": 409,
    "passkey_exists": 409,
}
_log = logging.getLogger("clcbook")
# FastAPI's words, in its HTTPException, for a body it cannot read.
_UNREADABLE_BODY = "There was an error parsing the body"
# MySQL and PyMySQL error numbers: the database cannot be reached or used at all ...
_NO_CONNECTION = frozenset({1040, 1044, 1045, 1049, 1053, 1129, 1130, 1203, 2003, 2006, 2013, 4031})
# ... or another transaction was in the way (lock wait timeout, deadlock).
_BUSY = frozenset({1205, 1213})


class Health(BaseModel):
    status: str


class Site(BaseModel):
    public_origin: str


SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "X-Robots-Tag": "noindex, nofollow",
}


def _error(status: int, code: str, headers: dict[str, str] | None = None) -> JSONResponse:
    return JSONResponse({"error": code}, status_code=status, headers=headers)


def _body_limit(method: str, path: str) -> int:
    carries_a_text = _CARRY_A_TEXT.get(method)
    if carries_a_text and carries_a_text.fullmatch(path):
        return MAX_TEXT_BYTES
    if method == "PUT" and _CARRY_A_PIECE.fullmatch(path):
        return uploads.MOST_AT_ONCE
    return MAX_BODY_BYTES


class SecurityHeaders:
    """Adds the security headers to every response, including the one for a crash."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = False

        async def send_with_headers(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                headers = MutableHeaders(scope=message)
                headers.update(SECURITY_HEADERS)
                # Only a route whose answer never changes says anything else.
                headers.setdefault("Cache-Control", "no-store")
            await send(message)

        try:
            await self.app(scope, receive, send_with_headers)
        except Exception:
            # Starlette's own 500 is sent from outside all middleware and would lack the
            # headers, so answer here and re-raise for the server to log.
            if not started:
                await _error(500, "server_error")(scope, receive, send_with_headers)
            raise


class RequestChecks:
    """Refuses writes from other sites and oversized bodies before any route is chosen."""

    def __init__(self, app: ASGIApp, origin: str) -> None:
        self.app = app
        self.origin = origin

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        if scope["method"] not in ("GET", "HEAD") and headers.getlist("origin") != [self.origin]:
            await _error(403, "wrong_origin")(scope, receive, send)
            return

        limit = _body_limit(scope["method"], scope["path"])
        declared = headers.get("content-length", "")
        too_large = declared.isdecimal() and int(declared) > limit
        # Content-Length may be absent or false, so read the body here and count it. A route
        # that never reads its body is then covered too.
        body = bytearray()
        more = True
        while more and not too_large:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            body += message.get("body", b"")
            more = message.get("more_body", False)
            too_large = len(body) > limit
        if too_large:
            await _error(413, "too_large")(scope, receive, send)
            return

        replayed = False

        async def replay() -> Message:
            nonlocal replayed
            if replayed:
                return await receive()
            replayed = True
            return {"type": "http.request", "body": bytes(body), "more_body": False}

        await self.app(scope, replay, send)


async def _http_error(request: Request, exc: HTTPException) -> JSONResponse:
    if exc.status_code == 400 and exc.detail == _UNREADABLE_BODY:
        return _error(422, "invalid_request")
    try:
        code = HTTPStatus(exc.status_code).phrase.lower().replace(" ", "_")
    except ValueError:  # a status with no standard phrase
        code = "error"
    return _error(exc.status_code, code, dict(exc.headers or {}))


async def _api_error(request: Request, exc: ApiError) -> JSONResponse:
    more = {"piece_id": exc.piece_id, "received": exc.received, "photo_id": exc.photo_id}
    said = {name: value for name, value in more.items() if value is not None}
    return JSONResponse({"error": exc.code, **said}, status_code=exc.status)


async def _invalid_request(request: Request, exc: RequestValidationError) -> JSONResponse:
    # FastAPI's own answer repeats the input, which may be a secret.
    return _error(422, "invalid_request")


async def _auth_error(request: Request, exc: AuthError) -> JSONResponse:
    return _error(_AUTH_STATUS.get(exc.code, 400), exc.code)


async def _database_error(request: Request, exc: Exception) -> JSONResponse:
    cause = getattr(exc, "orig", None)
    first = cause.args[0] if cause is not None and cause.args else None
    number = first if isinstance(first, int) else None
    if number in _BUSY:
        status, code = 503, "busy"
    elif (
        number in _NO_CONNECTION
        or isinstance(exc, (InterfaceError, PoolTimeoutError))
        or (isinstance(exc, DBAPIError) and exc.connection_invalidated)
    ):
        status, code = 503, "unavailable"
    else:
        status, code = 500, "server_error"
    # Never the message: MySQL's can quote a value. %r keeps the path on one line.
    _log.error("database error: %s %s at %r", type(exc).__name__, number, request.scope.get("path"))
    return _error(status, code)


def create_app(settings: Settings) -> FastAPI:
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.state.settings = settings
    app.state.engine = make_engine(settings)  # connects on first use
    app.state.turns = Turns()
    app.state.pictures = Pictures()
    app.state.drawing = attached.Drawing()
    app.state.photo_turns = asyncio.Semaphore(photos.AT_ONCE)
    app.add_exception_handler(HTTPException, _http_error)  # type: ignore[arg-type]
    app.add_exception_handler(RequestValidationError, _invalid_request)  # type: ignore[arg-type]
    app.add_exception_handler(ApiError, _api_error)  # type: ignore[arg-type]
    app.add_exception_handler(AuthError, _auth_error)  # type: ignore[arg-type]
    for failure in (DBAPIError, PoolTimeoutError):
        app.add_exception_handler(failure, _database_error)
    # The middleware added last runs first.
    app.add_middleware(RequestChecks, origin=settings.public_origin)
    app.add_middleware(SecurityHeaders)

    # Health probes may use HEAD.
    @app.api_route("/api/health", methods=["GET", "HEAD"], dependencies=[public()])
    def health() -> Health:
        return Health(status="ok")

    @app.get("/api/site", dependencies=[public()])
    def site() -> Site:
        return Site(public_origin=settings.public_origin)

    app.include_router(routes.router)
    app.include_router(backups.router)
    app.include_router(writing.router)
    app.include_router(writing.texts_router)
    app.include_router(sources.router)
    app.include_router(attached.router)
    app.include_router(passages.router)
    app.include_router(subjects.router)
    app.include_router(exports.router)
    app.include_router(transfer.router)
    app.include_router(uploads.router)
    app.include_router(photos.router)
    app.include_router(many.router)
    app.include_router(in_texts.router)
    app.include_router(sharing.router)
    app.include_router(reading.router)
    check_guards(app)
    return app


def from_environment() -> FastAPI:
    """Entry point: `uvicorn --factory clcbook.app:from_environment`."""
    return create_app(Settings())
