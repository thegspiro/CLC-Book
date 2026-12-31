"""Reading PDFs, Word files and plain text, also in a process of its own."""

import io
import subprocess
from pathlib import Path

import pypdf
import pytest
from PIL import Image

from clcbook.attached import outside, reading
from clcbook.attached.reading import Page, Reading, draw, read, scanned
from clcbook.attached.words import ReadingError
from tests.pdf_files import pdf
from tests.word_files import gone, ins, note_ref, par, run, word_file


def put(folder: Path, data: bytes) -> Path:
    path = folder / "file"
    path.write_bytes(data)
    return path


def refusal(path: Path, extension: str) -> str:
    with pytest.raises(ReadingError) as refused:
        read(path, extension)
    return refused.value.code


def waits(process: subprocess.Popen[bytes], seconds: float) -> int:
    return process.wait(timeout=seconds)


def test_a_pdf_page_by_page(tmp_path: Path) -> None:
    given = pdf(
        ("words", "The hall was painted in May."),
        ("empty", ""),
        ("scan", "Zebras cross the river"),
        ("words", "Zoë has chairs"),
    )
    found = read(put(tmp_path, given), "pdf")
    assert found == Reading(
        [
            Page("The hall was painted in May."),
            Page(""),
            Page("", is_scan=True),
            Page("Zoë has chairs"),
        ],
        has_pages=True,
    )


def test_a_hyphen_at_the_end_of_a_line_is_kept(tmp_path: Path) -> None:
    (page,) = read(put(tmp_path, pdf(("words", "The Stone-\nRiver Hall"))), "pdf").pages
    assert page.words == "The Stone-\nRiver Hall"


def test_a_scan_is_read_by_the_machine(tmp_path: Path) -> None:
    path = put(tmp_path, pdf(("scan", "The river festival began in September."), ("empty", "")))
    assert scanned(path, 0) == "The river festival began in September."
    assert scanned(path, 1) == ""
    with pytest.raises(ReadingError, match="no_page"):
        scanned(path, 2)


def test_a_page_is_drawn(tmp_path: Path) -> None:
    path = put(tmp_path, pdf(("words", "One"), ("words", "Two")))
    with Image.open(io.BytesIO(draw(path, 1, 800))) as image:
        assert image.format == "JPEG"
        assert abs(image.width - 800) <= 1
        assert 1120 < image.height < 1140
    for n in (-1, 2):
        with pytest.raises(ReadingError, match="no_page"):
            draw(path, n, 800)


def test_a_page_a_mile_wide_is_drawn_no_larger_than_there_is_memory(tmp_path: Path) -> None:
    writer = pypdf.PdfWriter()
    writer.add_blank_page(14_000, 14_000)
    made = io.BytesIO()
    writer.write(made)
    with Image.open(io.BytesIO(draw(put(tmp_path, made.getvalue()), 0, 2_400))) as image:
        assert image.width == 2_400
    with Image.open(io.BytesIO(draw(tmp_path / "file", 0, 20_000))) as image:
        assert image.width * image.height < 25_000_000


def test_a_pdf_that_cannot_be_read(tmp_path: Path) -> None:
    assert refusal(put(tmp_path, b"%PDF-1.7 and nothing else"), "pdf") == "damaged_pdf"
    writer = pypdf.PdfWriter(io.BytesIO(pdf(("words", "Closed"))))
    writer.encrypt("a", algorithm="RC4-128")
    locked = io.BytesIO()
    writer.write(locked)
    assert refusal(put(tmp_path, locked.getvalue()), "pdf") == "locked_pdf"
    assert refusal(put(tmp_path, pdf(("empty", ""))), "pdf") == "no_words"


def test_a_file_with_too_much_in_it(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(reading, "MOST_PAGES", 1)
    assert refusal(put(tmp_path, pdf(("words", "One"), ("words", "Two"))), "pdf") == "too_long"
    monkeypatch.setattr(reading, "MOST_BYTES", 10)
    assert refusal(put(tmp_path, b"More than ten letters"), "txt") == "too_long"


def test_a_word_file(tmp_path: Path) -> None:
    body = (
        par(run("The first ") + run("paragraph") + note_ref(1))
        + f"<w:tbl><w:tr><w:tc>{par(run('In a table'))}</w:tc></w:tr></w:tbl>"
        + par(ins(run("Added")) + gone(run("Taken out")) + run(" and hidden", "<w:vanish/>"))
    )
    given = word_file(body, {1: par(run("A note"))}).getvalue()
    found = read(put(tmp_path, given), "docx")
    assert found == Reading([Page("The first paragraph\nIn a table\nAdded\n\nA note")], False)


def test_what_is_no_word_file(tmp_path: Path) -> None:
    assert refusal(put(tmp_path, b"PK\x03\x04 and nothing else"), "docx") == "not_word"
    assert refusal(put(tmp_path, word_file(par()).getvalue()), "docx") == "no_words"


def test_plain_text(tmp_path: Path) -> None:
    found = read(put(tmp_path, "One\r\nCafé".encode("cp1252")), "txt")
    assert found == Reading([Page("One\nCafé")], False)
    assert refusal(put(tmp_path, b" \n "), "txt") == "no_words"


def test_plain_text_with_page_breaks(tmp_path: Path) -> None:
    found = read(put(tmp_path, b"One\n\f\n\fThree\n\f"), "txt")
    assert found == Reading([Page("One"), Page(""), Page("Three")], True)


def test_a_long_text_comes_in_stretches_and_loses_no_word(tmp_path: Path) -> None:
    paragraphs = [f"{n} " + "word " * (n % 1500) + "end" for n in range(0, 9_000, 700)]
    found = read(put(tmp_path, "\n\n".join(paragraphs).encode()), "txt")
    assert len(found.pages) > 5
    assert all(0 < len(page.words) <= reading.STRETCH for page in found.pages)
    said = " ".join(page.words for page in found.pages).split()
    assert said == " ".join(paragraphs).split()


def test_it_is_done_by_another_process(tmp_path: Path) -> None:
    path = put(tmp_path, pdf(("words", "One"), ("scan", "Two rivers")))
    assert outside.read(path, "pdf", waits) == ([("One", False), ("", True)], True)
    assert outside.scanned(path, 1, waits) == "Two rivers"
    assert outside.draw(path, 0, 400).startswith(b"\xff\xd8")
    with pytest.raises(ReadingError, match="no_page"):
        outside.draw(path, 5, 400)


def test_a_process_that_crashes_is_only_a_file_that_could_not_be_read(tmp_path: Path) -> None:
    with pytest.raises(ReadingError, match="reading_failed"):
        outside.read(tmp_path / "gone", "txt", waits)
