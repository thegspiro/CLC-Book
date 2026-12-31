"""The database engine, and one transaction for each request."""

import asyncio
from collections.abc import AsyncIterator, Iterator
from contextlib import AsyncExitStack, asynccontextmanager
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy import Engine, create_engine
from sqlalchemy.engine import URL
from sqlalchemy.exc import TimeoutError as PoolTimeoutError
from sqlalchemy.orm import Session
from sqlalchemy.pool import NullPool

from clcbook.config import Settings

# Shorter than MySQL's wait_timeout (8 hours), after which the server drops a connection.
POOL_RECYCLE_SECONDS = 3600
# How many requests may have a session at once. FastAPI gives each step of a request (who asks, the
# route, the check of its answer) a thread of its own, and between two steps the request keeps its
# connection. So there are fewer of them than the 40 threads: one that has a connection then always
# finds a thread, and gives it back. More than the 15 connections, as those that draw pages keep a
# thread for long and give their connection back before.
AT_ONCE = 36
# And how many of these for routes that are open to anybody. The other places, and about half of the
# connections, are left to the routes of who writes. A stranger who calls one of those takes a place
# there too, but only until the cookie is looked up.
OPEN_AT_ONCE = 8
# As long as SQLAlchemy lets a thread wait for a connection. Then the answer is 503.
TURN_SECONDS = 30.0
# Run on every new connection. STRICT_ALL_TABLES refuses a value that does not fit
# instead of cutting it.
_SESSION_SETUP = (
    "SET time_zone = '+00:00', sql_mode = 'ONLY_FULL_GROUP_BY,STRICT_ALL_TABLES,"
    "NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION'"
)


def make_engine(settings: Settings, *, timeout: float | None = None, pooled: bool = True) -> Engine:
    """An engine for these settings. It connects when first used, not here.

    With `timeout`, each answer has to come within that many seconds. Only the wait for MySQL
    at startup and the worker set it: a request or a migration may rightly take long.

    With `pooled=False`, a connection that is closed is really closed, and not kept for later.
    """
    password = settings.db_password.get_secret_value()
    url = URL.create(
        "mysql+pymysql",
        username=settings.db_user,
        password=password,
        host=settings.db_host,
        port=settings.db_port,
        database=settings.db_name,
        query={"charset": "utf8mb4"},
    )
    return create_engine(
        url,
        poolclass=None if pooled else NullPool,
        pool_pre_ping=True,
        pool_recycle=POOL_RECYCLE_SECONDS,
        # Leaves SQLAlchemy's list of bound values out of errors and logs. MySQL's own error
        # text is kept and can still quote one, as in "Duplicate entry '...' for key".
        hide_parameters=True,
        connect_args={
            "init_command": _SESSION_SETUP,
            # PyMySQL would encode a str as Latin-1, and its error for a character outside
            # Latin-1 carries the whole password.
            "password": password.encode(),
            **(
                {}
                if timeout is None
                else dict.fromkeys(("connect_timeout", "read_timeout", "write_timeout"), timeout)
            ),
        },
    )


class Turns:
    """One for each server. Whoever waits here holds no thread and no connection."""

    def __init__(self) -> None:
        self._all = asyncio.Semaphore(AT_ONCE)
        self._open = asyncio.Semaphore(OPEN_AT_ONCE)

    @asynccontextmanager
    async def one(self, *, is_open: bool) -> AsyncIterator[None]:
        # Their own first, so that no more of them than that ever stand in line with the others.
        lines = (self._open, self._all) if is_open else (self._all,)
        async with AsyncExitStack() as held:
            try:
                async with asyncio.timeout(TURN_SECONDS):
                    for line in lines:
                        await held.enter_async_context(line)
            except TimeoutError:
                raise PoolTimeoutError("too many requests before this one") from None
            yield


async def _turn(request: Request) -> AsyncIterator[None]:
    """Not a plain function: that would need one of the threads that it is to keep free."""
    turns: Turns = request.app.state.turns
    async with turns.one(is_open=getattr(request.state, "is_open", False)):
        yield


def _transaction(
    request: Request, _: Annotated[None, Depends(_turn, scope="function")]
) -> Iterator[Session]:
    with Session(request.app.state.engine) as db:
        yield db
        db.commit()  # skipped on any exception, and closing then rolls back


def get_db(
    db: Annotated[Session, Depends(_transaction, scope="function")],
) -> Iterator[Session]:
    """One transaction per request. Ask for it as `db: DbSession`.

    The transaction is committed before the response is sent, so a failed commit is answered
    with an error. FastAPI's default for a dependency that yields is to finish it after the
    response; because of the "function" scope above, `Depends(get_db)` without
    `scope="function"` raises when the route is added.
    """
    yield db


DbSession = Annotated[Session, Depends(get_db, scope="function")]
