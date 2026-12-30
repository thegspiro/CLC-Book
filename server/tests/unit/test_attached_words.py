"""What a file is, transcripts, and how words are compared."""

import time

import pytest

from clcbook.attached import kinds
from clcbook.attached.folding import seek, sought
from clcbook.attached.transcripts import Line, read, written
from clcbook.attached.words import ReadingError, clean, decoded

SRT = """1
00:00:01,000 --> 00:00:03,500
We met in the <i>old</i> hall
on Sunday.

2
00:00:03,500 --> 00:00:06,000
Zoë brought the chairs.
"""


@pytest.mark.parametrize(
    ("first", "extension"),
    [
        (b"%PDF-1.7\n", "pdf"),
        (b"\r\n%PDF-1.4", "pdf"),
        (b"PK\x03\x04rest", "docx"),
        (b"Plain words\r\n\ton a line\x0c", "txt"),
        ("\ufeffWords".encode("utf-16-le"), "txt"),
        ("Café".encode("cp1252"), "txt"),
        (b"\xff\xd8\xff\xe0\x00\x10JFIF", None),
        (rb"{\rtf1\ansi Words}", None),
        (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1", None),
        (b"", None),
    ],
)
def test_a_text_is_known_by_what_is_in_it(first: bytes, extension: str | None) -> None:
    assert kinds.of_text(first) == extension


@pytest.mark.parametrize(
    ("first", "extension"),
    [
        (b"ID3\x04\x00", "mp3"),
        (b"\xff\xfb\x90\x64", "mp3"),
        (b"\xff\xf3\x40\xc4", "mp3"),
        (b"RIFF\x24\x00\x00\x00WAVEfmt ", "wav"),
        (b"RIFF\x24\x00\x00\x00AVI LIST", None),
        (b"fLaC\x00", "flac"),
        (b"OggS\x00", "ogg"),
        (b"\x00\x00\x00\x20ftypM4A ", "m4a"),
        (b"\xff\xf1\x50\x80", None),  # AAC with no box around it, which not every browser plays
        (b"\xff\xfe\x00\x00", None),
        (b"words", None),
        (b"", None),
    ],
)
def test_a_recording_is_known_by_what_is_in_it(first: bytes, extension: str | None) -> None:
    assert kinds.of_recording(first) == extension


@pytest.mark.parametrize(
    ("first", "extension"),
    [
        (SRT.encode(), "srt"),
        (SRT.encode("utf-16"), "srt"),
        (b"WEBVTT\n\n00:01.000 --> 00:02.000\nHello", "vtt"),
        ("\ufeffWEBVTT - a title\n".encode(), "vtt"),
        (b"WEBVTTX", None),
        (b"Only words, with no times", None),
        (b"ID3\x04\x00", None),
    ],
)
def test_a_transcript_is_known_by_what_is_in_it(first: bytes, extension: str | None) -> None:
    assert kinds.of_transcript(first) == extension


def test_every_kind_can_be_served() -> None:
    assert set(kinds.MEDIA_TYPES) >= kinds.SHOWN


LINES = [
    Line(1000, 3500, "We met in the old hall on Sunday."),
    Line(3500, 6000, "Zoë brought the chairs."),
]


@pytest.mark.parametrize(
    "data",
    [
        SRT.encode(),
        SRT.replace("\n", "\r\n").encode("utf-8-sig"),
        SRT.replace("\n", "\r").encode("utf-16"),
        SRT.encode("cp1252"),
        SRT.replace(",", ".").replace("00:00:0", "0:0").encode(),
        SRT.replace("1\n00:00:01", "00:00:01").encode(),
        # Without the empty line between the two, and with none at the end.
        SRT.replace("\n\n", "\n").strip().encode(),
    ],
)
def test_srt_as_programs_write_it(data: bytes) -> None:
    assert read(data) == LINES


def test_webvtt_with_all_that_it_can_have() -> None:
    data = """WEBVTT Kind: captions
STYLE
::cue { color: red }

NOTE made up

intro
01:05.250 --> 01:07.000 align:start position:0%
<v.loud Ann Doe>Rivers &amp; <00:01:06.000><c>hills</c></v>

1:00:00.000 --> 1:00:01.5
- 1987
"""
    assert read(data.encode()) == [
        Line(65_250, 67_000, "Ann Doe: Rivers & hills"),
        Line(3_600_000, 3_601_500, "- 1987"),
    ]


def test_a_year_at_the_end_of_a_line_of_webvtt_stays() -> None:
    data = (
        b"WEBVTT\n\n00:01.000 --> 00:02.000\nThey came in\n1951\n\n2\n00:02.000 --> 00:03.000\nYes"
    )
    assert [line.words for line in read(data)] == ["They came in 1951", "Yes"]


def test_a_line_that_is_only_a_number_stays() -> None:
    data = b"1\n00:00:01,000 --> 00:00:02,000\n1987\n\n2\n00:00:02,000 --> 00:00:03,000\nYes\n"
    assert [line.words for line in read(data)] == ["1987", "Yes"]


def test_lines_come_in_the_order_of_their_times_and_never_end_before_they_begin() -> None:
    later, sooner = b"00:05.000 --> 00:04.000\nLater", b"00:01.000 --> 00:02.000\nSooner"
    data = b"\n\n".join([later, sooner, b"00:09.000 --> 00:10.000\n\n"])
    assert read(data) == [Line(1000, 2000, "Sooner"), Line(5000, 5000, "Later")]


def test_srt_keeps_words_after_an_empty_line() -> None:
    data = SRT.replace("hall\n", "hall\n \n\n").encode()
    assert read(data) == LINES
    # One without numbers, where what looks like one is what somebody said.
    unnumbered = b"00:01.000 --> 00:02.000\n1987\n\n00:03.000 --> 00:04.000\nYes\n"
    assert [line.words for line in read(unnumbered)] == ["1987", "Yes"]


@pytest.mark.parametrize(
    "words",
    ["<v" + " " * 300_000, "<v " * 100_000, "<v." * 100_000, "<i" * 150_000, "{\\" * 150_000],
)
def test_no_signs_in_a_row_take_long(words: str) -> None:
    """A transcript is read while somebody waits, and the whole site with them."""
    started = time.monotonic()
    read(f"00:01.000 --> 00:02.000\n{words}\nEnd".encode())
    assert time.monotonic() - started < 2


@pytest.mark.parametrize(
    "data",
    [
        b"",
        b"Only words",
        b"00:01.000 --> 00:02.000\n<i></i>\n",
        b"999:00:00,000 --> 999:00:01,000\nLater than the database can say\n",
    ],
)
def test_what_is_no_transcript_is_refused(data: bytes) -> None:
    with pytest.raises(ReadingError) as refused:
        read(data)
    assert refused.value.code == "not_transcript"


def test_a_transcript_that_was_written_reads_the_same() -> None:
    lines = [*LINES, Line(3_600_000, 3_601_001, "Rivers & <hills> --> here")]
    assert read(written(lines).encode()) == lines


def test_words_of_files_can_be_kept() -> None:
    assert decoded("\ufeffZoë".encode("utf-16-be")) == "Zoë"
    assert decoded("Zoë".encode("cp1252")) == "Zoë"
    assert clean("  a\0b\ud800 \r\n\r\nc\td\x0c\n ") == "ab\n\nc\td"


@pytest.mark.parametrize(
    ("words", "folded"),
    [
        ("The Café\u2019s  “Hall”", 'the cafe\'s "hall"'),
        ("the congre-\ngation met", "the congregation met"),
        ("the congre- \n  gation", "the congregation"),
        ("Šimek-\nRoe", "simek-roe"),
        ("1987-\n1990", "1987-1990"),
        ("Roe-\nȘerban", "roe-serban"),
        ("a word -\nand more", "a word - and more"),
        ("one\n\n  two", "one two"),
        ("Straße", "strasse"),
        ("soft\u00adly", "softly"),
        ("   ", ""),
    ],
)
def test_how_words_are_compared(words: str, folded: str) -> None:
    found, places = seek(words)
    assert found == sought(words)
    assert len(found) == len(places)
    assert places == sorted(places)
    assert found == folded


def test_each_letter_knows_where_it_came_from() -> None:
    words = "The congre-\n gation of Zoë"
    found, places = seek(words)
    at = found.index("congregation")
    assert words[places[at] : places[at + 11] + 1] == "congre-\n gation"
    assert words[places[found.index("zoe")] :] == "Zoë"
