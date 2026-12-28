"""Who may use each route, and the session cookie.

Every route carries `public()` or `require()`; check_guards() stops the app being created if
one does not.
"""

from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from typing import Any

from fastapi import Depends, FastAPI, Request, Response
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute, iter_route_contexts

from clcbook.auth.sessions import SESSION_LIFE, find_session
from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.models import Role, User

# The __Host- prefix makes the browser insist on Secure, Path=/ and no Domain.
COOKIE = "__Host-clc_session"
_COOKIE_FLAGS: dict[str, Any] = {"path": "/", "secure": True, "httponly": True, "samesite": "lax"}


def set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(COOKIE, token, max_age=int(SESSION_LIFE.total_seconds()), **_COOKIE_FLAGS)


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(COOKIE, **_COOKIE_FLAGS)


class _Require:
    def __init__(self, roles: frozenset[Role]) -> None:
        self.roles = roles

    def __call__(self, request: Request, db: DbSession) -> User:
        token = request.cookies.get(COOKIE)
        user = find_session(db, token, datetime.now(UTC)) if token else None
        if user is None:
            raise ApiError(401, "not_signed_in")
        if self.roles and user.role not in self.roles:
            raise ApiError(403, "not_allowed")
        return user


def _anyone() -> None:
    """Does nothing: it says that a route is meant to be open."""


def require(*roles: Role) -> Any:
    """Only a signed-in user with one of these roles, or with any role if none is named.

    As a parameter's default or annotation it gives the handler the User.
    """
    return Depends(_Require(frozenset(roles)), scope="function")


def public() -> Any:
    """Anyone, signed in or not."""
    return Depends(_anyone)


def declarations(dependant: Dependant) -> Iterator[Callable[..., Any]]:
    """The guards among a route's dependencies, however deep."""
    for dependency in dependant.dependencies:
        if dependency.call is _anyone or isinstance(dependency.call, _Require):
            yield dependency.call
        yield from declarations(dependency)


def is_public(dependant: Dependant) -> bool:
    found = list(declarations(dependant))
    return bool(found) and all(call is _anyone for call in found)


def check_guards(app: FastAPI) -> None:
    """Raises unless every route says who may use it.

    Anything but an API route (a mounted app, a WebSocket) has no way to say, and is refused.
    """
    for route in iter_route_contexts(app.routes):
        if not isinstance(route.original_route, APIRoute) or not any(declarations(route.dependant)):
            raise RuntimeError(f"route {route.path} needs require() or public()")
