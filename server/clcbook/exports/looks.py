"""The looks a book can have, their fonts, and the sizes of the printed page.

What a look does with its fonts is in typeset/book/looks.typ.
"""

from collections.abc import Mapping
from dataclasses import dataclass
from decimal import Decimal
from pathlib import Path


def typeset_dir() -> Path:
    """The folder of the templates and fonts.

    It stands beside the package in the image, and beside `server` in the repository.
    """
    package = Path(__file__).resolve().parents[1]
    for beside in (package, package.parent):
        folder = beside.parent / "typeset"
        if folder.is_dir():
            return folder
    raise FileNotFoundError(f"no folder typeset beside {package} or {package.parent}")


@dataclass(frozen=True)
class Look:
    name: str  # as stored
    fonts: tuple[Path, ...]


def _look(name: str, *patterns: str) -> Look:
    folder = typeset_dir() / "fonts"
    fonts = tuple(path for pattern in patterns for path in sorted(folder.glob(pattern)))
    return Look(name, fonts)


LOOKS: Mapping[str, Look] = {
    look.name: look
    for look in (
        _look("open", "Literata*.ttf"),
        _look("old_style", "eb-garamond/*.ttf"),
        _look("modern", "source-serif-4/*.ttf", "source-sans-3/*.ttf"),
    )
}
DEFAULT_LOOK = "open"

# Width and height in inches.
PAGE_SIZES: Mapping[str, tuple[Decimal, Decimal]] = {
    "6x9": (Decimal(6), Decimal(9)),
    "5.5x8.5": (Decimal("5.5"), Decimal("8.5")),
    "7x10": (Decimal(7), Decimal(10)),
}
DEFAULT_PAGE_SIZE = "6x9"
