"""Who may use each route, and the session cookie.

Every route carries `public()` or `require()`; check_guards() stops the app being created if
one does not.
"""

from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import Depends, FastAPI, Request, Response
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute, iter_route_contexts
from webauthn.helpers import bytes_to_base64url

from clcbook.auth.sessions import SESSION_LIFE, find_session
from clcbook.db import DbSession
from clcbook.errors import ApiError
from clcbook.models import Role, User

# The __Host- prefix makes the browser insist on Secure, Path=/ and no Domain.
COOKIE = "__Host-clc_session"
# For whom a page believes to act: the user_key of /api/me. The browser sends the cookie of whoever
# signed in last, and a page may still be open that shows someone else.
USER_KEY = "X-User-Key"
COOKIE_FLAGS: dict[str, Any] = {"path": "/", "secure": True, "httponly": True, "samesite": "lax"}


def set_session_cookie(response: Response, token: str, life: timedelta = SESSION_LIFE) -> None:
    response.set_cookie(COOKIE, token, max_age=int(life.total_seconds()), **COOKIE_FLAGS)


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(COOKIE, **COOKIE_FLAGS)


def user_key(user: User) -> str:
    return bytes_to_base64url(user.handle)


class _Require:
    def __init__(self, roles: frozenset[Role]) -> None:
        self.roles = roles

    def __call__(self, request: Request, response: Response, db: DbSession) -> User:
        token = request.cookies.get(COOKIE)
        user = None
        if token:
            now = datetime.now(UTC)

            # A session lasts from its last use, and so must the cookie that carries it. A
            # refusal raised below or by the handler is a new response, without the cookie, so
            # every other answer brings it, whether or not the session was extended just now.
            def follow(expires_at: datetime) -> None:
                set_session_cookie(response, token, expires_at - now)

            user = find_session(db, token, now, on_found=follow)
        if user is None:
            raise ApiError(401, "not_signed_in")
        if any(key != user_key(user) for key in request.headers.getlist(USER_KEY)):
            raise ApiError(401, "other_person")
        if self.roles and user.role not in self.roles:
            raise ApiError(403, "not_allowed")
        return user


async def _anyone(request: Request) -> None:
    """Says that a route is meant to be open, also to clcbook.db, which has fewer places for these.
    The guard of a route runs before all else in it."""
    request.state.is_open = True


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

    Anything but an API route (a mounted app, a WebSocket) has no way to say, and is refused,
    as are the files added with frontend(), which FastAPI keeps apart from the other routes.
    """
    # Private to FastAPI, and the one place that covers included routers too.
    if next(iter(app.router._iter_low_priority_routes()), None) is not None:
        raise RuntimeError("frontend() routes cannot carry require() or public()")
    for route in iter_route_contexts(app.routes):
        if not isinstance(route.original_route, APIRoute) or not any(declarations(route.dependant)):
            raise RuntimeError(f"route {route.path} needs require() or public()")
