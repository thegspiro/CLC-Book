"""Settings from environment variables. Nothing has a default."""

import re
from pathlib import Path
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
# Exactly what a browser puts in the Origin header: lower case, and nothing after the port.
_ORIGIN = re.compile(
    rf"(?P<scheme>https?)://(?P<host>(?:{_LABEL}\.)*{_LABEL})(?::(?P<port>[1-9][0-9]{{0,4}}))?"
)
_DEFAULT_PORTS = {"http": 80, "https": 443}


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_ignore_empty=True,  # an empty variable is a missing setting
        hide_input_in_errors=True,  # startup errors are logged and must not show secrets
        frozen=True,
    )

    public_origin: str
    db_host: str
    db_port: int = Field(ge=1, le=65535)
    db_name: str
    db_user: str
    db_password: SecretStr
    data_dir: Path
    backup_dir: Path

    @field_validator("public_origin")
    @classmethod
    def _check_origin(cls, value: str) -> str:
        # The value is compared with the Origin header as it stands, so reject, never repair.
        # Messages must not quote the value: it may hold a password.
        match = _ORIGIN.fullmatch(value)
        if match is None:
            raise ValueError(
                "must look like https://book.example.org, in lower case, with no path, "
                "query, user name, or trailing slash"
            )
        scheme, host, port = match["scheme"], match["host"], match["port"]
        if scheme == "http" and host != "localhost":
            raise ValueError("must use https; only http://localhost may use http")
        if host.rsplit(".", 1)[-1].isdigit():
            raise ValueError("must use a host name, not an IP address")
        if port is not None:
            if int(port) > 65535:
                raise ValueError("has a port above 65535")
            if int(port) == _DEFAULT_PORTS[scheme]:
                raise ValueError("must leave out the default port, as browsers do")
        return value

    @property
    def rp_id(self) -> str:
        """The host name that passkeys are tied to."""
        host = urlsplit(self.public_origin).hostname
        assert host is not None  # _check_origin requires one
        return host
