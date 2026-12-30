"""Where the files of a photo stand. The copies are named by what is in the original, so a copy
that is there is always the right one."""

from pathlib import Path
from typing import Literal

from clcbook.models import Photo
from clcbook.uploads import files as uploads

Size = Literal["small", "large"]


def original(data_dir: Path, photo: Photo) -> Path:
    return uploads.path_of(data_dir, photo.sha256, photo.extension)


def copy(data_dir: Path, photo: Photo, size: Size) -> Path:
    """It may not be there, and then has to be asked for: store.look_for()."""
    return data_dir / "made" / "photos" / f"{photo.sha256.hex()}-{size}.jpg"
