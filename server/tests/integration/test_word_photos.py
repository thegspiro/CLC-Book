"""The pictures of a Word file, which become photos of the library and the texts, through HTTP."""

import hashlib
import io
import zipfile
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.config import Settings
from clcbook.models import Photo, Piece, PieceVersion, Role
from clcbook.photos import store as library
from clcbook.transfer import files
from tests.integration.test_bring_in import Importer
from tests.integration.test_index_marks import lines_of
from tests.integration.test_mentions import opened, saves
from tests.integration.test_outline import Json, everything, item, split, written
from tests.integration.test_photos import Photographer, said
from tests.unit.test_document import p
from tests.word_files import bookmark, field, note_ref, par, picture, png, run, word_file


@pytest.fixture
def settings(settings: Settings, tmp_path: Path) -> Settings:
    data = tmp_path / "data"
    data.mkdir()
    return settings.model_copy(update={"data_dir": data})


@pytest.fixture
def app(db: Session, settings: Settings) -> Iterator[FastAPI]:
    app = create_app(settings)
    yield app
    app.state.engine.dispose()


@pytest.fixture
def admin(app: FastAPI, db: Session) -> Importer:
    return Importer(app, db, Role.ADMIN)


@pytest.fixture
def photos(app: FastAPI, db: Session) -> Photographer:
    return Photographer(app, db, Role.ADMIN)


FIRST = "The hall was built in one summer by everybody who could hold a hammer."
SECOND = "Nobody had asked the county, and the county never came to look at it."
PIANO = "The piano came by sled over the lake, and nobody could say afterwards how."
WINTER = "The second winter was longer than the first, and the river froze to the mill."
SPRING = "In spring the ice took the lower bridge, and the children cheered for it."
MILL = "The mill stood empty for a year before the brothers bought it at an auction."
WIDTHS = (300, 1700, 310, 320, 330, 340)  # so that each is another picture
CONTENTS = [png(width, 200) for width in WIDTHS]


def shown(n: int, **more: str) -> str:
    return picture(f"rPic{n}", **more)


def file_with(body: str, notes: dict[int, str] | None = None, **parts: bytes) -> io.BytesIO:
    media: dict[str, str | bytes] = {
        f"word/media/p{n}.png": content for n, content in enumerate(CONTENTS)
    }
    links = {f"rPic{n}": ("image", f"media/p{n}.png") for n in range(len(CONTENTS))}
    links |= {name: ("image", f"media/{name}.bin") for name in parts}
    media |= {f"word/media/{name}.bin": content for name, content in parts.items()}
    return word_file(body, notes, media, links)


def book_file() -> io.BytesIO:
    """Two chapters with six pictures: after a paragraph, two in a row, one within a paragraph,
    one before all words, and one after them."""
    return file_with(
        par("The hall", "Heading1")
        + par(FIRST)
        + par(shown(0))
        + par(
            bookmark("hall") + run("The hall in ") + run("spring", "<w:i/>") + run("."), "Caption"
        )
        + par(SECOND)
        + par("The piano", "SectionHead")
        + par(PIANO)
        + par(shown(1))
        + par("The piano", "Caption")
        + par(shown(2))
        + par(WINTER)
        + par(run(SPRING[:20]) + shown(3) + run(SPRING[20:]))
        + par("The mill", "Heading1")
        + par(shown(4))
        + par(MILL)
        + par(shown(5))
        + par("Pictures", "PlainTitle")
        + par(field(" REF hall ", "Figure 1") + run(" - Ann Roe"))
    )


@pytest.fixture
def ready(admin: Importer, settings: Settings) -> int:
    return admin.read(settings, book_file())


@pytest.fixture
def pieces(admin: Importer, ready: int) -> list[int]:
    """In the book since before there were photos."""
    return [each["id"] for each in admin.bring(ready)["pieces"]]


def look(admin: Importer, import_id: int) -> list[Json]:
    found: list[Json] = admin.call("GET", f"/{import_id}/photos")["pictures"]
    return found


def take(admin: Importer, import_id: int, *numbers: int) -> Json:
    """Into the library."""
    given = {"numbers": list(numbers or range(6))}
    found: Json = admin.call("POST", f"/{import_id}/photos/library", json=given)
    return found


def put(admin: Importer, import_id: int, *numbers: int) -> Json:
    """Into the text."""
    given = {"numbers": list(numbers or range(6))}
    found: Json = admin.call("POST", f"/{import_id}/photos/text", json=given)
    return found


def both(admin: Importer, import_id: int, *numbers: int) -> Json:
    take(admin, import_id, *numbers)
    return put(admin, import_id, *numbers)


def shape(db: Session, piece_id: int) -> list[Any]:
    """The first word or two of each paragraph, and of a photo the number of its picture."""
    text = written(db, piece_id)
    owners = {
        photo.id: next(n for n, one in enumerate(CONTENTS) if _is(photo, one))
        for photo in db.scalars(select(Photo))
        if any(_is(photo, one) for one in CONTENTS)
    }
    result: list[Any] = []
    for block in text["content"]:
        if block["type"] == "photo":
            result.append(owners[block["attrs"]["photo_id"]])
        else:
            words = " ".join(" ".join(lines_of({"type": "doc", "content": [block]})).split()[:2])
            result.append(words)
    return result


def _is(photo: Photo, content: bytes) -> bool:
    return photo.sha256 == hashlib.sha256(content).digest()


def states(admin: Importer, import_id: int) -> list[Any]:
    return [
        "there" if one["is_there"] else "out" if one["was_taken_out"] else one["why"]
        for one in look(admin, import_id)
    ]


def block_of(db: Session, piece_id: int, at: int = 0) -> Json:
    found = [one for one in written(db, piece_id)["content"] if one["type"] == "photo"]
    return dict(found[at]["attrs"])


HALL = ["The hall", "Nobody had", "The piano", "The piano", "The second", "In spring"]
HALL_WITH = [
    *("The hall", 0, "Nobody had", "The piano", "The piano", 1, 2, "The second", "In spring", 3),
]
MILL_WITH = [4, "The mill", 5]


def test_who_may(app: FastAPI, db: Session, ready: int, pieces: list[int]) -> None:
    for role in (Role.CONTRIBUTOR, Role.REVIEWER):
        who = Importer(app, db, role)
        body = {"numbers": [0]}
        assert who.call("GET", f"/{ready}/photos", 403) == {"error": "not_allowed"}
        for to in ("library", "text"):
            answer = who.call("POST", f"/{ready}/photos/{to}", 403, json=body)
            assert answer == {"error": "not_allowed"}


def test_what_is_refused(admin: Importer, ready: int) -> None:
    assert admin.call("GET", f"/{ready}/photos", 409) == {"error": "not_brought_in"}
    path = f"/{ready}/photos"
    assert admin.call("POST", f"{path}/text", 409, json={"numbers": [0]}) == {
        "error": "not_brought_in"
    }
    admin.bring(ready)
    admin.call("GET", f"/{ready + 9}/photos", 404)
    wrong: tuple[Json, ...] = (
        {"numbers": []},
        {"numbers": [-1]},
        {"numbers": ["1"]},
        {"numbers": [0], "x": 1},
    )
    for body in wrong:
        for to in ("library", "text"):
            admin.call("POST", f"{path}/{to}", 422, json=body)
    admin.call("POST", f"{path}/library", 422, json={"numbers": list(range(21))})
    for to in ("library", "text"):
        admin.call("POST", f"{path}/{to}", 404, json={"numbers": [6]})


def test_the_pictures_with_what_is_known_of_each(
    admin: Importer, ready: int, pieces: list[int]
) -> None:
    first, second, *_, last = look(admin, ready)
    assert first == {
        **{"n": 0, "was_in": "The hall", "caption": "The hall in spring.", "credit": "Ann Roe"},
        **{"before": FIRST, "after": SECOND, "size": "half", "width": 300, "height": 200},
        **{"can_be_shown": True, "is_cropped": False, "photo_id": None, "file": None},
        **{"why": None, "is_there": False, "was_taken_out": False},
        "piece": {"id": pieces[0], "title": "The hall", "chapter": 1},
    }
    assert (second["width"], second["caption"], second["credit"]) == (1700, "The piano", "")
    assert (last["was_in"], last["before"], last["after"]) == ("The mill", MILL, "")
    assert states(admin, ready) == [None] * 6


def test_into_the_library_and_the_text_and_one_undo_takes_them_out(
    admin: Importer, photos: Photographer, db: Session, ready: int, pieces: list[int]
) -> None:
    before = [written(db, one) for one in pieces]
    given = take(admin, ready)
    assert (len(given["photos"]), given["without"]) == (6, [])
    assert [written(db, one) for one in pieces] == before
    one = photos.read(given["photos"]["0"])
    assert one["caption"] == [said("The hall in "), said("spring", "italic"), said(".")]
    assert (one["credit"], one["revision"], one["state"]) == ("Ann Roe", 1, "waits")
    assert one["file_name"] == "made-up, picture 1.png"
    assert photos.file(one["id"], "original").content == CONTENTS[0]
    done = put(admin, ready)
    assert (done["put"], done["open"], done["without"]) == (list(range(6)), [], [])
    assert done["outline"]["can_undo"]["code"] == "photos"
    assert shape(db, pieces[0]) == HALL_WITH and shape(db, pieces[1]) == MILL_WITH
    # Each says what the library says of it, and is as wide as it was in Word.
    first = block_of(db, pieces[0])
    assert first | {"id": ""} == {"id": "", "photo_id": one["id"], "size": "half", "caption": None}
    assert states(admin, ready) == ["there"] * 6
    after = admin.undo()
    assert after["photos_left"] == 0
    assert [written(db, one) for one in pieces] == before
    assert len(photos.every()) == 6  # they stay in the library
    assert states(admin, ready) == [None] * 6
    assert put(admin, ready)["put"] == list(range(6)) and shape(db, pieces[0]) == HALL_WITH


def test_every_text_is_kept_as_it_was_before(
    admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    before = written(db, pieces[0])
    both(admin, ready)
    newest = select(PieceVersion).where(PieceVersion.piece_id == pieces[0])
    kept = db.scalars(newest.order_by(PieceVersion.id.desc())).first()
    assert kept is not None and kept.text == before


def test_asked_twice_nothing_comes_twice(
    admin: Importer, photos: Photographer, db: Session, ready: int, pieces: list[int]
) -> None:
    """Also when the first time was cut off after some of them."""
    take(admin, ready, 0, 1)
    done = put(admin, ready)
    assert (done["put"], done["without"]) == ([0, 1], [2, 3, 4, 5])
    step = done["outline"]["can_undo"]
    assert put(admin, ready, 0, 1)["outline"]["can_undo"] == step  # nothing was done
    assert both(admin, ready)["put"] == [2, 3, 4, 5]
    assert shape(db, pieces[0]) == HALL_WITH and shape(db, pieces[1]) == MILL_WITH
    assert len(photos.every()) == 6


def test_those_before_one_that_is_there_come_before_it(
    admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    both(admin, ready, 2)
    both(admin, ready, 1)
    assert shape(db, pieces[0]) == [*HALL[:4], 1, 2, *HALL[4:]]


# --- texts that were changed since


def test_lines_that_were_written_in(
    admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    admin.write(
        pieces[0],
        p("A new beginning, which nobody has seen in Word at all."),
        # Its end is another one, but not its beginning.
        p(FIRST[:55] + " a saw or a hammer, and by some who could not."),
        p("Something in between that is new here."),
        p("Another paragraph, wholly written anew."),
        p(PIANO + " It was never tuned again."),
        # What stood before the picture was deleted, and what comes after it is there.
        p(SPRING[:20] + "of that very year " + SPRING[20:]),
    )
    both(admin, ready)
    assert shape(db, pieces[0]) == [
        *("A new", "The hall", 0, "Something in", "Another paragraph,"),
        *("The piano", 1, 2, "In spring", 3),
    ]
    admin.undo()
    assert shape(db, pieces[0]) == [
        *("A new", "The hall", "Something in", "Another paragraph,", "The piano", "In spring"),
    ]


def test_a_place_that_is_not_there_any_more(
    admin: Importer, photos: Photographer, db: Session, ready: int, pieces: list[int]
) -> None:
    admin.write(pieces[0], p("All of this is another text now."), p(WINTER))
    assert states(admin, ready) == ["gone", None, None, "gone", None, None]
    done = both(admin, ready)
    assert (done["put"], done["without"]) == ([1, 2, 4, 5], [0, 3])
    # Before the line that came after them, as the one before them was deleted.
    assert shape(db, pieces[0]) == ["All of", 1, 2, "The second"]
    assert len(photos.every()) == 6  # they are in the library all the same


def test_a_line_that_comes_twice_tells_nothing(
    admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    admin.write(pieces[1], p(MILL), p("x"), p(MILL))
    assert states(admin, ready)[4:] == ["gone", "gone"]


def test_a_chapter_that_was_split_moved_combined_and_trashed(
    admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    hall, mill = pieces
    [heading_id] = [
        one["attrs"]["id"] for one in written(db, hall)["content"] if one["type"] == "heading"
    ]
    split(admin, hall, heading_id)
    [made] = everything(db).keys() - set(pieces)
    combine = {"item": item(mill), "combine_with_previous": True}
    admin.ask("POST", "/reshape", combine)
    found = look(admin, ready)
    assert [one["piece"] and one["piece"]["id"] for one in found] == [hall, *[made] * 5]
    both(admin, ready)
    assert shape(db, hall) == ["The hall", 0, "Nobody had"]
    assert shape(db, made) == [
        *("The piano", 1, 2, "The second", "In spring", 3, "The mill", 4, "The mill", 5),
    ]
    admin.undo()
    assert shape(db, made)[:3] == ["The piano", "The second", "In spring"]
    admin.ask("POST", "/trash", {"item": item(made)})
    assert states(admin, ready)[0] is None
    assert set(states(admin, ready)[1:]) <= {"trash", "gone"}


def test_one_that_is_open_for_writing_is_left_alone(
    app: FastAPI, admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    """In another window of one's own too, as what is typed there may not be here yet."""
    take(admin, ready)
    for who in (admin, Importer(app, db, Role.ADMIN)):
        token = opened(who, pieces[0])
        found = admin.call("GET", f"/{ready}/photos")
        assert [(one["id"], one["mine"]) for one in found["open"]] == [(pieces[0], who is admin)]
        done = put(admin, ready)
        assert done["open"] == [0, 1, 2, 3]
        assert saves(who, pieces[0], token, written(db, pieces[0])) == 200
        body = {"token": token["token"]}
        who.http.post(f"/api/pieces/{pieces[0]}/editing/leave", json=body)
        db.rollback()
    assert shape(db, pieces[1]) == MILL_WITH
    assert put(admin, ready)["put"] == [0, 1, 2, 3]


# --- undoing, and what was done by hand


def test_what_is_open_and_has_photos_already_is_told_for_whoever_undoes(
    app: FastAPI, admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    both(admin, ready)
    for who in (admin, Importer(app, db, Role.ADMIN)):
        token = opened(who, pieces[0])
        found = admin.call("GET", f"/{ready}/photos")
        assert found["open"] == []
        with_photos = [(one["id"], one["mine"]) for one in found["open_with_photos"]]
        assert with_photos == [(pieces[0], who is admin)]
        body = {"token": token["token"]}
        who.http.post(f"/api/pieces/{pieces[0]}/editing/leave", json=body)
        db.rollback()


def test_undo_after_somebody_wrote_on(
    admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    both(admin, ready)
    blocks = written(db, pieces[0])["content"]
    first, second = (one for one in blocks if one["type"] == "photo" and one in blocks[:6])
    second = second | {"attrs": second["attrs"] | {"caption": [said("His own words")]}}
    # One was moved, one has words of its own, and one was taken out.
    admin.write(pieces[0], p("New."), first, *blocks[2:5], second, *blocks[7:9])
    after = admin.undo()
    assert after["photos_left"] == 1
    assert shape(db, pieces[0]) == ["New.", *HALL[1:4], 1, *HALL[4:]]
    assert block_of(db, pieces[0])["caption"] == [said("His own words")]
    assert shape(db, pieces[1]) == ["The mill"]


def test_one_that_was_taken_out_by_hand_is_told_and_comes_back_only_if_asked_for(
    admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    both(admin, ready)
    blocks = written(db, pieces[0])["content"]
    admin.write(pieces[0], *(one for n, one in enumerate(blocks) if n != 1))
    assert states(admin, ready) == ["out", *["there"] * 5]
    assert put(admin, ready, 1, 2)["put"] == []
    assert put(admin, ready, 0)["put"] == [0]
    assert shape(db, pieces[0]) == HALL_WITH


def test_one_that_was_put_there_by_hand_is_there(
    admin: Importer, db: Session, ready: int, pieces: list[int]
) -> None:
    photo_id = take(admin, ready)["photos"]["4"]
    own = {"id": "h" * 12, "photo_id": photo_id, "size": "page", "caption": None}
    admin.write(pieces[1], p(MILL), {"type": "photo", "attrs": own})
    assert states(admin, ready)[4:] == ["there", None]
    assert put(admin, ready)["put"] == [0, 1, 2, 3, 5]


# --- the library


def test_a_picture_that_is_in_the_library_already(
    admin: Importer, photos: Photographer, db: Session, ready: int, pieces: list[int]
) -> None:
    own = photos.write(photos.add(CONTENTS[0], "own.png")["photo"], caption=[said("Mine")])
    piano = photos.add(CONTENTS[1], "piano.png")["photo"]
    photos.ask("POST", f"/{photos.add(CONTENTS[4])['photo']['id']}/remove")
    given = take(admin, ready)
    assert given["photos"]["0"] == own["id"] and given["without"] == [4]
    now = photos.read(own["id"])
    assert (now["caption"], now["credit"], now["file_name"]) == (
        [said("Mine")],
        "Ann Roe",
        "own.png",
    )
    assert photos.read(piano["id"])["caption"] == [said("The piano")]
    assert states(admin, ready)[4] == "removed"
    put(admin, ready)
    # In the text it has the words that it had in Word.
    assert block_of(db, pieces[0])["caption"][0] == said("The hall in ")
    # What somebody empties stays empty.
    photos.write(photos.read(piano["id"]), caption=[])
    take(admin, ready)
    assert photos.read(piano["id"])["caption"] == []


def test_the_better_file_stays_when_it_is_asked_for_again(
    admin: Importer, photos: Photographer, db: Session, ready: int, pieces: list[int]
) -> None:
    photo_id = take(admin, ready)["photos"]["0"]
    better = png(1200, 800)
    body = {"upload_id": photos.send(better, "better.png")}
    now = photos.ask("POST", f"/{photo_id}/files", body)
    assert take(admin, ready)["photos"]["0"] == photo_id
    assert len(photos.every()) == 6
    put(admin, ready)
    first = look(admin, ready)[0]
    assert (first["photo_id"], first["file"], first["is_there"]) == (photo_id, now["file"], True)
    # Not read by the worker yet, so its size is not known.
    assert (first["width"], first["height"]) == (None, None)


def test_what_cannot_be_a_photo_is_named_and_the_rest_is_done(
    admin: Importer, photos: Photographer, db: Session, settings: Settings
) -> None:
    drawing = b"\x01\0\0\0" + b"x" * 60
    body: str = (
        par("One", "Heading1")
        + par(run("A word with a note") + note_ref(1) + run(" in the first line of it."))
        + par(picture("rDraw"))
        + par(shown(0))
        + par(shown(1, crop='<a:srcRect l="10000"/>'))
        + par(MILL)
    )
    notes = {1: par(run("See ") + shown(2))}
    file = file_with(body, notes, rDraw=drawing)
    with zipfile.ZipFile(file, "a") as archive:  # a picture in a note has its place told there
        related = archive.read("word/_rels/document.xml.rels")
        archive.writestr("word/_rels/footnotes.xml.rels", related)
    file.seek(0)
    import_id = admin.read(settings, file)
    admin.bring(import_id)
    names = look(admin, import_id)
    in_note = next(one["n"] for one in names if one["why"] == "note")
    lost = hashlib.sha256(CONTENTS[0]).hexdigest()
    files.picture_path(settings.data_dir, f"{lost}.png").unlink()
    given = take(admin, import_id, *range(len(names)))
    by_why = {one["why"]: one["n"] for one in look(admin, import_id)}
    assert set(given["without"]) == {by_why["kind"], by_why["file"]}
    done = put(admin, import_id, *range(len(names)))
    assert len(done["put"]) == 1 and set(done["without"]) == {*given["without"], in_note}
    assert look(admin, import_id)[done["put"][0]]["is_cropped"]
    assert len(photos.every()) == 2


def test_the_worker_and_the_words_of_the_file_leave_what_word_said(
    admin: Importer, photos: Photographer, db: Session, ready: int, pieces: list[int]
) -> None:
    photo_id = take(admin, ready)["photos"]["1"]
    db.rollback()
    row = db.get_one(Photo, photo_id)
    says: Json = {"caption": [said("DSC 123")], "credit": "A camera", "taken": None}
    library.copies_made(db, photo_id, row.sha256, 1700, 200, says, datetime.now(UTC))
    db.commit()
    now = photos.read(photo_id)
    assert (now["caption"], now["credit"]) == ([said("The piano")], "A camera")


# --- a file that comes in now


def test_a_new_file_comes_in_with_its_photos(
    admin: Importer, db: Session, ready: int, settings: Settings
) -> None:
    take(admin, ready)
    one, two = [each["id"] for each in admin.bring(ready)["pieces"]]
    assert shape(db, one) == HALL_WITH and shape(db, two) == MILL_WITH
    assert db.get_one(Piece, one).revision == 1
    assert states(admin, ready) == ["there"] * 6
    assert put(admin, ready)["put"] == []
    # It goes out again as a whole, and comes in again.
    assert admin.call("POST", f"/{ready}/take-out")["stayed"] == []
    one, two = [each["id"] for each in admin.bring(ready)["pieces"]]
    assert shape(db, one) == HALL_WITH and states(admin, ready) == ["there"] * 6


def test_a_new_file_of_which_only_some_were_taken_before(
    admin: Importer, db: Session, ready: int
) -> None:
    take(admin, ready, 1, 5)
    one, two = [each["id"] for each in admin.bring(ready)["pieces"]]
    assert shape(db, one) == [*HALL[:4], 1, *HALL[4:]] and shape(db, two) == ["The mill", 5]
    assert both(admin, ready)["put"] == [0, 2, 3, 4]
    assert shape(db, one) == HALL_WITH and shape(db, two) == MILL_WITH


def test_a_piece_of_pictures_alone(admin: Importer, db: Session, settings: Settings) -> None:
    body = par("One", "Heading1") + par(MILL) + par("Two", "Heading1") + par(shown(0) + shown(1))
    import_id = admin.read(settings, file_with(body))
    piece_id = admin.bring(import_id)["pieces"][1]["id"]
    both(admin, import_id, 0, 1)
    assert [one for one in shape(db, piece_id) if one != ""] == [0, 1]
    admin.undo()
    admin.write(piece_id, p("Words of today."))
    assert states(admin, import_id) == ["gone", "gone"]


def test_the_same_picture_twice_with_words_under_one_of_them_only(
    admin: Importer, db: Session, settings: Settings
) -> None:
    body = par("One", "Heading1") + par(MILL) + par(shown(0)) + par(PIANO) + par(shown(0))
    body += par("The mill", "Caption") + par(WINTER) + par(shown(1)) + par(SPRING)
    import_id = admin.read(settings, file_with(body))
    (piece,) = [each["id"] for each in admin.bring(import_id)["pieces"]]

    def captions(piece_id: int) -> list[Any]:
        found = [one for one in written(db, piece_id)["content"] if one["type"] == "photo"]
        return [one["attrs"]["caption"] for one in found]

    both(admin, import_id, 0, 1, 2)
    # The second has the words of the library, and so has the third once somebody writes some.
    assert captions(piece) == [[], None, None]
    admin.undo()
    admin.call("POST", f"/{import_id}/take-out")
    (piece,) = [each["id"] for each in admin.bring(import_id)["pieces"]]
    assert captions(piece) == [[], None, None]
