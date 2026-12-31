"""Texts, recordings and transcripts of sources through HTTP, and the worker that reads them."""

import io
import math
import struct
import threading
import time
import wave
import zipfile
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from PIL import Image
from sqlalchemy import Engine, select, text, update
from sqlalchemy.orm import Session

from clcbook.app import create_app
from clcbook.attached import READ_SCANS, READ_TEXT, find, outside, reading_job, transcripts
from clcbook.attached.folding import sought
from clcbook.attached.purposes import PURPOSES
from clcbook.attached.routes import Drawing
from clcbook.attached.words import ReadingError
from clcbook.config import Settings
from clcbook.errors import ApiError
from clcbook.exports.worker import HANDLERS, JobFailed
from clcbook.models import AuditEntry, Job, JobState, Role, SourceFile, SourcePart, User
from tests.integration.attached import Attacher
from tests.integration.conftest import race, wait_for_lock_waits
from tests.integration.test_restore_guards import wait_until
from tests.integration.test_worker import Begin, begin
from tests.pdf_files import pdf
from tests.word_files import par, run, word_file

__all__ = ["begin"]  # a fixture

SRT = """1
00:00:01,000 --> 00:00:03,500
We met in the old hall on

2
00:00:03,500 --> 00:00:06,000
Maple Street, and Zoë

3
00:00:06,000 --> 00:00:09,000
brought the chairs.
"""


def recording(seconds: float = 1) -> bytes:
    """A quiet tone. WAV."""
    made = io.BytesIO()
    with wave.open(made, "wb") as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(8000)
        tone = (int(3000 * math.sin(n / 6)) for n in range(int(8000 * seconds)))
        file.writeframes(b"".join(struct.pack("<h", one) for one in tone))
    return made.getvalue()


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
def ann(app: FastAPI, db: Session) -> Attacher:
    return Attacher(app, db, Role.ADMIN)


@pytest.fixture
def bo(app: FastAPI, db: Session) -> Attacher:
    return Attacher(app, db, Role.CONTRIBUTOR)


@pytest.fixture
def read_all(begin: Begin, db: Session) -> Callable[[], None]:
    """Lets the worker do all that there is to do."""

    def done() -> bool:
        db.rollback()
        waiting = select(Job.id).where(Job.state.in_([JobState.WAITING, JobState.RUNNING]))
        return db.scalar(waiting.limit(1)) is None

    def read_all() -> None:
        worker = begin(**{kind: HANDLERS[kind] for kind in (READ_TEXT, READ_SCANS, "everything")})
        wait_until(done)
        worker.end()

    return read_all


def words(parts: list[Any]) -> list[str]:
    return [part["words"] for part in parts]


def check_sought(db: Session) -> None:
    """What is looked through is always what the parts say."""
    db.rollback()
    for file_id, whole in db.execute(select(SourceFile.id, SourceFile.sought)).all():
        begins = 0
        said = []
        for part in db.scalars(
            select(SourcePart).where(SourcePart.file_id == file_id).order_by(SourcePart.n)
        ):
            assert part.begins == begins
            said.append(sought(part.words))
            begins += len(said[-1]) + 1
        assert (whole or "") == " ".join(said)


# --- attaching


def test_a_text_is_read_page_by_page(
    ann: Attacher, read_all: Callable[[], None], db: Session
) -> None:
    file = ann.attach("text", pdf(("words", "The hall"), ("words", "on Maple Street")), "News.pdf")
    assert (file["is_ready"], file["error"], file["parts"]) == (False, None, 0)
    read_all()
    (now,) = ann.files()
    assert now == file | {"is_ready": True, "has_pages": True, "parts": 2}
    assert words(ann.parts(file)) == ["The hall", "on Maple Street"]
    assert words(ann.parts(file, "?first=1&count=1")) == ["on Maple Street"]
    check_sought(db)


def test_a_word_file_has_no_pages(ann: Attacher, read_all: Callable[[], None]) -> None:
    file = ann.attach("text", word_file(par(run("Minutes"))).getvalue(), "Minutes.docx")
    read_all()
    (now,) = ann.files()
    assert (now["has_pages"], now["parts"], now["extension"]) == (False, 1, "docx")
    assert words(ann.parts(file)) == ["Minutes"]
    ann.refused("not_found", "GET", f"/{file['id']}/pages/0")


def test_the_scans_of_a_text_are_read_after_it(
    ann: Attacher, read_all: Callable[[], None], db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(reading_job, "SCANS_AT_ONCE", 2)
    said = ["Blue river", "Green valley", "Seven chairs"]
    pages = [("words", "A cover"), *(("scan", one) for one in said), ("empty", "")]
    file = ann.attach("text", pdf(*pages), "Scans.pdf")
    read_all()
    (now,) = ann.files()
    assert (now["is_ready"], now["waiting"], now["error"]) == (True, 0, None)
    assert words(ann.parts(file)) == ["A cover", *said, ""]
    assert [part["scan"] for part in ann.parts(file)] == [None, "read", "read", "read", None]
    kinds = list(db.scalars(select(Job.kind).order_by(Job.id)))
    assert kinds == [READ_TEXT, READ_SCANS, READ_SCANS]  # so another job can come between
    check_sought(db)


def test_what_somebody_typed_for_a_scan_is_kept(
    ann: Attacher, read_all: Callable[[], None], monkeypatch: pytest.MonkeyPatch, db: Session
) -> None:
    file = ann.attach("text", pdf(("scan", "Blue river"), ("scan", "Two hills")), "Scans.pdf")
    real = outside.scanned

    def slow(path: Path, n: int, wait: Any) -> str:
        if n == 0:
            ann.ask("PUT", f"/{file['id']}/parts/0", {"before": "", "words": "What it says"})
        return real(path, n, wait)

    monkeypatch.setattr(outside, "scanned", slow)
    read_all()
    assert words(ann.parts(file)) == ["What it says", "Two hills"]
    check_sought(db)


@pytest.mark.parametrize("error", [ReadingError("reading_failed"), JobFailed("took_too_long")])
def test_one_scan_that_cannot_be_read_does_not_stop_the_others(
    ann: Attacher,
    read_all: Callable[[], None],
    monkeypatch: pytest.MonkeyPatch,
    error: Exception,
    db: Session,
) -> None:
    file = ann.attach("text", pdf(("scan", "Blue river"), ("scan", "Two hills")), "Scans.pdf")
    real = outside.scanned

    def fails(path: Path, n: int, wait: Any) -> str:
        if n == 0:
            raise error
        return real(path, n, wait)

    with monkeypatch.context() as patch:
        patch.setattr(outside, "scanned", fails)
        read_all()
    assert [(p["words"], p["scan"]) for p in ann.parts(file)] == [
        ("", "failed"),
        ("Two hills", "read"),
    ]
    (now,) = ann.files()
    assert (now["error"], now["waiting"], now["failed"]) == (None, 0, 1)
    again = ann.ask("POST", f"/{file['id']}/read-again")
    assert (again["waiting"], again["failed"]) == (1, 0)
    ann.ask("POST", f"/{file['id']}/read-again")  # pressed twice
    read_all()
    assert words(ann.parts(file)) == ["Blue river", "Two hills"]
    ann.ask("POST", f"/{file['id']}/read-again")  # nothing is left to read
    db.rollback()
    assert db.scalar(text("SELECT COUNT(*) FROM jobs")) == 3
    check_sought(db)


def test_a_text_that_cannot_be_read_says_why_and_can_be_tried_again(
    ann: Attacher, read_all: Callable[[], None], db: Session
) -> None:
    file = ann.attach("text", b"%PDF-1.7 and nothing else", "Broken.pdf")
    read_all()
    (now,) = ann.files()
    assert (now["is_ready"], now["error"]) == (False, "damaged_pdf")
    again = ann.ask("POST", f"/{file['id']}/read-again")
    assert again["error"] is None
    ann.ask("POST", f"/{file['id']}/read-again")  # pressed twice
    db.rollback()
    assert db.scalar(text("SELECT COUNT(*) FROM jobs")) == 2
    # Its job is gone, as nobody takes jobs over from a backup.
    db.execute(text("DELETE FROM jobs"))
    db.commit()
    assert ann.files()[0]["error"] == "server_error"


def test_scans_that_could_not_be_read_can_be_tried_again(
    ann: Attacher, read_all: Callable[[], None], monkeypatch: pytest.MonkeyPatch, db: Session
) -> None:
    file = ann.attach("text", pdf(("scan", "Blue river")), "Scans.pdf")

    def fails(*_: Any) -> str:
        raise ReadingError("scan_failed")

    with monkeypatch.context() as patch:
        patch.setattr(outside, "scanned", fails)
        read_all()
    (now,) = ann.files()
    assert (now["is_ready"], now["waiting"], now["error"]) == (True, 1, "scan_failed")
    ann.ask("POST", f"/{file['id']}/read-again")
    read_all()
    assert words(ann.parts(file)) == ["Blue river"]


def test_a_removed_text_is_not_read_until_it_is_back(
    ann: Attacher, read_all: Callable[[], None]
) -> None:
    file = ann.attach("text", b"Plain words", "Plain.txt")
    ann.ask("POST", f"/{file['id']}/remove")
    read_all()
    back = ann.ask("POST", f"/{file['id']}/put-back")
    assert (back["is_ready"], back["error"]) == (False, "server_error")
    ann.ask("POST", f"/{file['id']}/read-again")
    read_all()
    assert words(ann.parts(file)) == ["Plain words"]


def test_the_same_key_attaches_once(ann: Attacher, db: Session) -> None:
    upload = ann.send("text", b"Plain words", "Plain.txt")
    body = {"key": "k" * 12, "source_id": ann.source(), "kind": "text", "upload_id": upload}
    first = ann.ask("POST", "", body)
    assert ann.ask("POST", "", body) == first
    db.rollback()
    assert db.scalar(text("SELECT COUNT(*) FROM jobs")) == 1


def test_a_file_needs_a_source_that_is_there(ann: Attacher, db: Session) -> None:
    upload = ann.send("text", b"Plain words", "Plain.txt")
    source = ann.source()
    body = {"key": "k" * 12, "source_id": 999, "kind": "text", "upload_id": upload}
    ann.refused("not_found", "POST", "", body)
    db.execute(text("UPDATE sources SET removed_at = NOW(6)"))
    db.commit()
    ann.refused("source_removed", "POST", "", body | {"source_id": source})


# --- transcripts


def test_a_transcript_is_there_at_once(ann: Attacher, db: Session) -> None:
    file = ann.attach("transcript", SRT.encode(), "Talk.srt")
    assert (file["is_ready"], file["parts"], file["recording_id"]) == (True, 3, None)
    assert ann.parts(file)[1] == {
        "n": 1, "words": "Maple Street, and Zoë", "was": None,
        "starts_ms": 3500, "ends_ms": 6000, "scan": None,
    }  # fmt: skip
    check_sought(db)


def test_what_only_looks_like_a_transcript_is_refused(ann: Attacher, db: Session) -> None:
    upload = ann.send("transcript", b"WEBVTT\n\nNothing with a time", "Talk.vtt")
    body = {"key": "k" * 12, "source_id": ann.source(), "kind": "transcript", "upload_id": upload}
    assert ann.ask("POST", "", body, 422) == {"error": "not_transcript"}
    db.rollback()
    assert db.scalar(text("SELECT COUNT(*) FROM source_files")) == 0


def test_a_transcript_finds_its_recording_whichever_comes_first(ann: Attacher) -> None:
    def belongs() -> dict[str, str | None]:
        names = {file["id"]: file["file_name"] for file in ann.files()}
        return {
            file["file_name"]: names.get(file["recording_id"])
            for file in ann.files()
            if file["kind"] == "transcript"
        }

    ann.attach("transcript", SRT.encode(), "Part 1.srt")
    ann.attach("recording", recording(), "part 1.wav")
    assert belongs() == {"Part 1.srt": "part 1.wav"}
    ann.attach("recording", recording(), "part 2.wav")
    ann.attach("recording", recording(), "part 3.wav")
    ann.attach("transcript", SRT.encode(), "PART 3.vtt")  # by its name
    ann.attach("transcript", SRT.encode(), "rest.srt")  # the only one without
    ann.attach("transcript", SRT.encode(), "more.srt")  # none is left
    assert belongs() == {
        "Part 1.srt": "part 1.wav",
        "PART 3.vtt": "part 3.wav",
        "rest.srt": "part 2.wav",
        "more.srt": None,
    }


def test_a_recording_and_its_transcript_that_come_at_the_same_moment(
    ann: Attacher, bo: Attacher, engine: Engine, root_engine: Engine
) -> None:
    source = ann.source()
    sound, talk = (
        {"key": key * 12, "kind": kind, "upload_id": who.send(kind, data, name)}
        for who, key, kind, data, name in (
            (ann, "r", "recording", recording(), "Talk.wav"),
            (bo, "t", "transcript", SRT.encode(), "Talk.srt"),
        )
    )
    with ThreadPoolExecutor(2) as pool:
        with engine.connect() as holder:
            holder.execute(text(f"SELECT id FROM sources WHERE id = {source} FOR UPDATE"))
            both = [
                pool.submit(who.ask, "POST", "", body | {"source_id": source})
                for who, body in ((ann, sound), (bo, talk))
            ]
            wait_for_lock_waits(root_engine, 2)
            holder.rollback()
        sound, talk = (one.result(timeout=30) for one in both)
    now = {file["id"]: file for file in ann.files()}
    assert now[talk["id"]]["recording_id"] == sound["id"]


def test_a_transcript_goes_where_it_is_told_to(ann: Attacher) -> None:
    one = ann.attach("recording", recording(), "one.wav")["id"]
    two = ann.attach("recording", recording(), "two.wav")["id"]
    file = ann.attach("transcript", SRT.encode(), "two.srt", recording_id=one)
    assert file["recording_id"] == one
    path = f"/{file['id']}"
    assert ann.ask("PUT", path, {"first_page": 1, "recording_id": two})["recording_id"] == two
    other = ann.attach("transcript", SRT.encode(), "other.srt")
    assert other["recording_id"] == one
    ann.refused("has_transcript", "PUT", path, {"first_page": 1, "recording_id": one})
    ann.refused("not_found", "PUT", path, {"first_page": 1, "recording_id": file["id"]})
    assert ann.ask("PUT", path, {"first_page": 1, "recording_id": None})["recording_id"] is None


def test_a_transcript_that_comes_back_may_find_its_place_taken(ann: Attacher) -> None:
    one = ann.attach("recording", recording(), "one.wav")["id"]
    first = ann.attach("transcript", SRT.encode(), "first.srt")["id"]
    ann.ask("POST", f"/{first}/remove")
    second = ann.attach("transcript", SRT.encode(), "second.srt")
    assert second["recording_id"] == one
    assert ann.ask("POST", f"/{first}/put-back")["recording_id"] is None
    ann.ask("POST", f"/{second['id']}/remove")
    assert ann.ask("POST", f"/{second['id']}/put-back")["recording_id"] == one


# --- the files themselves


def test_a_recording_is_played_in_parts(ann: Attacher) -> None:
    data = recording()
    file = ann.attach("recording", data, "Ann\u2019s talk.wav")
    assert (file["is_ready"], file["parts"]) == (True, 0)
    path = f"/api/source-files/{file['id']}/file"
    whole = ann.http.get(path)
    assert whole.content == data
    assert whole.headers["content-type"] == "audio/wav"
    assert whole.headers["accept-ranges"] == "bytes"
    assert whole.headers["x-accel-buffering"] == "no"
    assert whole.headers["content-disposition"].startswith("inline; filename*=utf-8''Ann")
    part = ann.http.get(path, headers={"Range": "bytes=100-199"})
    assert (part.status_code, part.content) == (206, data[100:200])
    assert part.headers["content-range"] == f"bytes 100-199/{len(data)}"
    assert ann.http.get(f"{path}?download=true").headers["content-disposition"][:10] == "attachment"


def test_what_a_browser_might_run_is_only_downloaded(ann: Attacher) -> None:
    file = ann.attach("text", b"<script>alert(1)</script>", "Plain.txt")
    answer = ann.http.get(f"/api/source-files/{file['id']}/file")
    assert answer.headers["content-disposition"].startswith("attachment")
    assert answer.headers["content-type"] == "text/plain; charset=utf-8"


def test_a_page_is_shown_as_a_picture(
    ann: Attacher, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    file = ann.attach("text", pdf(("words", "One"), ("words", "Two")), "News.pdf")
    path = f"/api/source-files/{file['id']}/pages"
    answer = ann.http.get(f"{path}/1?width=400")
    assert answer.headers["content-type"] == "image/jpeg"
    with Image.open(io.BytesIO(answer.content)) as image:
        assert abs(image.width - 400) <= 1
    ann.refused("not_found", "GET", f"/{file['id']}/pages/2")
    ann.refused("invalid_request", "GET", f"/{file['id']}/pages/0?width=9000")

    def fails(*_: Any) -> bytes:
        raise ReadingError("reading_failed")

    with monkeypatch.context() as patch:
        patch.setattr(outside, "draw", fails)
        assert ann.ask("GET", f"/{file['id']}/pages/0", status=500) == {"error": "cannot_be_drawn"}
    for one in (settings.data_dir / "kept").glob("*.pdf"):
        one.unlink()
    assert ann.ask("GET", f"/{file['id']}/pages/0", status=404) == {"error": "file_gone"}
    assert ann.ask("GET", f"/{file['id']}/file", status=404) == {"error": "file_gone"}


def test_only_so_many_wait_for_a_picture(monkeypatch: pytest.MonkeyPatch) -> None:
    may_go_on = threading.Event()

    def slow(*_: Any) -> bytes:
        assert may_go_on.wait(30)
        return b"drawn"

    monkeypatch.setattr(outside, "draw", slow)
    drawing = Drawing()
    most = Drawing.MOST_ASKING
    with ThreadPoolExecutor(most) as pool:
        waiting = [pool.submit(drawing.draw, Path("a.pdf"), 0, 400) for _ in range(most)]
        wait_until(lambda: not drawing._asking._value)
        with pytest.raises(ApiError, match="busy"):
            drawing.draw(Path("a.pdf"), 0, 400)
        may_go_on.set()
        assert [one.result(timeout=30) for one in waiting] == [b"drawn"] * most
    assert drawing.draw(Path("a.pdf"), 0, 400) == b"drawn"


# --- correcting


def test_a_line_is_corrected_and_its_times_stay(ann: Attacher, db: Session) -> None:
    file = ann.attach("transcript", SRT.encode(), "Talk.srt")
    path = f"/{file['id']}/parts/1"
    body = {"before": "Maple Street, and Zoë", "words": " Mable\nStreet, \0 and Zoe  "}
    for _ in range(2):  # the answer to the first can be lost
        part = ann.ask("PUT", path, body)
        assert part == {
            "n": 1, "words": "Mable Street, and Zoe", "was": "Maple Street, and Zoë",
            "starts_ms": 3500, "ends_ms": 6000, "scan": None,
        }  # fmt: skip
    check_sought(db)
    ann.refused("words_changed", "PUT", path, body | {"words": "Something else"})
    assert ann.ask("PUT", path, {"before": part["words"], "words": ""})["words"] == ""
    check_sought(db)
    back = ann.ask("PUT", path, {"before": "", "words": "Maple Street, and Zoë"})
    assert back["was"] is None  # as it was sent
    check_sought(db)
    ann.refused("not_found", "PUT", f"/{file['id']}/parts/3", body)
    ann.ask("POST", f"/{file['id']}/remove")
    ann.refused("file_removed", "PUT", path, body)


def test_two_who_correct_the_same_line(
    ann: Attacher, db: Session, engine: Any, root_engine: Any
) -> None:
    from clcbook.attached import store
    from tests.integration.conftest import NOW

    file = ann.attach("transcript", SRT.encode(), "Talk.srt")
    ended = []

    def attempt(words: str) -> Callable[[Session], object]:
        def correct(session: Session) -> None:
            try:
                store.correct(session, file["id"], 0, "We met in the old hall on", words, 1, NOW)
                ended.append("ok")
            except ApiError as error:
                ended.append(error.code)

        return correct

    db.execute(update(User).values(id=User.id))
    db.commit()
    lock = f"SELECT id FROM source_files WHERE id = {file['id']} FOR UPDATE"
    race(engine, root_engine, lock, [attempt("One"), attempt("Another one")])
    assert sorted(ended) == ["ok", "words_changed"]
    check_sought(db)


def test_the_number_of_the_first_page(ann: Attacher) -> None:
    file = ann.attach("text", b"One\n\fTwo", "Plain.txt")
    path = f"/{file['id']}"
    changed = ann.ask("PUT", path, {"first_page": -3, "recording_id": None})
    assert changed["first_page"] == -3
    ann.refused("invalid_request", "PUT", path, {"first_page": 10**9, "recording_id": None})


# --- finding


def places(found: Any) -> list[tuple[int, str, str, str]]:
    return [
        (match["n"], match["before"], match["words"], match["after"])
        for file in found["files"]
        for match in file["matches"]
    ]


def test_words_are_found_over_the_end_of_a_line(ann: Attacher) -> None:
    ann.attach("transcript", SRT.encode(), "Talk.srt")
    found = ann.find("hall on maple street")
    assert found["total"] == 1
    assert places(found) == [
        (0, "We met in the old ", "hall on Maple Street", ", and Zoë brought the chairs.")
    ]
    (match,) = found["files"][0]["matches"]
    assert (match["start"], match["end"], match["last"], match["starts_ms"]) == (18, 25, 1, 1000)
    assert places(ann.find("zoe")) == [
        (1, "We met in the old hall on Maple Street, and ", "Zoë", " brought the chairs.")
    ]
    assert places(ann.find("chairs")) == [
        (2, "We met in the old hall on Maple Street, and Zoë brought the ", "chairs", ".")
    ]


def test_words_are_found_in_pages(ann: Attacher, read_all: Callable[[], None]) -> None:
    said = "The congre-\ngation  of Šimek\u2019s 😀 hall\n\fmoved in May. The hall was sold."
    file = ann.attach("text", said.encode(), "Plain.txt")
    read_all()
    assert places(ann.find("CONGREGATION of simek's")) == [
        (0, "The ", "congre- gation of Šimek\u2019s", " 😀 hall moved in May. The hall was sold.")
    ]
    assert places(ann.find("hall moved")) == [
        (0, "The congre- gation of Šimek\u2019s 😀 ", "hall moved", " in May. The hall was sold.")
    ]
    found = ann.find("hall")
    assert found["total"] == 2
    assert found["files"][0]["file_id"] == file["id"]
    # The browser counts two for a sign like this one.
    match = found["files"][0]["matches"][0]
    assert said.encode("utf-16-le")[2 * match["start"] : 2 * match["end"]].decode("utf-16-le") == (
        "hall"
    )


def test_a_page_with_very_many_words_is_searched_soon(
    ann: Attacher, read_all: Callable[[], None]
) -> None:
    page = "The river runs past the old mill. " * 30_000
    file = ann.attach("text", f"First\f{page}\fLast".encode(), "Long.txt")
    read_all()
    started = time.monotonic()
    found = ann.find("river", file_id=file["id"])
    assert time.monotonic() - started < 5
    assert (found["total"], len(found["files"][0]["matches"])) == (30_000, find.MOST)
    second = found["files"][0]["matches"][1]
    assert (second["before"][-4:], second["words"], second["after"][:5]) == (
        *("The ", "river", " runs"),
    )


def test_signs_that_mysql_knows_mean_nothing(ann: Attacher) -> None:
    ann.attach("transcript", b"WEBVTT\n\n00:01.000 --> 00:02.000\n100% of it_all\n", "Talk.vtt")
    assert ann.find("0% o")["total"] == 1
    assert ann.find("t_a")["total"] == 1
    for nothing in ("%%", "__", "it all", "1%", "'", "a", " "):
        assert ann.find(nothing) == {"total": 0, "files": []}


def test_every_file_shows_some_of_its_places(
    ann: Attacher, read_all: Callable[[], None], monkeypatch: pytest.MonkeyPatch
) -> None:
    first = ann.attach("text", b"hall " * 30, "One.txt")
    second = ann.attach("text", b"hall " * 4, "Two.txt", source_id=ann.source("b" * 12))
    third = ann.attach("text", b"hall " * 4, "Three.txt", source_id=ann.source("b" * 12))
    read_all()

    def counts(**where: int) -> list[tuple[int, int, int]]:
        found = ann.find("hall", **where)
        assert found["total"] == sum(file["count"] for file in found["files"])
        return [(f["file_id"], f["count"], len(f["matches"])) for f in found["files"]]

    assert counts() == [(first["id"], 30, 10), (second["id"], 4, 4), (third["id"], 4, 4)]
    assert counts(file_id=first["id"]) == [(first["id"], 30, 30)]
    assert counts(source_id=second["source_id"]) == [(second["id"], 4, 4), (third["id"], 4, 4)]
    monkeypatch.setattr(find, "MOST", 12)
    assert counts() == [(first["id"], 30, 10), (second["id"], 4, 2), (third["id"], 4, 0)]


def test_what_was_corrected_is_found_as_it_is_now(ann: Attacher) -> None:
    file = ann.attach("transcript", SRT.encode(), "Talk.srt")
    body = {"before": "We met in the old hall on", "words": "We met in the new barn on"}
    ann.ask("PUT", f"/{file['id']}/parts/0", body)
    assert ann.find("old hall")["total"] == 0
    assert places(ann.find("barn on maple"))[0][2] == "barn on Maple"
    assert places(ann.find("chairs"))[0][0] == 2


def test_nothing_is_found_in_what_was_removed(ann: Attacher, db: Session) -> None:
    file = ann.attach("transcript", SRT.encode(), "Talk.srt")
    ann.ask("POST", f"/{file['id']}/remove")
    assert ann.find("chairs")["total"] == 0
    ann.ask("POST", f"/{file['id']}/put-back")
    assert ann.find("chairs")["total"] == 1
    db.execute(text("UPDATE sources SET removed_at = NOW(6)"))
    db.commit()
    assert ann.find("chairs")["total"] == 0


# --- who may


def test_a_reviewer_is_not_told_of_them(app: FastAPI, db: Session, ann: Attacher) -> None:
    file = ann.attach("transcript", SRT.encode(), "Talk.srt")
    reviewer = Attacher(app, db, Role.REVIEWER)
    path = f"/{file['id']}"
    correction = {"before": "x", "words": "y"}
    for method, rest, body in [
        ("GET", "", None),
        ("POST", "/find", {"words": "hall"}),
        ("PUT", path, {"first_page": 1, "recording_id": None}),
        ("GET", f"{path}/file", None),
        ("GET", f"{path}/parts", None),
        ("GET", f"{path}/pages/0", None),
        ("PUT", f"{path}/parts/0", correction),
        ("POST", f"{path}/remove", None),
        ("POST", f"{path}/read-again", None),
    ]:
        reviewer.refused("not_allowed", method, rest, body)


def test_a_contributor_attaches_and_only_an_admin_removes(
    ann: Attacher, bo: Attacher, db: Session
) -> None:
    file = bo.attach("transcript", SRT.encode(), "Talk.srt")
    path = f"/{file['id']}"
    bo.refused("not_allowed", "POST", f"{path}/remove")
    bo.refused("not_allowed", "POST", f"{path}/put-back")
    for _ in range(2):
        assert ann.ask("POST", f"{path}/remove")["removed"]
    assert bo.files() == []
    assert [one["removed"] for one in ann.files()] == [True]
    bo.refused("not_found", "GET", f"{path}/parts")
    bo.refused("not_found", "GET", f"{path}/file")
    assert len(ann.parts(file)) == 3
    db.rollback()
    entry = db.scalars(select(AuditEntry).where(AuditEntry.action == "source_file_removed")).one()
    assert entry.detail == {"file_id": str(file["id"]), "source_id": str(file["source_id"])}


def test_each_kind_has_its_purpose() -> None:
    assert {kind: purpose.name for kind, purpose in PURPOSES.items()} == {
        "text": "source_text",
        "recording": "recording",
        "transcript": "transcript",
    }


def test_the_file_of_everything_has_what_was_sent_and_what_was_corrected(
    ann: Attacher, read_all: Callable[[], None], db: Session
) -> None:
    pages = pdf(("words", "A cover"), ("scan", "Blue river"), ("words", "The end"))
    scans = ann.attach("text", pages, "Scans.pdf")
    ann.attach("text", b"Plain words", "Notes.txt")
    sound = ann.attach("recording", recording(), "Talk.wav")
    talk = ann.attach("transcript", SRT.encode(), "Talk.srt")
    ann.attach("text", b"Taken out", "Gone.txt")
    ann.ask("POST", f"/{ann.files()[-1]['id']}/remove")
    ann.ask("PUT", f"/{scans['id']}", {"first_page": 0, "recording_id": None})
    second = {"before": "Maple Street, and Zoë", "words": "Maple Street, and Zoe"}
    ann.ask("PUT", f"/{talk['id']}/parts/1", second)
    read_all()
    made = ann.http.post("/api/exports", json={"layout": "everything", "piece_ids": None})
    assert made.status_code == 201, made.text
    read_all()
    sent = ann.http.get(f"/api/exports/{made.json()['id']}/file")
    archive = zipfile.ZipFile(io.BytesIO(sent.content))
    folder = "Texts and recordings/River News"
    assert [name for name in archive.namelist() if name.startswith("Texts")] == [
        f"{folder}/Scans.pdf",
        f"{folder}/Scans, its words.txt",
        f"{folder}/Notes.txt",
        f"{folder}/Talk.wav",
        f"{folder}/Talk.srt",
        f"{folder}/Talk, corrected.vtt",
    ]
    assert archive.read(f"{folder}/Scans.pdf") == pages
    assert archive.read(f"{folder}/Scans, its words.txt").decode() == (
        "--- Sheet 1 ---\n\nA cover\n\n--- Page 1 ---\n\nBlue river\n\n--- Page 2 ---\n\nThe end\n"
    )
    assert archive.read(f"{folder}/Talk.srt") == SRT.encode()
    corrected = transcripts.read(archive.read(f"{folder}/Talk, corrected.vtt"))
    was = transcripts.read(SRT.encode())
    assert [line.starts_ms for line in corrected] == [line.starts_ms for line in was]
    assert corrected[1].words == "Maple Street, and Zoe"
    assert sound["extension"] == "wav"
