import traceback
from pathlib import Path

import pytest
from pydantic import ValidationError

from clcbook.config import Settings
from tests.factories import make_settings

ENVIRONMENT = {
    "PUBLIC_ORIGIN": "https://book.example.org",
    "DB_HOST": "db",
    "DB_PORT": "3306",
    "DB_NAME": "clcbook",
    "DB_USER": "writer",
    "DB_PASSWORD": "hunter2",
    "DATA_DIR": "/data",
    "BACKUP_DIR": "/backup",
}


def set_environment(monkeypatch: pytest.MonkeyPatch, **changes: str) -> None:
    for name, value in (ENVIRONMENT | changes).items():
        monkeypatch.setenv(name, value)


def test_settings_come_from_plain_environment_names(monkeypatch: pytest.MonkeyPatch) -> None:
    set_environment(monkeypatch)
    settings = Settings()
    assert settings.db_port == 3306
    assert settings.db_user == "writer"
    assert settings.db_password.get_secret_value() == "hunter2"


def test_missing_setting_is_named(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DB_PASSWORD", raising=False)
    with pytest.raises(ValidationError, match="db_password"):
        Settings()


@pytest.mark.parametrize("name", ENVIRONMENT)
def test_empty_setting_counts_as_missing(monkeypatch: pytest.MonkeyPatch, name: str) -> None:
    set_environment(monkeypatch, **{name: ""})
    with pytest.raises(ValidationError) as error:
        Settings()
    assert [(e["loc"], e["type"]) for e in error.value.errors()] == [((name.lower(),), "missing")]


def test_env_file_is_not_read(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    (tmp_path / ".env").write_text("".join(f"{k}={v}\n" for k, v in ENVIRONMENT.items()))
    monkeypatch.chdir(tmp_path)
    with pytest.raises(ValidationError):
        Settings()


@pytest.mark.parametrize("port", ["0", "65536", "mysql"])
def test_database_port_must_be_a_port(monkeypatch: pytest.MonkeyPatch, port: str) -> None:
    set_environment(monkeypatch, DB_PORT=port)
    with pytest.raises(ValidationError, match="db_port"):
        Settings()


def test_rp_id_is_the_host_name() -> None:
    assert make_settings(public_origin="https://book.example.org").rp_id == "book.example.org"
    assert make_settings(public_origin="http://localhost:5173").rp_id == "localhost"


@pytest.mark.parametrize(
    "good",
    [
        "https://book.example.org",
        "https://book.example.org:8443",
        "https://xn--bcher-kva.example",
        "http://localhost",
        "http://localhost:8000",
    ],
)
def test_accepted_origins_are_kept_as_written(good: str) -> None:
    assert make_settings(public_origin=good).public_origin == good


@pytest.mark.parametrize(
    "bad",
    [
        "book.example.org",
        "http://book.example.org",
        "https://book.example.org/x",
        "https://book.example.org/",
        "https://book.example.org?x=1",
        "https://book.example.org#x",
        "https://someone@book.example.org",
        "https://someone:secret@book.example.org",
        "ftp://book.example.org",
        "HTTPS://book.example.org",
        "https://Book.example.org",
        "https://book.example.org.",
        "https://bücher.example",
        "https://book..example.org",
        "https://*.example.org",
        "https://book.example.org ",
        "https://book.example.org\n",
        "https://",
        "https://book.example.org:",
        "https://book.example.org:abc",
        "https://book.example.org:0",
        "https://book.example.org:08443",
        "https://book.example.org:65536",
        # a browser leaves the default port out of Origin, so these could never match
        "https://book.example.org:443",
        "http://localhost:80",
        # passkeys are tied to a name, never to an address
        "https://192.0.2.10",
        "https://[2001:db8::1]",
        "http://127.0.0.1:8000",
        "http://localhost.example.org",
    ],
)
def test_other_origins_are_refused(bad: str) -> None:
    with pytest.raises(ValidationError, match="public_origin"):
        make_settings(public_origin=bad)


def test_password_is_not_in_repr() -> None:
    settings = make_settings(db_password="hunter2")
    assert "hunter2" not in repr(settings)
    assert "hunter2" not in str(settings)
    assert "hunter2" not in str(settings.model_dump())


@pytest.mark.parametrize(
    "changes",
    [
        {"PUBLIC_ORIGIN": "https://someone:hunter2@book.example.org"},
        {"PUBLIC_ORIGIN": "https://book.example.org:hunter2"},
        {"DB_PORT": "hunter2"},
    ],
)
def test_startup_error_does_not_show_values(
    monkeypatch: pytest.MonkeyPatch, changes: dict[str, str]
) -> None:
    set_environment(monkeypatch, **changes)
    with pytest.raises(ValidationError) as error:
        Settings()
    assert "hunter2" not in "".join(traceback.format_exception(error.value))
