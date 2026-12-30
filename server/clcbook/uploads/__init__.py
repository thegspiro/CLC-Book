"""Large files: photos, scans and recordings, which arrive in pieces and are kept as they are.

What uses such files says once, where its module is loaded, what it takes:

    SCAN = Purpose("scan", 200_000_000, extension_of)
    register(SCAN)

The browser names the purpose when it begins. Whoever makes a row for a file that is whole calls
store.take() in the same transaction, and serves it from files.path_of() with FileResponse.
test_how_a_kept_file_is_served in tests/integration/test_uploads.py shows how.
"""

from collections.abc import Callable
from dataclasses import dataclass

_NAME_LENGTH = 40  # the column's


@dataclass(frozen=True)
class Purpose:
    """`extension_of` gets the first bytes of the file, at most files.BEGINNING of them. It gives
    the ending for its name, in small letters and without the dot, or None to refuse the file. It
    is not told the name that the file came with, because a name can say anything."""

    name: str
    largest: int  # in bytes
    extension_of: Callable[[bytes], str | None]


purposes: dict[str, Purpose] = {}


def register(purpose: Purpose) -> None:
    if not 0 < len(purpose.name) <= _NAME_LENGTH:
        raise ValueError("the name of a purpose has 1 to 40 characters")
    if purposes.setdefault(purpose.name, purpose) != purpose:
        raise ValueError(f"there is another purpose with the name {purpose.name}")
