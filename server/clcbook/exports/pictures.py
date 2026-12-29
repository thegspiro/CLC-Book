"""The pictures of pages that are shown while a look is chosen.

They are made by the server itself, one at a time, in a process that is ended if it takes long.
"""

import subprocess
import tempfile
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import NamedTuple

from clcbook.errors import ApiError
from clcbook.exports import typesetting
from clcbook.exports.typesetting import Book, TypesettingError

MOST_KEPT = 24
# For the whole answer, with the wait for those before it.
MOST_SECONDS = 20.0
# Each holds one of the server's 40 threads, so there is an end to it. Whoever chooses a look asks
# for two pages in three looks at once, and two people may do that at the same moment.
MOST_ASKING = 12


class Shown(NamedTuple):
    """What pictures are of. If any of it is another, they are made anew."""

    look: str
    page_size: str
    piece_id: int | None  # None: the sample
    revision: int
    # These are printed too, and change without a new revision of the text.
    number: int | None
    piece_title: str
    book_title: str
    # The edition and the state of the sources: see citations_state(). A cited source is printed.
    citations: tuple[str, int, int] | None


class Pictures:
    """One for each server. They are kept in memory, and those not asked for longest go first."""

    def __init__(self) -> None:
        self._kept: OrderedDict[Shown, list[bytes]] = OrderedDict()
        self._asking = 0  # how many are in make(), with the one whose pictures are being made
        self._reading = threading.Lock()  # for the two above, and held for no time at all
        self._making = threading.Lock()

    def find(self, shown: Shown) -> list[bytes] | None:
        with self._reading:
            found = self._kept.get(shown)
            if found is not None:
                self._kept.move_to_end(shown)
            return found

    def make(self, shown: Shown, book: Book) -> list[bytes]:
        """One or two pictures. Hold no connection to the database while it runs."""
        with self._reading:
            if self._asking >= MOST_ASKING:
                raise ApiError(503, "busy")
            self._asking += 1
        try:
            return self._make_in_turn(shown, book)
        finally:
            with self._reading:
                self._asking -= 1

    def _make_in_turn(self, shown: Shown, book: Book) -> list[bytes]:
        ends_at = time.monotonic() + MOST_SECONDS
        if not self._making.acquire(timeout=MOST_SECONDS):
            raise ApiError(503, "busy")
        try:
            found = self.find(shown)  # the request before may have been for the other page
            if found is None:
                found = _typeset(book, ends_at)
                self._keep(shown, found)
            return found
        finally:
            self._making.release()

    def _keep(self, shown: Shown, pictures: list[bytes]) -> None:
        with self._reading:
            self._kept[shown] = pictures
            while sum(map(len, self._kept.values())) > MOST_KEPT:
                self._kept.popitem(last=False)


def _typeset(book: Book, ends_at: float) -> list[bytes]:
    with tempfile.TemporaryDirectory(prefix="clcbook-") as name:
        folder = Path(name)
        process = typesetting.start(folder, book, "pages")
        try:
            code = process.wait(timeout=max(ends_at - time.monotonic(), 0))
        except subprocess.TimeoutExpired:
            raise ApiError(503, "busy") from None
        finally:
            typesetting.end_group(process)
        try:
            made = typesetting.result(folder, code)
        except TypesettingError as error:
            raise ApiError(500, error.code) from None
        return [(folder / f"{number}.png").read_bytes() for number in range(1, made.pages + 1)]
