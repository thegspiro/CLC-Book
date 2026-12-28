"""What the site says about the backups, from what the backup service left in status.json."""

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from clcbook.backups import BackupStatus, needs_attention, read_backup_status

NOW = datetime(2026, 3, 2, 12, 0, tzinfo=UTC)
FILE = "daily/db-2026-03-01.sql.gz"


def stamp(hours_old: float) -> str:
    return (NOW - timedelta(hours=hours_old)).strftime("%Y-%m-%dT%H:%M:%SZ")


def write_status(folder: Path, status: dict[str, Any] | str | None, hours_old: float) -> Path:
    if isinstance(status, dict):
        time = stamp(hours_old)
        whole = {
            "finished_at": time,
            "message": None,
            "last_success": time if status["ok"] else None,
            "database_file": FILE if status["ok"] else None,
            "files_copied": 0,
        }
        status = json.dumps(whole | status)
        (folder / "daily").mkdir()
        (folder / FILE).write_bytes(b"a backup")
    if status is not None:
        (folder / "status.json").write_text(status)
    return folder


@pytest.mark.parametrize(
    "status, hours_old, expected",
    [
        ({"ok": True}, 20, "ok"),
        ({"ok": True}, 25.9, "ok"),
        ({"ok": True}, 27, "late"),
        ({"ok": False, "message": "disk full"}, 1, "failed"),
        ({"ok": False, "message": "disk full"}, 100, "failed"),
        (None, 0, "never"),
        ("not json", 0, "failed"),
        ("", 0, "failed"),
        ("[]", 0, "failed"),
        ("[" * 100_000, 0, "failed"),
        ('{"ok": true}', 0, "failed"),
        ({"ok": True, "last_success": None}, 1, "failed"),
        ({"ok": True, "last_success": "yesterday"}, 1, "failed"),
        ({"ok": True, "last_success": "2026-03-02T11:00:00"}, 1, "failed"),  # in what zone?
        ({"ok": "true"}, 1, "failed"),
    ],
)
def test_backup_state(
    tmp_path: Path, status: dict[str, Any] | str | None, hours_old: float, expected: str
) -> None:
    assert read_backup_status(write_status(tmp_path, status, hours_old), NOW).state == expected


def test_a_failure_says_why_and_keeps_the_last_success(tmp_path: Path) -> None:
    status = {"ok": False, "message": "The drive is full.", "last_success": stamp(30)}
    assert read_backup_status(write_status(tmp_path, status, 1), NOW) == BackupStatus(
        state="failed", last_success=NOW - timedelta(hours=30), message="The drive is full."
    )


def test_a_broken_status_says_so(tmp_path: Path) -> None:
    status = read_backup_status(write_status(tmp_path, "{", 0), NOW)
    assert status.last_success is None
    assert status.message is not None and "cannot be read" in status.message


def test_a_status_that_may_not_be_read_is_a_failure(tmp_path: Path) -> None:
    (tmp_path / "status.json").mkdir()  # so that not even root can
    assert read_backup_status(tmp_path, NOW).state == "failed"


def test_a_backup_that_has_gone_is_no_backup(tmp_path: Path) -> None:
    write_status(tmp_path, {"ok": True}, 1)
    (tmp_path / FILE).unlink()
    status = read_backup_status(tmp_path, NOW)
    assert status.state == "failed"
    assert status.message is not None and "no longer" in status.message


def test_a_success_still_to_come_is_not_believed(tmp_path: Path) -> None:
    status = read_backup_status(write_status(tmp_path, {"ok": True}, -48), NOW)
    assert status.state == "late"
    assert status.message is not None and "clock" in status.message
    (tmp_path / "status.json").unlink()
    (tmp_path / "again").mkdir()
    a_little = write_status(tmp_path / "again", {"ok": True}, -0.02)  # two clocks never agree
    assert read_backup_status(a_little, NOW).state == "ok"


@pytest.mark.parametrize(
    "state, passkey_age_hours, expected",
    [
        ("ok", 1000, False),
        ("failed", 0, True),
        ("late", 0, True),
        ("never", 23, False),
        ("never", 25, True),
        ("never", None, False),
    ],
)
def test_when_to_warn(state: Any, passkey_age_hours: float | None, expected: bool) -> None:
    status = BackupStatus(state=state, last_success=None, message=None)
    since = None if passkey_age_hours is None else NOW - timedelta(hours=passkey_age_hours)
    assert needs_attention(status, since, NOW) is expected
