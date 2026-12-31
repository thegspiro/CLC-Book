"""Passages of recordings through HTTP: times, the words that are copied, and private notes."""

import io
import zipfile
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest
from fastapi import FastAPI
from sqlalchemy.orm import Session

from clcbook.models import Role
from tests.integration.attached import Attacher
from tests.integration.test_attached import (
    ann,
    app,
    begin,
    bo,
    read_all,
    recording,
    settings,
)

__all__ = ["ann", "app", "begin", "bo", "read_all", "settings"]  # fixtures

LONG = """1
00:00:59,700 --> 00:01:01,400
Before it.

2
00:01:01,480 --> 00:01:05,200
They met in a hall.

3
00:01:05,200 --> 00:01:09,300
It was cold.

4
00:01:09,300 --> 00:01:40,000
After it, for a long time.
"""


class Listener:
    """Ann or Bo, with the passages of the one source."""

    def __init__(self, who: Attacher) -> None:
        self.who = who

    def ask(self, method: str, path: str, body: Any = None, status: int = 200) -> Any:
        answer = self.who.http.request(method, f"/api/source-passages{path}", json=body)
        assert answer.status_code == status, answer.text
        return answer.json()

    def add(self, file: Any, starts: int, ends: int, key: str = "p" * 12, **more: Any) -> Any:
        body = {"key": key, "file_id": file["id"], "starts": starts, "ends": ends}
        return self.ask("POST", "", body | more)

    def all(self) -> list[Any]:
        found: list[Any] = self.ask("GET", f"?source_id={self.who.source()}")["passages"]
        return found


@pytest.fixture
def listener(ann: Attacher) -> Listener:
    return Listener(ann)


@pytest.fixture
def talk(ann: Attacher) -> tuple[Any, Any]:
    sound = ann.attach("recording", recording(), "Talk.wav")
    return sound, ann.attach("transcript", LONG.encode(), "Talk.srt")


def test_the_words_between_the_times_are_copied(listener: Listener, talk: tuple[Any, Any]) -> None:
    made = listener.add(talk[0], 61, 70)  # those of lines 2 and 3, in whole seconds
    assert made["words"] == "They met in a hall.\nIt was cold."
    assert (made["starts"], made["ends"], made["note"], made["now"]) == (61, 70, "", None)
    # Within one long line, there is nothing but that.
    inside = listener.add(talk[1], 80, 85, "q" * 12)
    assert inside["words"] == "After it, for a long time."
    assert listener.add(talk[0], 500, 510, "r" * 12)["words"] == ""
    assert [one["starts"] for one in listener.all()] == [61, 500, 80]  # each file by itself


def test_the_same_passage_is_kept_once(listener: Listener, talk: tuple[Any, Any]) -> None:
    first = listener.add(talk[0], 61, 70)
    assert listener.add(talk[0], 61, 70) == first
    assert listener.add(talk[0], 61, 70, "q" * 12) == first
    listener.ask("POST", f"/{first['id']}/remove")
    again = listener.add(talk[0], 61, 70, "r" * 12)
    assert again["id"] != first["id"]
    # The one that was removed can still be put back.
    assert [(one["id"], one["removed"]) for one in listener.all()] == [
        (first["id"], True),
        (again["id"], False),
    ]


def test_two_at_once_are_one(listener: Listener, talk: tuple[Any, Any]) -> None:
    with ThreadPoolExecutor(8) as pool:
        made = list(pool.map(lambda n: listener.add(talk[0], 61, 70, f"{n:012}"), range(8)))
    assert all(one == made[0] for one in made) and len(listener.all()) == 1


def test_the_copy_stays_when_the_transcript_is_corrected(
    listener: Listener,
    ann: Attacher,
    talk: tuple[Any, Any],
) -> None:
    made = listener.add(talk[0], 61, 70)
    listener.ask("PUT", f"/{made['id']}/note", {"before": "", "note": "Ask Zoë"})
    better = {"before": "It was cold.", "words": "It was very cold."}
    ann.ask("PUT", f"/{talk[1]['id']}/parts/2", better)
    now = "They met in a hall.\nIt was very cold."
    (seen,) = listener.all()
    assert (seen["words"], seen["now"]) == (made["words"], now)
    path = f"/{made['id']}/copy-words"
    copied = listener.ask("POST", path)
    assert (copied["words"], copied["now"], copied["note"]) == (now, None, "Ask Zoë")
    assert copied["words_at"] > made["words_at"]
    assert listener.ask("POST", path) == copied
    # Without its transcript, it keeps what it has.
    ann.ask("POST", f"/{talk[1]['id']}/remove")
    assert listener.ask("POST", path) == copied and listener.all() == [copied]


def test_words_come_later_with_the_transcript(
    listener: Listener,
    ann: Attacher,
) -> None:
    sound = ann.attach("recording", recording(), "Talk.wav")
    made = listener.add(sound, 61, 70)
    assert (made["words"], made["now"]) == ("", None)
    ann.attach("transcript", LONG.encode(), "Talk.srt")
    assert listener.all()[0]["now"] == "They met in a hall.\nIt was cold."


def test_a_note_never_takes_the_place_of_one_that_was_not_seen(
    listener: Listener,
    bo: Attacher,
    talk: tuple[Any, Any],
) -> None:
    path = f"/{listener.add(talk[0], 61, 70)['id']}/note"
    first = {"before": "", "note": "  Who was there?\r\nAsk Zoë. "}
    assert listener.ask("PUT", path, first)["note"] == "Who was there?\nAsk Zoë."
    listener.ask("PUT", path, first)  # its answer was lost
    other = {"before": "", "note": "Mine"}
    assert Listener(bo).ask("PUT", path, other, 409) == {"error": "note_changed"}
    other["before"] = "Who was there?\nAsk Zoë."
    assert Listener(bo).ask("PUT", path, other)["note"] == "Mine"
    listener.ask("PUT", path, {"before": "Mine", "note": "x" * 20_001}, 422)


def test_of_two_notes_at_the_same_moment_one_is_refused(
    listener: Listener, talk: tuple[Any, Any]
) -> None:
    path = f"/api/source-passages/{listener.add(talk[0], 61, 70)['id']}/note"
    with ThreadPoolExecutor(6) as pool:
        answers = pool.map(
            lambda n: listener.who.http.put(path, json={"before": "", "note": f"Note {n}"}),
            range(6),
        )
        assert sorted(one.status_code for one in answers) == [200, *([409] * 5)]


def test_another_time_begins_with_the_same_note(listener: Listener, talk: tuple[Any, Any]) -> None:
    first = listener.add(talk[0], 61, 70)
    listener.ask("PUT", f"/{first['id']}/note", {"before": "", "note": "Ask Zoë"})
    other = listener.add(talk[0], 61, 66, "q" * 12, note_of=first["id"])
    assert (other["words"], other["note"]) == ("They met in a hall.", "Ask Zoë")
    assert len(listener.all()) == 2


def test_who_may_remove_one(
    listener: Listener,
    bo: Attacher,
    talk: tuple[Any, Any],
) -> None:
    contributor = Listener(bo)
    anns, bos = listener.add(talk[0], 61, 70), contributor.add(talk[0], 80, 90, "q" * 12)
    assert [one["can_remove"] for one in contributor.all()] == [False, True]
    assert contributor.ask("POST", f"/{anns['id']}/remove", status=403) == {"error": "not_allowed"}
    assert contributor.ask("POST", f"/{bos['id']}/remove")["removed"]
    # Only who can put it back is told of it.
    assert [one["removed"] for one in contributor.all()] == [False, True]
    assert [one["removed"] for one in listener.all()] == [False, True]
    listener.ask("POST", f"/{anns['id']}/remove")
    assert [one["id"] for one in contributor.all()] == [bos["id"]]
    listener.ask("POST", f"/{anns['id']}/put-back")
    for path, method in (("note", "PUT"), ("copy-words", "POST")):
        body = {"before": "", "note": "x"} if method == "PUT" else None
        gone = listener.ask(method, f"/{bos['id']}/{path}", body, 409)
        assert gone == {"error": "passage_removed"}
    assert not listener.ask("POST", f"/{bos['id']}/put-back")["removed"]
    assert len(listener.all()) == 2


def test_what_is_refused(
    listener: Listener,
    ann: Attacher,
    talk: tuple[Any, Any],
) -> None:
    body = {"key": "p" * 12, "file_id": talk[0]["id"], "starts": 5, "ends": 5}
    for wrong in ({}, {"starts": -1}, {"starts": 9}, {"ends": 2**31}, {"key": "P"}, {"more": 1}):
        assert listener.ask("POST", "", body | wrong, 422) == {"error": "invalid_request"}
    body["ends"] = 9
    assert listener.ask("POST", "", body | {"file_id": 999}, 404) == {"error": "not_found"}
    assert listener.ask("POST", "", body | {"note_of": 999}, 404) == {"error": "not_found"}
    page = ann.attach("text", b"Plain words", "Notes.txt")
    listener.ask("POST", "", body | {"file_id": page["id"]}, 422)
    ann.ask("POST", f"/{talk[0]['id']}/remove")
    assert listener.ask("POST", "", body, 409) == {"error": "file_removed"}
    assert listener.all() == []


def test_a_recording_that_is_removed_keeps_its_passages(
    listener: Listener,
    ann: Attacher,
    talk: tuple[Any, Any],
) -> None:
    made = listener.add(talk[0], 61, 70)
    ann.ask("POST", f"/{talk[0]['id']}/remove")
    assert listener.all() == [made]


def test_no_reviewer_is_told_of_them(
    listener: Listener,
    app: FastAPI,
    db: Session,
    talk: tuple[Any, Any],
) -> None:
    made = listener.add(talk[0], 61, 70)
    reviewer = Listener(Attacher(app, db, Role.REVIEWER))
    source = listener.who.source()
    note = {"before": "", "note": "x"}
    for method, path, body in (
        ("GET", f"?source_id={source}", None),
        ("POST", "", {"key": "q" * 12, "file_id": talk[0]["id"], "starts": 1, "ends": 2}),
        ("PUT", f"/{made['id']}/note", note),
        ("POST", f"/{made['id']}/copy-words", None),
        ("POST", f"/{made['id']}/remove", None),
        ("POST", f"/{made['id']}/put-back", None),
    ):
        assert reviewer.ask(method, path, body, 403) == {"error": "not_allowed"}


def test_the_file_of_everything_has_them(
    listener: Listener,
    ann: Attacher,
    talk: tuple[Any, Any],
    read_all: Callable[[], None],
) -> None:
    first = listener.add(talk[0], 61, 70)
    listener.ask("PUT", f"/{first['id']}/note", {"before": "", "note": "Ask Zoë"})
    listener.add(talk[0], 3600, 3725, "q" * 12)
    gone = listener.add(talk[0], 1, 2, "r" * 12)
    listener.ask("POST", f"/{gone['id']}/remove")
    made = ann.http.post("/api/exports", json={"layout": "everything", "piece_ids": None})
    assert made.status_code == 201, made.text
    read_all()
    sent = ann.http.get(f"/api/exports/{made.json()['id']}/file")
    archive = zipfile.ZipFile(io.BytesIO(sent.content))
    assert archive.read("Passages of recordings.txt").decode() == (
        "River News\nTalk.wav, 1:01\u20131:10\n\n"
        "What was said:\nThey met in a hall.\nIt was cold.\n\nNotes:\nAsk Zoë\n\n----\n\n"
        "River News\nTalk.wav, 1:00:00\u20131:02:05\n"
    )
    assert "Passages of recordings.txt" in archive.read("Read me.txt").decode()
    # The notes are in that text only, and in none of the Word files.
    books = [name for name in archive.namelist() if name.endswith(".docx")]
    assert books
    for name in books:
        book = zipfile.ZipFile(io.BytesIO(archive.read(name)))
        assert not any("Ask Zoë".encode() in book.read(part) for part in book.namelist())


def test_a_recording_and_its_transcript_are_one(listener: Listener, ann: Attacher) -> None:
    lone = ann.attach("transcript", LONG.encode(), "Talk.srt")
    made = listener.add(lone, 61, 70)
    sound = ann.attach("recording", recording(), "Talk.wav")
    files = {one["id"]: one for one in ann.files()}
    assert files[lone["id"]]["recording_id"] == sound["id"]
    assert listener.add(sound, 61, 70, "q" * 12)["id"] == made["id"]
    assert len(listener.all()) == 1
