"""The footnotes and the bibliography of a book, made by Node. Needs `npm ci` in citations/."""

import os
import shutil
import traceback
from pathlib import Path
from typing import Any

import pytest

from clcbook.sources import formatter
from clcbook.sources.formatter import FormattedBook, FormatterError, format_book

RIVERS = {
    "id": 1,
    "kind": "book",
    "fields": {
        "title": "A History of Rivers",
        "author": [{"given": "Ann", "family": "Doe"}],
        "publisher": "Example Press",
        "issued": {"date-parts": [[1987]]},
    },
    "always_listed": False,
}
# Half a character and one outside the first plane, which have to pass through the pipe.
NEWSLETTER = {
    "id": 2,
    "kind": "magazine",
    "fields": {"container-title": "River News 𐤀 \ud800", "issued": {"date-parts": [[1977, 9]]}},
    "always_listed": True,
}


def note(name: str, source: int, page: str) -> dict[str, Any]:
    locator = {"type": "page", "value": page}
    part = {
        "type": "source",
        "source_id": source,
        "locator": locator,
        "prefix": "",
        "suffix": "",
    }
    return {"id": name, "unsure": False, "parts": [part]}


def words(runs: list[dict[str, Any]]) -> str:
    return "".join(run["text"] for run in runs)


def test_a_book_of_two_chapters() -> None:
    first = [note("aaaaaaaaaaaa", 1, "5"), note("bbbbbbbbbbbb", 1, "6-7")]
    second = [note("cccccccccccc", 1, "8"), note("dddddddddddd", 9, "1")]

    book = format_book("18", [RIVERS, NEWSLETTER], [first, second])

    assert book.chapters[0][1] == {
        "id": "bbbbbbbbbbbb",
        "runs": [
            {"text": "Doe, "},
            {"text": "A History of Rivers", "italic": True},
            {"text": ", 6\u20137."},
        ],
        "missing": [],
    }
    assert [[words(each["runs"]) for each in chapter] for chapter in book.chapters] == [
        [
            "Ann Doe, A History of Rivers (Example Press, 1987), 5.",
            "Doe, A History of Rivers, 6\u20137.",
        ],
        ["Ann Doe, A History of Rivers (Example Press, 1987), 8.", "[source missing], 1."],
    ]
    assert book.chapters[1][1]["missing"] == [9]
    assert [entry["id"] for entry in book.bibliography] == [1, 2]
    assert words(book.bibliography[1]["runs"]) == "River News 𐤀 \ud800. September 1977."


def test_a_book_without_footnotes() -> None:
    assert format_book("17", [], [[], []]) == FormattedBook(chapters=[[], []], bibliography=[])


def test_an_error_in_node_says_nothing_of_the_book() -> None:
    with pytest.raises(FormatterError) as caught:
        format_book("secret", [RIVERS], [])
    said = "".join(traceback.format_exception(caught.value))
    assert "RangeError" in said
    assert "Rivers" not in said and "secret" not in str(caught.value)


@pytest.fixture
def fake_node(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Stands in for node. Each test writes what it does."""
    monkeypatch.setenv("PATH", f"{tmp_path}{os.pathsep}{os.environ['PATH']}")
    path = tmp_path / "node"
    path.touch(mode=0o755)
    return path


@pytest.mark.parametrize(
    "answer",
    [
        "",
        '{"chapters": [[',
        "[]",
        '{"chapters": [[]]}',
        '{"chapters": {}, "bibliography": []}',
        # One chapter was asked for.
        '{"chapters": [], "bibliography": []}',
        '{"chapters": ["Rivers"], "bibliography": []}',
        '{"chapters": [[]], "bibliography": ["Rivers"]}',
    ],
)
def test_an_answer_that_makes_no_sense(fake_node: Path, answer: str) -> None:
    fake_node.write_text(f"#!/bin/sh\ncat >/dev/null\nprintf %s '{answer}'\n")
    with pytest.raises(FormatterError) as caught:
        format_book("18", [RIVERS], [[]])
    assert "Rivers" not in "".join(traceback.format_exception(caught.value))


def test_node_takes_too_long(fake_node: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    fake_node.write_text("#!/bin/sh\necho Rivers\nexec sleep 60\n")
    monkeypatch.setattr(formatter, "TIME_LIMIT_SECONDS", 0.5)
    with pytest.raises(FormatterError, match="too long") as caught:
        format_book("18", [RIVERS], [])
    assert "Rivers" not in "".join(traceback.format_exception(caught.value))


def test_node_is_not_there(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PATH", str(tmp_path))
    with pytest.raises(FormatterError, match="Node could not be started"):
        format_book("18", [], [])


def test_node_is_told_nothing_but_the_path(
    fake_node: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DB_PASSWORD", "hidden")
    env = shutil.which("env")
    fake_node.write_text(f"#!/bin/sh\n{env} >{tmp_path}/seen\nexit 3\n")
    with pytest.raises(FormatterError, match="3"):
        format_book("18", [], [])
    names = {line.split("=")[0] for line in (tmp_path / "seen").read_text().splitlines()}
    # A shell adds the others itself.
    assert names - {"PWD", "SHLVL", "_", "OLDPWD"} == {"PATH"}
