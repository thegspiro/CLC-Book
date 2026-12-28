"""How the last backup went, from the status.json that ops/backup/backup.sh leaves.

Whatever cannot be understood counts as failed. The one thing this must never do is say that
all is well when it is not known to be.
"""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, Request
from pydantic import AwareDatetime, BaseModel, ConfigDict, ValidationError
from sqlalchemy import func, select

from clcbook.auth.guard import require
from clcbook.config import Settings
from clcbook.db import DbSession
from clcbook.models import AuditEntry, Role, User

LATE_AFTER = timedelta(hours=26)
# With no backup at all, how long after the first passkey this is normal. Until there is one,
# backup.sh makes none.
FIRST_WITHIN = timedelta(hours=24)
# How far ahead a time may be, since clocks are never quite equal.
_AHEAD = timedelta(minutes=5)
_MAX_BYTES = 64 * 1024

_UNREADABLE = "The note about the last backup cannot be read, so it is not known how it went."
_GONE = "The file of the last backup is no longer in the backup folder."
_CLOCK = (
    "The last backup seems to be from a time still to come, so the server's clock was wrong then "
    "or is wrong now."
)

State = Literal["ok", "failed", "late", "never"]


class BackupStatus(BaseModel):
    state: State
    last_success: datetime | None
    message: str | None


class BackupStatusOut(BackupStatus):
    needs_attention: bool


class _File(BaseModel):
    """What this needs of status.json."""

    model_config = ConfigDict(strict=True)

    ok: bool
    message: str | None = None
    last_success: AwareDatetime | None
    database_file: str | None = None


def _failed(message: str, last_success: datetime | None = None) -> BackupStatus:
    return BackupStatus(state="failed", last_success=last_success, message=message)


def read_backup_status(backup_dir: Path, now: datetime) -> BackupStatus:
    try:
        with (backup_dir / "status.json").open("rb") as file:
            content = file.read(_MAX_BYTES + 1)
        if len(content) > _MAX_BYTES:
            return _failed(_UNREADABLE)
        noted = _File.model_validate_json(content)
        gone = noted.database_file is not None and not (backup_dir / noted.database_file).is_file()
    except FileNotFoundError:
        return BackupStatus(state="never", last_success=None, message=None)
    except OSError, ValidationError, ValueError:
        return _failed(_UNREADABLE)

    last = noted.last_success
    if not noted.ok:
        return _failed(noted.message or _UNREADABLE, last)
    if last is None:
        return _failed(_UNREADABLE)
    if gone:
        return _failed(_GONE, last)
    if last > now + _AHEAD:
        return BackupStatus(state="late", last_success=last, message=_CLOCK)
    late = now - last > LATE_AFTER
    return BackupStatus(state="late" if late else "ok", last_success=last, message=None)


def needs_attention(status: BackupStatus, first_passkey_at: datetime | None, now: datetime) -> bool:
    if status.state == "never":
        return first_passkey_at is not None and now - first_passkey_at > FIRST_WITHIN
    return status.state != "ok"


router = APIRouter(prefix="/api/backups")


@router.get("/status")
def backup_status(
    request: Request, db: DbSession, _: Annotated[User, require(Role.ADMIN)]
) -> BackupStatusOut:
    settings: Settings = request.app.state.settings
    now = datetime.now(UTC)
    status = read_backup_status(settings.backup_dir, now)
    # From the log, not the passkeys: the first one may have been replaced since.
    first = db.scalar(select(func.min(AuditEntry.at)).where(AuditEntry.action == "passkey_added"))
    return BackupStatusOut(
        **status.model_dump(), needs_attention=needs_attention(status, first, now)
    )
