"""Opening a file that says it is a Word file."""

import io
import tracemalloc
import zipfile

import pytest

from clcbook.word import package
from clcbook.word.model import WordError
from clcbook.word.package import Package
from tests.word_files import par, part, word_file


def code_of(file: io.BytesIO) -> str:
    with pytest.raises(WordError) as caught:
        opened = Package(file)
        opened.xml(opened.main)
    return caught.value.code


def zipped(**files: str) -> io.BytesIO:
    result = io.BytesIO()
    with zipfile.ZipFile(result, "w") as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    result.seek(0)
    return result


def test_names_are_read_with_short_prefixes() -> None:
    opened = Package(word_file(par("Words")))
    root = opened.xml(opened.main)
    assert root.tag == "w:document"
    assert [found.text for found in root.iter("w:t")] == ["Words"]


def test_a_strict_file_reads_like_any_other() -> None:
    strict = part("document", f"<w:body>{par('Words', 'Quote')}</w:body>").replace(
        "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
        "http://purl.oclc.org/ooxml/wordprocessingml/main",
    )
    opened = Package(word_file("", parts={"word/document.xml": strict}))
    [style] = opened.xml(opened.main).iter("w:pStyle")
    assert style.get("w:val") == "Quote"


def test_relationships_are_found_from_the_part_they_belong_to() -> None:
    links = {
        "rUp": ("image", "../media/up.png"),
        "rRoot": ("image", "/word/media/root.png"),
        "rWeb": ("hyperlink", "https://example.org/a"),
    }
    related = Package(word_file("", links=links)).related("word/document.xml")
    assert related["rUp"].target == "media/up.png"
    assert related["rRoot"].target == "word/media/root.png"
    assert related["rWeb"].target == "https://example.org/a"
    assert related["rWeb"].external and not related["rRoot"].external
    assert related["rStyles"].kind == "styles"


def test_a_part_without_relationships_has_none() -> None:
    assert Package(word_file("")).related("word/styles.xml") == {}


def test_the_kind_of_a_picture_comes_from_the_list_of_types() -> None:
    types = (
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="PNG" ContentType="image/png"/>'
        '<Override PartName="/word/media/odd.bin" ContentType="image/tiff"/></Types>'
    )
    opened = Package(word_file("", parts={"[Content_Types].xml": types}))
    assert opened.content_type("word/media/image1.png") == "image/png"
    assert opened.content_type("word/media/odd.bin") == "image/tiff"
    assert opened.content_type("word/media/unknown.xyz") == "application/octet-stream"


def test_what_is_not_a_word_file_is_refused() -> None:
    assert code_of(io.BytesIO(b"")) == "not_word"
    assert code_of(io.BytesIO(b"%PDF-1.7 words")) == "not_word"
    assert code_of(zipped(**{"a.txt": "a zip of something else"})) == "not_word"
    assert code_of(zipped(**{"[Content_Types].xml": "<Types/>"})) == "not_word"


def test_an_old_or_locked_file_has_its_own_answer() -> None:
    assert code_of(io.BytesIO(bytes.fromhex("d0cf11e0a1b11ae1") + bytes(600))) == "old_or_locked"


def test_a_damaged_file_is_refused() -> None:
    whole = word_file(par("Words")).getvalue()
    assert code_of(io.BytesIO(whole[: len(whole) // 2])) == "not_word"
    assert code_of(word_file("", parts={"word/document.xml": "<w:document"})) == "damaged"
    hurt = bytearray(whole)
    at = whole.index(b"word/document.xml") + 40
    hurt[at : at + 20] = bytes(20)
    assert code_of(io.BytesIO(bytes(hurt))) == "damaged"


def test_a_doctype_is_refused_before_anything_in_it_grows() -> None:
    bomb = '<!DOCTYPE a [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;">]><a>&b;</a>'
    assert code_of(word_file("", parts={"word/document.xml": bomb})) == "damaged"


def test_xml_that_is_nested_too_deep_is_refused() -> None:
    deep = "<w:p>" * 1000 + "</w:p>" * 1000
    assert code_of(word_file(deep)) == "damaged"


def test_a_part_that_unpacks_to_too_much_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(package, "MAX_XML", 5_000)
    assert code_of(word_file(par("a" * 6_000))) == "too_big"


def test_a_file_that_unpacks_to_too_much_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(package, "MAX_TOTAL", 9_000)
    assert code_of(word_file(par("a" * 9_000))) == "too_big"


def test_too_many_parts_are_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(package, "MAX_PARTS", 5)
    assert code_of(word_file("")) == "too_big"


def lying(content: bytes, method: int) -> io.BytesIO:
    """A Word file whose styles say that they are small."""
    file = word_file("")
    with zipfile.ZipFile(file, "a") as archive:
        archive.writestr("word/liar.xml", content, method)
        archive.getinfo("word/liar.xml").file_size = 100
    return file


@pytest.mark.parametrize("method", [zipfile.ZIP_DEFLATED, zipfile.ZIP_BZIP2, zipfile.ZIP_LZMA])
def test_a_part_that_lies_about_its_size_is_never_unpacked(method: int) -> None:
    file = lying(bytes(50_000_000), method)
    tracemalloc.start()
    with pytest.raises(WordError) as caught:
        Package(file).data("word/liar.xml")
    assert caught.value.code == "damaged"
    assert tracemalloc.get_traced_memory()[1] < 5_000_000
    tracemalloc.stop()


def test_a_zip_of_an_unknown_version_is_refused() -> None:
    hurt = bytearray(word_file("").getvalue())
    hurt[hurt.index(b"PK\x01\x02") + 6] = 99
    assert code_of(io.BytesIO(bytes(hurt))) == "not_word"
