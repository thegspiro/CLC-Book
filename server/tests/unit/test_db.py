"""The engine, where no database is needed."""

import traceback

import pytest
from sqlalchemy.exc import OperationalError

from clcbook.app import create_app
from clcbook.db import make_engine
from tests.factories import make_settings

PASSWORD = "p@ss:/w?rd#%hunter2"


def test_url_carries_the_settings_as_they_are() -> None:
    url = make_engine(make_settings(db_password=PASSWORD)).url
    assert (url.host, url.port, url.database, url.username) == ("db", 3306, "clcbook", "clcbook")
    assert url.password == PASSWORD
    assert url.query["charset"] == "utf8mb4"


def test_pool_checks_and_recycles_connections() -> None:
    engine = make_engine(make_settings())
    assert engine.pool._pre_ping
    assert engine.pool._recycle == 3600
    assert not engine.echo


def test_password_is_not_shown() -> None:
    engine = make_engine(make_settings(db_password=PASSWORD))
    assert "hunter2" not in f"{engine!r} {engine.url!r} {engine.url}"


def test_password_is_not_in_a_connection_error() -> None:
    engine = make_engine(make_settings(db_host="127.0.0.1", db_port=1, db_password="hunter2 é✓"))
    with pytest.raises(OperationalError) as error:
        engine.connect()
    assert "hunter2" not in "".join(traceback.format_exception(error.value)) + repr(error.value)


def test_creating_the_app_does_not_connect() -> None:
    app = create_app(make_settings(db_host="127.0.0.1", db_port=1))
    assert app.state.engine.pool.checkedin() == 0
    assert app.state.engine.pool.checkedout() == 0
