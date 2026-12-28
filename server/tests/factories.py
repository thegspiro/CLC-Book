from typing import Any

from clcbook.config import Settings

ORIGIN = "https://book.example.org"


def make_settings(**overrides: Any) -> Settings:
    values: dict[str, Any] = {
        "public_origin": ORIGIN,
        "db_host": "db",
        "db_port": 3306,
        "db_name": "clcbook",
        "db_user": "clcbook",
        "db_password": "not-a-real-password",
        "data_dir": "/data",
        "backup_dir": "/backup",
    }
    return Settings(**(values | overrides))
