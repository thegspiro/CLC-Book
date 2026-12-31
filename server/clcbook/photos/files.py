"""Where the files of a photo stand. The copies are named by what is in the original, so a copy
that is there is always the right one."""

import hashlib
import re
from pathlib import Path
from typing import Literal

from clcbook.models import Photo, PhotoLook
from clcbook.uploads import files as uploads

Size = Literal["small", "large"]
_SUM = re.compile(r"[0-9a-f]{64}")


def original(data_dir: Path, photo: Photo | PhotoLook) -> Path:
    return uploads.path_of(data_dir, photo.sha256, photo.extension)


def mark(sha256: bytes) -> str:
    """Tells one file of a photo from another, in the addresses of its copies."""
    return sha256.hex()[:12]


def copy(data_dir: Path, photo: Photo | PhotoLook, size: Size) -> Path:
    """It may not be there, and then has to be asked for: store.look_for()."""
    return data_dir / "made" / "photos" / f"{photo.sha256.hex()}-{size}.jpg"


def part_of(copy: Path, process: int) -> Path:
    """Where this process writes it. Two may be at the same copy, if a worker was away so long that
    another took its job."""
    return copy.with_name(f"{copy.name}.{process}.part")


def is_as_sent(original: Path) -> bool:
    """False if the drive has changed it, or a restore has not brought back all of it yet. The name
    of a kept file says what is in it."""
    if not _SUM.fullmatch(original.stem):
        return True
    try:
        with original.open("rb") as file:
            return hashlib.file_digest(file, "sha256").hexdigest() == original.stem
    except OSError:
        return False
