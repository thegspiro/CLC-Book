"""What a photo's file says about itself."""

from pathlib import Path
from typing import Any

import pytest
from PIL import Image

from clcbook.photos import reading
from clcbook.photos.kinds import extension_of
from clcbook.photos.reading import Found, PhotoError, read
from tests.photo_files import (
    ARTIST,
    COPYRIGHT,
    DESCRIPTION,
    GPS,
    ORIENTATION,
    drawn,
    exif,
    iptc,
    laid_down,
    saved,
    xmp,
)


@pytest.fixture
def found(tmp_path: Path) -> Any:
    def found(content: bytes) -> Found:
        path = tmp_path / "one"
        path.write_bytes(content)
        return read(path)

    return found


def words(caption: list[dict[str, Any]]) -> str:
    assert all(node.keys() == {"type", "text"} for node in caption)
    return "".join(node["text"] for node in caption)


@pytest.mark.parametrize(
    ("kind", "extension"),
    [
        ("JPEG", "jpg"),
        ("PNG", "png"),
        ("GIF", "gif"),
        ("TIFF", "tif"),
        ("WEBP", "webp"),
        ("HEIF", "heic"),
        ("AVIF", "avif"),
        ("BMP", "bmp"),
    ],
)
def test_the_kind_is_told_from_what_is_in_the_file(kind: str, extension: str, found: Any) -> None:
    content = saved(drawn(), kind)
    assert extension_of(content[:4096]) == extension
    assert found(content) == Found(120, 80, [], "", None)


@pytest.mark.parametrize(
    "first",
    [
        b"",
        b"\xff\xd8",
        b"%PDF-1.7",
        b"BMX is a kind of bicycle, and no picture",
        b"PK\x03\x04",
        b"<svg xmlns='http://www.w3.org/2000/svg'/>",
        b"\0\0\0\x20ftypisom\0\0\0\0isomiso2mp41",
        b"\0\0\0\x14ftypqt  \0\0\0\0qt  ",
        b"\0\0\0\x01ftypheic",
        b"II*\0\x10\0\0\0CR\x02\0",
        b"RIFF\0\0\0\0WAVE",
    ],
)
def test_what_is_no_photo(first: bytes) -> None:
    assert extension_of(first) is None


def test_other_beginnings_of_the_same_kinds() -> None:
    assert extension_of(b"MM\0*\0\0\0\x08") == "tif"
    assert extension_of(b"II+\0\x08\0\0\0") == "tif"  # over 4 GB, but it may be small too
    assert extension_of(b"\0\0\0\x18ftypmif1\0\0\0\0mif1heic") == "heic"
    assert extension_of(b"\0\0\0\x18ftypmif1\0\0\0\0mif1avif") == "avif"


@pytest.mark.parametrize("kind", ["JPEG", "PNG", "WEBP", "HEIF", "AVIF"])
@pytest.mark.parametrize("orientation", range(1, 9))
def test_width_and_height_are_of_the_upright_picture(
    kind: str, orientation: int, found: Any
) -> None:
    content = saved(laid_down(drawn(), orientation), kind, exif=exif({ORIENTATION: orientation}))
    assert (found(content).width, found(content).height) == (120, 80)


def test_the_size_of_a_turned_tiff(found: Any) -> None:
    content = saved(laid_down(drawn(), 6), "TIFF", tiffinfo={ORIENTATION: 6})
    assert (found(content).width, found(content).height) == (120, 80)


def test_what_exif_says(found: Any) -> None:
    said = exif(
        {DESCRIPTION: "Ann\u2019s boat ".encode(), ARTIST: "Ben Doe"},
        "1987:06:14 10:30:00",
    )
    one = found(saved(drawn(), exif=said))
    assert words(one.caption) == "Ann\u2019s boat"
    assert (one.credit, one.taken) == ("Ben Doe", {"date-parts": [[1987, 6, 14]]})


def test_the_day_of_the_scan_is_not_when_it_was_taken(found: Any) -> None:
    scanned = exif({306: "2020:01:02 03:04:05"}, digitized="2020:01:02 03:04:05")
    created = xmp("", 'xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:CreateDate="2020-01-02"')
    assert found(saved(drawn(), exif=scanned, xmp=created)).taken is None


@pytest.mark.parametrize(
    "junk", ["OLYMPUS DIGITAL CAMERA", "SONY DSC", "Exif_JPEG_PICTURE", "  ", "\0\0", "dav"]
)
def test_what_cameras_write_into_every_photo_is_no_caption(junk: str, found: Any) -> None:
    assert found(saved(drawn(), exif=exif({DESCRIPTION: junk}))).caption == []


@pytest.mark.parametrize(
    "day", ["0000:00:00 00:00:00", "    :  :     :  :  ", "1987:13:40 00:00:00", "soon"]
)
def test_a_day_that_is_none(day: str, found: Any) -> None:
    assert found(saved(drawn(), exif=exif({}, day))).taken is None


def test_what_iptc_says(found: Any) -> None:
    said = iptc({120: "A pi\u00f1ata\r\nin May".encode(), 80: b"Cleo Roe", 55: b"19870600"})
    one = found(saved(drawn(), extra=said))
    assert words(one.caption) == "A pi\u00f1ata in May"
    assert (one.credit, one.taken) == ("Cleo Roe", {"date-parts": [[1987, 6]]})
    old = iptc(
        {120: "A pi\u00f1ata".encode("cp1252"), 110: b"Roe Archive", 80: b"Cleo"}, is_utf8=False
    )
    one = found(saved(drawn(), extra=old))
    assert (words(one.caption), one.credit) == ("A pi\u00f1ata", "Roe Archive")


DESCRIBED = (
    '<dc:description><rdf:Alt><rdf:li xml:lang="de">Das Boot</rdf:li>'
    '<rdf:li xml:lang="x-default">The boat &amp; the pier</rdf:li></rdf:Alt></dc:description>'
)


@pytest.mark.parametrize("kind", ["JPEG", "PNG", "TIFF", "WEBP", "HEIF", "AVIF"])
def test_what_xmp_says(kind: str, found: Any) -> None:
    packet = xmp(
        DESCRIBED + "<dc:creator><rdf:Seq><rdf:li>Ann Doe</rdf:li><rdf:li>Ben Doe</rdf:li>"
        "</rdf:Seq></dc:creator>",
        'photoshop:DateCreated="1987-06-14T10:30:00+02:00"',
    )
    if kind == "PNG":
        from PIL.PngImagePlugin import PngInfo

        text = PngInfo()
        text.add_itxt("XML:com.adobe.xmp", packet.decode())
        content = saved(drawn(), kind, pnginfo=text)
    elif kind == "TIFF":
        content = saved(drawn(), kind, tiffinfo={700: packet})
    else:
        content = saved(drawn(), kind, xmp=packet)
    one = found(content)
    assert words(one.caption) == "The boat & the pier"
    assert (one.credit, one.taken) == ("Ann Doe, Ben Doe", {"date-parts": [[1987, 6, 14]]})


def test_the_first_that_says_something_counts_for_each_field(found: Any) -> None:
    one = found(
        saved(
            drawn(),
            xmp=xmp("<dc:creator>Ann of XMP</dc:creator>", 'exif:DateTimeOriginal="1987"'),
            extra=iptc({120: b"Caption of IPTC", 80: b"Ben of IPTC"}),
            exif=exif({DESCRIPTION: "Caption of EXIF", COPYRIGHT: "Doe"}, "2001:02:03 00:00:00"),
        )
    )
    assert words(one.caption) == "Caption of IPTC"
    assert (one.credit, one.taken) == ("Ann of XMP", {"date-parts": [[1987]]})


@pytest.mark.parametrize(
    "packet",
    [
        b"<not xml",
        b"",
        b"\0\0",
        b'<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]><x>&b;</x>',
    ],
)
def test_xmp_that_cannot_be_read_hides_nothing_else(packet: bytes, found: Any) -> None:
    said = exif({DESCRIPTION: "The boat"})
    assert words(found(saved(drawn(), xmp=packet, exif=said)).caption) == "The boat"


def test_long_words_are_cut_and_what_cannot_be_stored_is_left_out(found: Any) -> None:
    said = exif({DESCRIPTION: "boat\x07 " * 1000, ARTIST: "Doe " * 200})
    one = found(saved(drawn(), exif=said))
    assert words(one.caption).startswith("boat boat") and len(words(one.caption)) <= 2000
    assert not words(one.caption).endswith("bo") and len(one.credit) <= 300


def test_where_it_was_taken_is_never_asked(found: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    said = Image.Exif()
    said[DESCRIPTION] = "The boat"
    said[GPS] = {1: "N", 2: (12.0, 34.0, 56.0), 3: "E", 4: (65.0, 43.0, 21.0)}
    content = saved(drawn(), exif=said.tobytes())
    asked = []
    get_ifd = Image.Exif.get_ifd

    def seen(self: Image.Exif, tag: int) -> Any:
        asked.append(tag)
        return get_ifd(self, tag)

    monkeypatch.setattr(Image.Exif, "get_ifd", seen)
    assert "34" not in repr(found(content))
    assert GPS not in asked


@pytest.mark.parametrize("kind", ["JPEG", "PNG", "TIFF", "HEIF"])
def test_a_file_of_which_the_beginning_alone_is_right(kind: str, found: Any) -> None:
    with pytest.raises(PhotoError) as caught:
        found(saved(drawn(), kind)[:20])
    assert caught.value.code == "photo_damaged"


def test_one_with_too_many_pixels(found: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(reading, "MOST_PIXELS", 120 * 80)
    assert found(saved(drawn())).width == 120
    for width in (121, 1000):
        with pytest.raises(PhotoError) as caught:
            found(saved(drawn(width), "PNG"))
        assert caught.value.code == "photo_too_large"


def test_a_raw_file_that_looks_like_a_tiff(found: Any) -> None:
    """The first picture in it is a tiny one, which must not pass for the photo."""
    for tags in ({254: 1}, {50706: b"\1\4\0\0"}):
        with pytest.raises(PhotoError) as caught:
            found(saved(drawn(), "TIFF", tiffinfo=tags))
        assert caught.value.code == "photo_raw"


def test_the_original_is_not_opened_for_writing(tmp_path: Path) -> None:
    path = tmp_path / "one"
    path.write_bytes(saved(drawn(), "TIFF"))
    path.chmod(0o444)
    before = path.stat()
    read(path)
    assert path.stat().st_mtime_ns == before.st_mtime_ns
