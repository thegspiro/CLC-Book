"""The typesetting trial. Every check reads the finished PDF with pypdf."""

import re
from pathlib import Path

import pytest
from pypdf import PdfReader

import build as trial
from build import build
from pdfread import (
    footnote_text,
    furniture,
    images,
    index_entries,
    index_font,
    line_numbers,
    note_numbers,
    page_of,
    printed_page,
)

HERE = Path(__file__).parent
MARKERS = (
    "CHAPTERONE",
    "CHAPTERTWO",
    "EDITHMARK",
    "RANGESTART",
    "RANGEEND",
    "NOTEMARK",
    "LONGNOTESTART",
    "LONGNOTEEND",
)


def _built(tmp_path_factory, layout, markers=True):
    out = tmp_path_factory.mktemp("pdf") / f"{layout}.pdf"
    build(layout, out, markers=markers)
    return PdfReader(out)


@pytest.fixture(scope="session")
def print_pdf(tmp_path_factory):
    return _built(tmp_path_factory, "print")


@pytest.fixture(scope="session")
def draft_pdf(tmp_path_factory):
    return _built(tmp_path_factory, "draft")


def _text(pdf):
    return [page.extract_text() for page in pdf.pages]


def _squash(text):
    """Letters only as far as line breaking goes: no spaces, no hyphens."""
    return re.sub(r"[\s\-\u00ad]", "", text)


# --- the cases from the task ---------------------------------------------


def test_print_pages_are_6_by_9_with_bleed(print_pdf):
    page = print_pdf.pages[0]
    assert (page.trimbox.width, page.trimbox.height) == (432, 648)
    assert (page.bleedbox.width, page.bleedbox.height) == (450, 666)  # 0.125 in each side


def test_draft_is_letter_with_line_numbers_and_date(draft_pdf):
    assert (draft_pdf.pages[0].mediabox.width, draft_pdf.pages[0].mediabox.height) == (612, 792)
    assert all("Draft of 2026-12-27" in p.extract_text() for p in draft_pdf.pages)
    assert line_numbers(draft_pdf.pages[2])[:3] == [1, 2, 3]


def test_long_footnote_continues_and_loses_nothing(print_pdf):
    first, last = page_of(print_pdf, "LONGNOTESTART"), page_of(print_pdf, "LONGNOTEEND")
    assert last == first + 1


def test_footnotes_restart_in_each_chapter(print_pdf):
    assert note_numbers(print_pdf, chapter=1) == [1, 2, 3, 4]
    assert note_numbers(print_pdf, chapter=2) == [1, 2, 3]


def test_index_locators_match_the_pages(print_pdf):
    entry = index_entries(print_pdf)
    assert entry["Hall, Edith"] == [printed_page(print_pdf, "EDITHMARK")]
    start, end = printed_page(print_pdf, "RANGESTART"), printed_page(print_pdf, "RANGEEND")
    assert entry["missions, early years"] == [f"{start}–{end}"]
    assert entry["Pruitt, Amos"] == [f"{printed_page(print_pdf, 'NOTEMARK')}n3"]
    assert entry["Pruitt, A."] == ["see Pruitt, Amos"]


def test_same_entry_twice_on_a_page_prints_once(print_pdf):
    assert len(index_entries(print_pdf)["piano"]) == 1


def test_photo_page_is_italic_in_the_index(print_pdf):
    assert index_font(print_pdf, "Hall, Edith, photo").endswith("Italic")


def test_chapters_open_on_right_hand_pages(print_pdf):
    assert all(printed_page(print_pdf, m) % 2 == 1 for m in ("CHAPTERONE", "CHAPTERTWO"))


# --- what the cases above do not prove on their own -----------------------


def test_long_footnote_is_long_and_every_word_is_printed(print_pdf):
    source = (HERE / "book.typ").read_text(encoding="utf-8")
    body = source.split('#mark("LONGNOTESTART")', 1)[1].split('#mark("LONGNOTEEND")', 1)[0]
    plain = re.sub(r"#idx\w*\([^)]*\)", "", body)
    plain = plain.replace("_", "").replace("---", "—").replace("--", "–").replace("'", "’")
    plain = re.sub(r'"(?=\w)', "“", plain).replace('"', "”")
    assert len(plain.split()) >= 400
    first = page_of(print_pdf, "LONGNOTESTART")
    printed = footnote_text(print_pdf, first) + footnote_text(print_pdf, first + 1)
    assert _squash(plain) in _squash(
        printed.replace("LONGNOTESTART", "").replace("LONGNOTEEND", "")
    )


def test_a_range_is_really_a_range(print_pdf):
    assert printed_page(print_pdf, "RANGEEND") > printed_page(print_pdf, "RANGESTART")


def test_only_the_photo_locator_is_italic(print_pdf):
    assert not index_font(print_pdf, "Hall, Edith").endswith("Italic")


def test_index_is_sorted_ignoring_case(print_pdf):
    mains = [k for k in index_entries(print_pdf).mains]
    assert mains == sorted(mains, key=str.lower)
    assert mains != sorted(mains), "the trial needs entries where case would change the order"


def test_index_locators_hold_in_the_draft(draft_pdf):
    entry = index_entries(draft_pdf)
    assert entry["Hall, Edith"] == [printed_page(draft_pdf, "EDITHMARK")]
    start, end = printed_page(draft_pdf, "RANGESTART"), printed_page(draft_pdf, "RANGEEND")
    assert end > start
    assert entry["missions, early years"] == [f"{start}–{end}"]
    assert entry["Pruitt, Amos"] == [f"{printed_page(draft_pdf, 'NOTEMARK')}n3"]
    assert entry["Pruitt, A."] == ["see Pruitt, Amos"]
    assert len(entry["piano"]) == 1


def test_print_photos_are_300_dpi_with_captions_and_one_bleeds(print_pdf):
    placed = [(n, img) for n, page in enumerate(print_pdf.pages, 1) for img in images(page)]
    assert len(placed) == 3
    for figure, (number, img) in enumerate(placed, 1):
        assert img.dpi >= 299.5, f"figure {figure} is {img.dpi:.0f} dpi"
        assert f"Figure {figure}." in print_pdf.pages[number - 1].extract_text()
    bleeding = []
    for number, img in placed:
        page = print_pdf.pages[number - 1]
        if img.top > page.trimbox.top:
            assert img.top == pytest.approx(float(page.bleedbox.top), abs=0.1)
            assert img.left == pytest.approx(float(page.bleedbox.left), abs=0.1)
            assert img.right == pytest.approx(float(page.bleedbox.right), abs=0.1)
            bleeding.append(number)
        else:
            assert img.left >= page.trimbox.left and img.right <= page.trimbox.right
    assert len(bleeding) == 1


def test_draft_shows_labeled_boxes_instead_of_photos(draft_pdf):
    assert not any(images(page) for page in draft_pdf.pages)
    text = "\n".join(_text(draft_pdf))
    for figure in (1, 2, 3):
        assert f"PHOTO {figure}" in text
        assert f"Figure {figure}." in text


def test_first_page_says_everything_is_invented(print_pdf, draft_pdf):
    for pdf in (print_pdf, draft_pdf):
        assert "invented" in pdf.pages[0].extract_text()


@pytest.mark.parametrize("layout", ["print", "draft"])
def test_copies_without_markers_are_the_same_book(tmp_path_factory, layout):
    marked = _built(tmp_path_factory, layout)
    clean = _built(tmp_path_factory, layout, markers=False)
    assert not any(m in page for m in MARKERS for page in _text(clean))

    def bare(pdf):
        pages = []
        for text in _text(pdf):
            for m in MARKERS:
                text = text.replace(m, "")
            pages.append(_squash(text))
        return pages

    assert bare(clean) == bare(marked)
    assert index_entries(clean) == index_entries(marked)


@pytest.mark.parametrize("layout", ["print", "draft"])
def test_only_literata_is_embedded(print_pdf, draft_pdf, layout):
    pdf = {"print": print_pdf, "draft": draft_pdf}[layout]
    names = set()
    for page in pdf.pages:
        fonts = page["/Resources"].get_object().get("/Font", {})
        names |= {f.get_object()["/BaseFont"].split("+")[-1] for f in fonts.values()}
    assert names and all(name.startswith("Literata") for name in names), names


def test_a_missing_font_fails_the_build(tmp_path, monkeypatch):
    monkeypatch.setattr(trial, "FONT_DIR", tmp_path)
    with pytest.raises(Exception, match="(?i)font"):
        build("print", tmp_path / "x.pdf")
    assert not (tmp_path / "x.pdf").exists()


def test_building_twice_gives_the_same_file(tmp_path):
    build("print", tmp_path / "a.pdf")
    build("print", tmp_path / "b.pdf")
    assert (tmp_path / "a.pdf").read_bytes() == (tmp_path / "b.pdf").read_bytes()


def test_a_missing_marker_fails_loudly(print_pdf):
    with pytest.raises(AssertionError, match="NOSUCHMARK"):
        page_of(print_pdf, "NOSUCHMARK")


# --- what spills past the end of a chapter --------------------------------

SPILLS = {
    # A footnote that runs on for pages after the chapter's last line of text.
    "footnote": '#lorem(150) End.#footnote[#lorem(900)] #mark("BODYEND")',
    # A photo with no room left on the chapter's last page, so it floats to the next.
    "photo": '#lorem(500) #mark("BODYEND") #bleed-photo("feedstore.png", 4.3in, [d], [Caption.])',
}


def _build_chapters(tmp_path, monkeypatch, layout, first_chapter):
    """The book's own templates around two small chapters."""
    templates = (HERE / "book.typ").read_text(encoding="utf-8")
    templates = templates.split("// " + "-" * 64 + " title")[0]
    (tmp_path / "index.typ").write_bytes((HERE / "index.typ").read_bytes())
    (tmp_path / "book.typ").write_text(
        f"{templates}Title\n#chapter[One]\n{first_chapter}\n"
        '#chapter[Two]\n#mark("CHAPTERTWO") Text.\n',
        encoding="utf-8",
    )
    monkeypatch.setattr(trial, "HERE", tmp_path)
    out = tmp_path / "out.pdf"
    build(layout, out, markers=True)
    return PdfReader(out)


@pytest.mark.parametrize(
    "layout, spill", [("print", "footnote"), ("draft", "footnote"), ("print", "photo")]
)
def test_overflow_past_a_chapter_end_is_not_a_blank_page(tmp_path, monkeypatch, layout, spill):
    pdf = _build_chapters(tmp_path, monkeypatch, layout, SPILLS[spill])
    body_end, next_chapter = page_of(pdf, "BODYEND"), page_of(pdf, "CHAPTERTWO")
    overflow, blank = [], []
    for number in range(body_end + 1, next_chapter):
        head, foot, has_content = furniture(pdf.pages[number - 1])
        if has_content:
            overflow.append(number)
            assert foot == str(number), f"page {number} has text but lost its page number"
            # A page with a photo running off the top never has a running head.
            assert bool(head) == (spill != "photo"), f"page {number} running head: {head!r}"
        else:
            blank.append(number)
            assert (head, foot) == ("", ""), f"blank page {number} shows {head!r} {foot!r}"
    assert overflow, "nothing spilled past the last line of the chapter"
    assert bool(blank) == (layout == "print"), f"blank pages: {blank}"
