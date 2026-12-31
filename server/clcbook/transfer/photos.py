"""The pictures of a Word file as photos: of the library, and in the texts where they stood.

A picture has no words of its own by which its place could be known. So the line before it and
the one after it are looked for, as those of the index marks are: index_marks.py. If neither can
be told for certain, the picture goes to the library only, and the screen says so.

The id of the block that shows it is made of the import and the number of the picture, so that
asking for the same again finds what is there. Which were ever put in stands in
imports.pieces["photos"]: one that is not there any more was taken out by somebody, and is not
offered as if it had been forgotten.
"""

import hashlib
import re
from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass, field, replace
from datetime import datetime
from pathlib import Path
from typing import Literal

from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.errors import ApiError
from clcbook.models import Import, Photo, PhotoFile, PhotoVersion, Piece, Place
from clcbook.photos import store as library
from clcbook.photos.kinds import extension_of
from clcbook.transfer import breaks_again, files, store
from clcbook.transfer.index_marks import Row, Spot, Text, TextsNow
from clcbook.transfer.saved import Saved
from clcbook.uploads import files as kept
from clcbook.uploads.store import Kept
from clcbook.word.model import Picture
from clcbook.word.model import Piece as Found
from clcbook.writing.document import (
    EMPTY,
    Block,
    Doc,
    Node,
    new_id,
    photo_blocks,
    textblocks,
    with_blocks,
)
from clcbook.writing.hidden import is_hidden
from clcbook.writing.outline import Outline
from clcbook.writing.pieces import Person, idle_since

NARROW = 260  # points: what was narrower in Word is half as wide as the text
_CLOSE = 160  # characters of the lines beside it that are shown

# Why a picture gets no place in a text, or none in the library:
#   note     it stood in a footnote, where no photo can be
#   trash    the chapter is in the trash
#   gone     the lines beside it are not there any more, or there are several like them
#   removed  somebody has removed this photo from the library
#   kind     it is a drawing of a kind that no photo can be
#   file     its file is not on the server any more
Why = Literal["note", "trash", "gone", "removed", "kind", "file"]


@dataclass(frozen=True)
class PictureNow:
    """`gap` is before which block of the piece it is to stand, counted from 0."""

    n: int
    index: int  # of its piece in the file
    picture: Picture
    name: str  # of its file
    before: str
    after: str
    photo: Photo | None
    piece_id: int | None = None
    gap: int = 0
    why: Why | None = None
    is_there: bool = False
    was_taken_out: bool = False
    is_bare: bool = False  # it had no caption in Word, and the same picture elsewhere had one

    @property
    def size(self) -> Literal["half", "text"]:
        return "half" if 0 < self.picture.width < NARROW else "text"

    def block(self, block_id: str) -> Block:
        assert self.photo is not None
        words = caption_of(self.picture)
        # Without words of its own it says what the library says of it, also later. But those can
        # be the words that Word had under the same picture in another place only.
        is_its_own = self.is_bare or words not in ([], self.photo.caption)
        attrs = {
            **{"id": block_id, "photo_id": self.photo.id, "size": self.size},
            "caption": words if is_its_own else None,
        }
        return {"type": "photo", "attrs": attrs}


def _block_id(import_id: int, n: int) -> str:
    digest = hashlib.sha256(f"picture {n} of import {import_id}".encode()).digest()
    letters = "abcdefghijklmnopqrstuvwxyz0123456789"
    return "".join(letters[byte % len(letters)] for byte in digest[:12])


_NO_LETTER = re.compile(r"[\x00-\x1f\x7f\u2028\u2029]+")


def caption_of(picture: Picture) -> list[Node]:
    """What a caption of a photo can have of it: the words, in bold and italic."""
    nodes: list[Node] = []
    left = library.CAPTION_LENGTH
    for node in picture.caption:
        words = " " if node["type"] == "hardBreak" else node.get("text", "")
        words = _NO_LETTER.sub(" ", words)[:left]
        if not words:
            continue
        left -= len(words)
        looks = [mark["type"] for mark in node.get("marks", [])]
        marks = [{"type": look} for look in ("bold", "italic") if look in looks]
        new = {"type": "text", "text": words} | ({"marks": marks} if marks else {})
        if nodes and nodes[-1].get("marks") == new.get("marks"):
            nodes[-1] = nodes[-1] | {"text": nodes[-1]["text"] + words}
        else:
            nodes.append(new)
    try:
        return library.clean_caption(nodes)
    except ValueError:
        return []


def _credit_of(picture: Picture) -> str:
    return " ".join(_NO_LETTER.sub(" ", picture.credit).split())[: library.CREDIT_LENGTH].strip()


def _pictures(found: Saved) -> list[tuple[int, Picture, str]]:
    """Each with the number of its piece and the name of its file."""
    each = [(at, one) for at, piece in enumerate(found.book.pieces) for one in piece.pictures]
    return [(at, one, name) for (at, one), name in zip(each, found.pictures, strict=True)]


def _captioned(every: Iterable[tuple[int, Picture, str]]) -> set[str]:
    """The files that have a caption somewhere."""
    return {name for _, picture, name in every if caption_of(picture)}


def _sum_of(name: str) -> bytes:
    return bytes.fromhex(name.partition(".")[0])


def _by_file(db: Session, sums: Collection[bytes]) -> dict[bytes, Photo]:
    """The photo of each file, also one that has a better file by now."""
    if not sums:
        return {}
    former = (
        select(PhotoFile.sha256, Photo)
        .join(Photo, Photo.id == PhotoFile.photo_id)
        .where(PhotoFile.sha256.in_(sums))
        .order_by(PhotoFile.id)
    )
    found = {sha256: photo for sha256, photo in db.execute(former)}
    for photo in db.scalars(select(Photo).where(Photo.sha256.in_(sums))):
        if photo.removed_at is None or photo.sha256 not in found:
            found[photo.sha256] = photo
    return found


# --- where each stood, and where that is now


def _tops(blocks: Iterable[Block]) -> list[int]:
    """For each paragraph and heading the number of the block at the top that it is in."""
    return [at for at, block in enumerate(blocks) for _ in textblocks(block)]


def _gap_in_word(piece: Found, picture: Picture) -> int:
    """Before which block of the text that came out of Word it stands. Within a list or a quote no
    photo can be, so there it comes after it."""
    content = piece.text["content"]
    if picture.above is not None:
        return min(picture.above, len(content))
    # An import from before that was kept: then it comes after the breaks, if there are any.
    tops = _tops(content)
    at = picture.at.block
    if at >= len(tops):
        return len(content)
    is_first = at == 0 or tops[at - 1] != tops[at]
    return tops[at] if picture.alone and is_first else tops[at] + 1


@dataclass(frozen=True)
class _Beside:
    """A line next to the picture, and the places in it to know it by, the best one first."""

    row: Row
    is_before: bool
    is_above: bool  # its block is. A later line of a list or a quote is in one that is above too
    between: int  # blocks without words between the two: breaks, and empty lines
    places: list[int]


def _beside(texts: TextsNow, index: int, picture: Picture) -> list[_Beside]:
    """The line before it and the one after it, the better one first: the one with less between."""
    lines = [row for row in texts.was(index).lines if not row.is_note and row.words.strip()]
    piece = texts.book.pieces[index]
    tops, gap = _tops(piece.text["content"]), _gap_in_word(piece, picture)
    at = picture.at.block
    before = [row for row in lines if _number(row) < at + (not picture.alone)]
    after = [row for row in lines if _number(row) >= at + (not picture.alone)]

    def beside(row: Row, is_before: bool, places: list[int]) -> _Beside:
        top = tops[_number(row)]
        is_above = top < gap
        return _Beside(row, is_before, is_above, gap - top - 1 if is_above else top - gap, places)

    found = []
    if before:
        row = before[-1]
        end = len(row.words)
        places = [end, 0, end // 2]
        if not picture.alone and _number(row) == at:
            # If the line was divided right there, the picture stood behind the first half.
            places = [min(picture.at.offset, end), 0, end]
        found.append(beside(row, True, places))
    if after:
        row = after[0]
        found.append(beside(row, False, [0, len(row.words), len(row.words) // 2]))
    return sorted(found, key=lambda one: one.between)


def _number(row: Row) -> int:
    return -1 if row.line.block is None else row.line.block


@dataclass(frozen=True)
class _Next:
    """The line of today that it is to stand next to, and what it is to have between."""

    row: Row | None  # None at the beginning of a text without words
    is_above: bool
    between: int


def _find(texts: TextsNow, index: int, picture: Picture) -> tuple[Piece, _Next] | Why:
    beside = _beside(texts, index, picture)
    why: Why = "gone"
    for one in beside:
        for place in one.places:
            found = texts.look(index, Spot(one.row, place, place))
            if not isinstance(found, str):
                piece, spot = found
                return piece, _Next(spot.line, one.is_above, one.between)
            if found == "trash":
                why = "trash"
    if beside:
        return why
    # There were no words in it at all. As long as that is so, there is nothing to look for.
    for piece_id in texts.copies[index]:
        its = texts.pieces.get(piece_id)
        if its is None or is_hidden(its):
            continue
        if its.place == Place.TRASH:
            why = "trash"
        elif not any(row.words.strip() for row in texts.now(its).lines):
            return its, _Next(None, True, _gap_in_word(texts.book.pieces[index], picture))
    return why


@dataclass
class _Shown:
    """The blocks that stand in a text now."""

    blocks: list[Block]
    tops: list[int] = field(init=False)

    def __post_init__(self) -> None:
        self.tops = _tops(self.blocks)

    def gap(self, beside: _Next, words: Text, n: int, numbers: Mapping[str, int]) -> int:
        """Next to the line, past as many breaks as there were between, if they are still there,
        and among the pictures that stand there already in their order."""
        lines = [row for row in words.lines if not row.is_note and row.words.strip()]
        worded = {self.tops[_number(row)] for row in lines}
        is_down, step = beside.is_above, 1 if beside.is_above else -1

        def comes_first(at: int) -> bool | None:
            """Whether the picture there is one of this file that comes before this one, from
            where the line is. None if it is something else."""
            block = self.blocks[at]
            own = numbers.get(block["attrs"]["id"]) if block["type"] == "photo" else None
            return None if own is None else (own < n) == is_down

        gap = 0 if beside.row is None else self.tops[_number(beside.row)] + is_down
        # The numbers of the blocks that come next, away from the line.
        away = range(gap, len(self.blocks)) if is_down else range(gap - 1, -1, -1)
        left = beside.between
        passed = 0
        for count, at in enumerate(away, 1):
            if left == 0 or at in worded or comes_first(at) is False:
                break
            if self.blocks[at]["type"] != "photo":
                left -= 1
                passed = count
        for at in away[passed:]:
            if not comes_first(at):
                break
            passed += 1
        return gap + step * passed


def read(
    db: Session, held: Import, pieces: Mapping[int, Piece], data_dir: Path
) -> list[PictureNow]:
    """Every picture, with where it is or would be in the texts as these pieces have them."""
    if held.pieces is None:
        raise ApiError(409, "not_brought_in")
    found = store.read(db, held)
    breaks_again.tell(found.book, data_dir, held.sha256)
    texts = TextsNow(db, pieces, held, found.book)
    every = _pictures(found)
    photos = _by_file(db, {_sum_of(name) for *_, name in every})
    captioned = _captioned(every)
    numbers = {_block_id(held.id, n): n for n in range(len(every))}
    ever = set(held.pieces.get("photos", ()))
    shown = {
        piece.id: _Shown((piece.text or EMPTY)["content"])
        for piece in pieces.values()
        if piece.place != Place.TRASH
    }
    its_own = {
        numbers[block["attrs"]["id"]]: piece_id
        for piece_id, one in shown.items()
        for block in photo_blocks(one.blocks)
        if block["attrs"]["id"] in numbers
    }
    # Those that somebody put in, or that have another id since they were pasted. Each is one.
    others = {
        (piece_id, block["attrs"]["id"]): block["attrs"]["photo_id"]
        for piece_id, one in shown.items()
        for block in photo_blocks(one.blocks)
        if block["attrs"]["id"] not in numbers
    }
    result = []
    for n, (index, picture, name) in enumerate(every):
        photo = photos.get(_sum_of(name))
        lines = _beside(texts, index, picture)
        before = next((one.row.words for one in lines if one.is_before), "")
        after = next((one.row.words for one in lines if not one.is_before), "")
        now = PictureNow(
            *(n, index, picture, name, before.strip()[-_CLOSE:], after.strip()[:_CLOSE], photo),
            is_bare=name in captioned and not caption_of(picture),
        )
        if n in its_own:
            result.append(replace(now, piece_id=its_own[n], is_there=True))
            continue
        if picture.at.note is not None:
            result.append(replace(now, why="note"))
            continue
        place = _find(texts, index, picture)
        if isinstance(place, str):
            result.append(replace(now, why=place, was_taken_out=n in ever))
            continue
        piece, beside = place
        pasted = next(
            (
                key for key, photo_id in others.items()
                if key[0] == piece.id and photo is not None and photo_id == photo.id
            ),
            None,
        )  # fmt: skip
        if pasted is not None:
            del others[pasted]
            result.append(replace(now, piece_id=piece.id, is_there=True))
            continue
        gap = shown[piece.id].gap(beside, texts.now(piece), n, numbers)
        why: Why | None = "removed" if photo is not None and photo.removed_at is not None else None
        result.append(replace(now, piece_id=piece.id, gap=gap, why=why, was_taken_out=n in ever))
    return result


def cannot_be_one(data_dir: Path, name: str) -> Why | None:
    """Why this file can be no photo, if it can be none."""
    try:
        with files.picture_path(data_dir, name).open("rb") as file:
            return None if extension_of(file.read(kept.BEGINNING)) else "kind"
    except OSError:
        return "file"


# --- into the library


def add_to_library(
    db: Session,
    data_dir: Path,
    import_id: int,
    numbers: Collection[int],
    user_id: int,
    now: datetime,
) -> tuple[dict[int, int], list[int]]:
    """The photo of each, and those that can be none. Each is stored at once, so what is done stays
    done if this is cut off. Nothing that somebody has written about a photo is changed."""
    held = db.get(Import, import_id)
    if held is None or held.discarded_at is not None:
        raise ApiError(404, "not_found")
    every = _pictures(store.read(db, held))
    if any(n >= len(every) for n in numbers):
        raise ApiError(404, "not_found")
    file_name = held.file_name
    made: dict[int, int] = {}
    without = []
    for n in sorted(set(numbers)):
        _, picture, name = every[n]
        sha256 = _sum_of(name)
        photo = _by_file(db, {sha256}).get(sha256)
        if photo is None:
            file = _keep(data_dir, picture, name, f"{Path(file_name).stem}, picture {n + 1}")
            if file is None:
                without.append(n)
                continue
            photo, _ = library.add(db, new_id(), file, user_id, now)
        if photo.removed_at is not None:
            without.append(n)
        else:
            _describe(db, photo, picture, user_id, now)
            made[n] = photo.id
        db.commit()
    return made, without


def _keep(data_dir: Path, picture: Picture, name: str, called: str) -> Kept | None:
    """Copies the file to those of the library. The one of the import stays where it is."""
    try:
        content = files.picture_path(data_dir, name).read_bytes()
    except OSError:
        return None
    extension = extension_of(content[: kept.BEGINNING])
    sha256 = _sum_of(name)
    if extension is None or hashlib.sha256(content).digest() != sha256:
        return None
    kept.keep_content(data_dir, content, sha256, extension)
    # The name that it had on his computer says more, if Word has kept it.
    own = re.split(r"[\\/]", picture.original)[-1]
    file_name = store.clean_name(own or f"{called}.{extension}")
    return Kept(sha256, extension, len(content), file_name)


def _describe(db: Session, photo: Photo, picture: Picture, user_id: int, now: datetime) -> None:
    """Gives it what Word said, where nothing is and nothing ever was."""
    rows = select(PhotoVersion.caption, PhotoVersion.credit)
    earlier = db.execute(rows.where(PhotoVersion.photo_id == photo.id)).all()
    caption = photo.caption or any(one.caption for one in earlier) or caption_of(picture)
    credit = photo.credit or any(one.credit for one in earlier) or _credit_of(picture)
    new_caption = caption if isinstance(caption, list) else photo.caption
    new_credit = credit if isinstance(credit, str) else photo.credit
    if (new_caption, new_credit) == (photo.caption, photo.credit):
        return
    if not earlier and photo.created_at == now:
        # It is new, and nobody can have seen it without these.
        photo.caption, photo.credit = new_caption, new_credit
        db.flush()
        return
    chosen = library.chosen_people(db, photo.id)
    content = library.content_of(photo, chosen, {})
    content = replace(content, caption=new_caption, credit=new_credit)
    library.change(db, photo, chosen, content, user_id, now)


# --- into the texts


@dataclass(frozen=True)
class Put:
    put: list[int]
    open: list[int]  # those whose piece is open for writing in any window
    without: list[int]


def put_into_texts(
    db: Session,
    outline: Outline,
    import_id: int,
    numbers: Collection[int],
    data_dir: Path,
    now: datetime,
) -> Put:
    """Puts these where they stood. It is one step of the outline, which can be undone.

    A piece that is open is left alone, also in another window of the same person. What was typed
    there may not be here yet, and nobody should have to choose between that and the photos.
    """
    held = store.hold(db, import_id)
    every = read(db, held, outline.pieces, data_dir)
    if any(n >= len(every) for n in numbers):
        raise ApiError(404, "not_found")
    person = Person(outline.user_id, outline.is_admin)
    taken = {
        block["attrs"]["id"]
        for piece in outline.pieces.values()
        for block in photo_blocks((piece.text or EMPTY)["content"])
    }
    done = Put([], [], [])
    blocks: dict[int, list[tuple[int, Block]]] = {}
    for n in sorted(set(numbers)):
        one = every[n]
        if one.is_there:
            continue
        if one.why is not None or one.photo is None or one.piece_id is None:
            done.without.append(n)
            continue
        if idle_since(outline.pieces[one.piece_id], person, now) is not None:
            done.open.append(n)
            continue
        block_id = _block_id(import_id, n)
        # In the trash there may be one that comes back.
        block = one.block(new_id() if block_id in taken else block_id)
        blocks.setdefault(one.piece_id, []).append((one.gap, block))
        done.put.append(n)
    if blocks:
        outline.put_photos(blocks, import_id, done.put)
        there = {one.n for one in every if one.is_there}
        assert held.pieces is not None
        ever = {*held.pieces.get("photos", ()), *there, *done.put}
        held.pieces = held.pieces | {"photos": sorted(ever)}
    return done


def of_new(
    db: Session, held: Import, found: Saved, data_dir: Path
) -> tuple[dict[int, Doc], list[int]]:
    """For a file that comes in now: the text of each piece that has photos, by its number in the
    file, and which pictures these are. Only those that are in the library already."""
    breaks_again.tell(found.book, data_dir, held.sha256)
    every = _pictures(found)
    photos = _by_file(db, {_sum_of(name) for *_, name in every})
    blocks: dict[int, list[tuple[int, Block]]] = {}
    captioned = _captioned(every)
    numbers = []
    for n, (index, picture, name) in enumerate(every):
        photo = photos.get(_sum_of(name))
        if photo is None or photo.removed_at is not None or picture.at.note is not None:
            continue
        is_bare = name in captioned and not caption_of(picture)
        one = PictureNow(n, index, picture, name, "", "", photo, is_bare=is_bare)
        gap = _gap_in_word(found.book.pieces[index], picture)
        blocks.setdefault(index, []).append((gap, one.block(_block_id(held.id, n))))
        numbers.append(n)
    texts = {
        index: with_blocks(found.book.pieces[index].text, its) for index, its in blocks.items()
    }
    return texts, numbers
