"""The copies of a photo: upright, in true colors, and without anything of the original's data."""

import hashlib
import io
import json
import os
import struct
import subprocess
import sys
import zlib
from pathlib import Path
from typing import Any

import pytest
from PIL import Image, ImageCms

from clcbook.photos import files, making
from clcbook.photos.reading import PhotoError
from tests.photo_files import (
    ARTIST,
    BLUE,
    CORNERS,
    DESCRIPTION,
    GPS,
    GREEN,
    ORIENTATION,
    RED,
    drawn,
    exif,
    iptc,
    laid_down,
    saved,
    xmp,
)

ROOT = Path(making.__file__).parents[2]
Color = tuple[int, int, int]


@pytest.fixture
def made(tmp_path: Path) -> Any:
    """Writes the file, makes a copy, and opens that."""

    def made(content: bytes, longest: int = 60) -> Image.Image:
        source, target = tmp_path / "source", tmp_path / "made" / "photos" / "one.jpg"
        source.write_bytes(content)
        size = making.make(source, target, longest)
        assert [path.name for path in target.parent.iterdir()] == ["one.jpg"]
        assert source.read_bytes() == content
        image = Image.open(io.BytesIO(target.read_bytes()))
        assert image.format == "JPEG" and image.size == size
        return image

    return made


def near(image: Image.Image, x: float, y: float, color: Color | int, by: int = 14) -> None:
    """Whether it has about this color at a place that is given as parts of its width and height."""
    found = image.convert("RGB").getpixel((int(image.width * x), int(image.height * y)))
    assert isinstance(found, tuple)
    wanted = (color,) * 3 if isinstance(color, int) else color
    assert all(abs(a - b) <= by for a, b in zip(found, wanted, strict=True)), (found, wanted)


def is_upright(image: Image.Image, by: int = 14) -> None:
    for (x, y), color in zip(
        ((0.2, 0.2), (0.8, 0.2), (0.2, 0.8), (0.8, 0.8)), CORNERS, strict=True
    ):
        near(image, x, y, color, by)


@pytest.mark.parametrize("kind", ["JPEG", "PNG", "TIFF", "WEBP", "HEIF", "AVIF", "BMP"])
def test_every_kind(kind: str, made: Any) -> None:
    image = made(saved(drawn(), kind))
    assert image.size == (60, 40)
    is_upright(image, 25)


@pytest.mark.parametrize("kind", ["JPEG", "PNG", "WEBP", "HEIF", "TIFF"])
@pytest.mark.parametrize("orientation", range(1, 9))
def test_it_is_upright(kind: str, orientation: int, made: Any) -> None:
    down = laid_down(drawn(), orientation)
    told: dict[str, Any] = {"exif": exif({ORIENTATION: orientation})}
    if kind == "TIFF":
        told = {"tiffinfo": {ORIENTATION: orientation}}
    image = made(saved(down, kind, **told))
    assert image.size == (60, 40)
    is_upright(image, 25)


@pytest.mark.parametrize(("width", "height"), [(4000, 3000), (3000, 4000), (5000, 40), (7, 5000)])
@pytest.mark.parametrize("kind", ["JPEG", "PNG"])
def test_the_longer_side_and_nothing_is_made_larger(
    width: int, height: int, kind: str, made: Any
) -> None:
    content = saved(drawn(width, height), kind)
    image = made(content, 400)
    assert max(image.size) == 400 and min(image.size) == max(
        1, round(400 * min(width, height) / max(width, height))
    )
    assert made(content, 6000).size == (width, height)


def test_a_file_that_is_cmyk(made: Any) -> None:
    for kind in ("JPEG", "TIFF"):
        is_upright(made(saved(drawn().convert("CMYK"), kind)), 25)


def wide() -> bytes:
    """A profile whose red is another red: that of sRGB with red and blue changed over."""
    profile = bytearray(ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes())
    count = int.from_bytes(profile[128:132], "big")
    places = {bytes(profile[at : at + 4]): at + 4 for at in range(132, 132 + 12 * count, 12)}
    red, blue = places[b"rXYZ"], places[b"bXYZ"]
    profile[red : red + 8], profile[blue : blue + 8] = (
        profile[blue : blue + 8],
        profile[red : red + 8],
    )
    return bytes(profile)


@pytest.mark.parametrize("kind", ["JPEG", "PNG", "TIFF", "WEBP", "HEIF"])
def test_the_profile_inside_is_heeded_and_left_out(kind: str, made: Any) -> None:
    image = made(saved(drawn(), kind, icc_profile=wide()))
    near(image, 0.2, 0.2, RED[::-1], 25)
    near(image, 0.2, 0.8, BLUE[::-1], 25)
    assert "icc_profile" not in image.info


@pytest.mark.parametrize("profile", [b"no profile", wide()[:300]])
def test_a_profile_that_is_no_good_is_passed_over(profile: bytes, made: Any) -> None:
    is_upright(made(saved(drawn(), icc_profile=profile)))


def test_a_profile_of_another_kind_of_picture_is_passed_over(made: Any) -> None:
    near(made(saved(Image.new("L", (90, 90), 90), icc_profile=wide())), 0.5, 0.5, 90)
    is_upright(made(saved(drawn().convert("CMYK"), icc_profile=wide())), 25)


@pytest.mark.parametrize("kind", ["PNG", "TIFF"])
def test_sixteen_bits_of_gray(kind: str, made: Any) -> None:
    image = Image.new("I;16", (90, 60), 100 * 257)
    image.paste(200 * 257, (45, 0, 90, 60))
    copy = made(saved(image, kind))
    assert copy.mode == "L"
    near(copy, 0.2, 0.5, 100)
    near(copy, 0.8, 0.5, 200)


@pytest.mark.parametrize(("mode", "full"), [("I", 65535), ("F", 1.0), ("F", 255.0)])
def test_grays_of_scanners(mode: str, full: float, made: Any) -> None:
    image = Image.new(mode, (90, 60), full if mode == "F" else int(full))
    image.paste(0, (0, 0, 45, 60))
    copy = made(saved(image, "TIFF"))
    near(copy, 0.2, 0.5, 0)
    near(copy, 0.8, 0.5, 255)


def test_gray_and_two_colors_stay_gray(made: Any) -> None:
    for mode, kind in (("L", "JPEG"), ("L", "PNG"), ("1", "PNG"), ("1", "TIFF"), ("LA", "PNG")):
        image = drawn().convert(mode)
        assert made(saved(image, kind)).mode == "L"


def test_lab(made: Any) -> None:
    lab = ImageCms.profileToProfile(
        drawn(), ImageCms.createProfile("sRGB"), ImageCms.createProfile("LAB"), outputMode="LAB"
    )
    assert lab is not None
    is_upright(made(saved(lab, "TIFF")), 25)


def test_what_is_transparent_is_white(made: Any) -> None:
    clear = drawn().convert("RGBA")
    clear.paste((0, 0, 0, 0), (0, 0, 60, 40))
    for kind in ("PNG", "WEBP", "TIFF"):
        image = made(saved(clear, kind))
        near(image, 0.2, 0.2, 255)
        near(image, 0.8, 0.2, GREEN, 25)
    few = drawn().quantize(4)
    index = few.getpixel((0, 0))
    for kind in ("PNG", "GIF"):
        image = made(saved(few, kind, transparency=index))
        near(image, 0.2, 0.2, 255)
        near(image, 0.8, 0.2, GREEN, 25)
    image = made(saved(drawn(), "PNG", transparency=RED))
    near(image, 0.2, 0.2, 255)


def test_the_first_picture_of_a_gif_that_moves(made: Any) -> None:
    others = [Image.new("RGB", (120, 80), color) for color in (BLUE, GREEN)]
    is_upright(made(saved(drawn(), "GIF", save_all=True, append_images=others)), 25)


def test_nothing_of_the_original_goes_along(made: Any, tmp_path: Path) -> None:
    secret = "Secret words"
    said = Image.Exif()
    said[DESCRIPTION], said[ARTIST] = secret, secret
    said[GPS] = {1: "N", 2: (12.0, 34.0, 56.0)}
    content = saved(
        drawn(),
        exif=said.tobytes(),
        xmp=xmp(f"<dc:description>{secret}</dc:description>"),
        extra=iptc({120: secret.encode()}),
        comment=secret,
        icc_profile=wide(),
        dpi=(300, 300),
    )
    image = made(content)
    assert image.info.keys() <= {
        "jfif",
        "jfif_version",
        "jfif_unit",
        "jfif_density",
        "progressive",
        "progression",
    }
    assert not image.getexif()
    assert secret.encode() not in (tmp_path / "made/photos/one.jpg").read_bytes()


@pytest.mark.parametrize("kind", ["JPEG", "PNG", "TIFF"])
def test_a_damaged_file_leaves_nothing(kind: str, tmp_path: Path) -> None:
    source, target = tmp_path / "source", tmp_path / "made" / "one.jpg"
    whole = saved(Image.effect_noise((300, 300), 50), kind)
    source.write_bytes(whole[: len(whole) // 2])
    with pytest.raises(PhotoError, match="photo_damaged"):
        making.make(source, target, 60)
    assert not target.exists() and not list(tmp_path.glob("made/*"))


@pytest.mark.parametrize("is_progressive", [False, True])
@pytest.mark.parametrize("missing", [1, 2, 3, 20, 100])
def test_a_jpeg_that_lacks_only_its_last_bytes_is_shown(
    is_progressive: bool, missing: int, made: Any
) -> None:
    for picture in (drawn(900, 600), Image.effect_noise((900, 600), 60).convert("RGB")):
        whole = saved(picture, progressive=is_progressive)
        image = made(whole[:-missing], 600)
        assert image.size == (600, 400)
        for y in (0.1, 0.9):
            wanted = made(whole, 600).getpixel((60, int(400 * y)))
            near(image, 0.1, y, wanted, 12)


@pytest.mark.parametrize("is_progressive", [False, True])
@pytest.mark.parametrize("part", [0.1, 0.3, 0.5, 0.8])
def test_one_that_is_cut_in_the_middle_is_damaged(
    is_progressive: bool, part: float, made: Any
) -> None:
    whole = saved(drawn(900, 600), progressive=is_progressive, exif=exif({ARTIST: "Ann"}))
    with pytest.raises(PhotoError, match="photo_damaged"):
        made(whole[: int(len(whole) * part)])


def png_with(
    rows: int, *, of: int = 100, mode: str = "RGB", interlaced: bool = False, cuts: int = 1
) -> bytes:
    """One that says it has more rows than there are, and is closed as it should be."""
    kinds = {"L": (0, 8, 1), "RGB": (2, 8, 3), "P": (3, 4, 1), "RGBA": (6, 16, 4)}
    color, depth, samples = kinds[mode]
    width = 75
    sizes = [(width, rows)]
    if interlaced:
        steps = [(0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4), (0, 2, 2, 4)]
        steps += [(1, 0, 2, 2), (0, 1, 1, 2)]
        sizes = [(len(range(x, width, w)), len(range(y, rows, h))) for x, y, w, h in steps]
    lines = b"".join(
        (b"\0" + bytes([0x55]) * ((across * depth * samples + 7) // 8)) * down
        for across, down in sizes
    )
    packed = zlib.compress(lines)
    head = struct.pack(">IIBBBBB", width, of, depth, color, 0, 0, interlaced)
    size = -(-len(packed) // cuts)
    data = [(b"IDAT", packed[at : at + size]) for at in range(0, len(packed), size)]
    palette = [(b"PLTE", bytes(range(48)))] if mode == "P" else []
    parts = [(b"IHDR", head), *palette, *data, (b"IEND", b"")]
    return b"\x89PNG\r\n\x1a\n" + b"".join(
        struct.pack(">I", len(part)) + kind + part + struct.pack(">I", zlib.crc32(kind + part))
        for kind, part in parts
    )


@pytest.mark.parametrize("mode", ["L", "RGB", "P", "RGBA"])
def test_a_png_that_has_too_few_rows_is_damaged(mode: str, made: Any, tmp_path: Path) -> None:
    for interlaced in (False, True):
        assert made(png_with(100, mode=mode, interlaced=interlaced, cuts=5)).size == (45, 60)
    assert made(png_with(99, mode=mode)).size == (45, 60)  # nobody would see that
    for rows in (0, 1, 50, 96):
        source = tmp_path / "short"
        source.write_bytes(png_with(rows, mode=mode, cuts=2))
        with pytest.raises(PhotoError, match="photo_damaged"):
            making.make(source, tmp_path / "no.jpg", 60)
        assert not (tmp_path / "no.jpg").exists()


@pytest.mark.parametrize("kind", ["PNG", "GIF", "TIFF", "WEBP", "HEIF", "AVIF", "BMP"])
@pytest.mark.parametrize("bytes_there", [300, 0.5, 0.9])
def test_any_other_kind_that_is_cut_off_is_damaged(
    kind: str, bytes_there: float, tmp_path: Path
) -> None:
    noise = Image.effect_noise((300, 200), 90).convert("RGB")
    content = saved(noise, kind)
    end = int(bytes_there if bytes_there > 1 else len(content) * bytes_there)
    source = tmp_path / "short"
    source.write_bytes(content[:end])
    with pytest.raises(PhotoError, match="photo_damaged"):
        making.make(source, tmp_path / "no.jpg", 60)


def test_a_copy_that_is_there_already_is_replaced_whole(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    source, target = tmp_path / "source", tmp_path / "one.jpg"
    source.write_bytes(saved(drawn()))
    target.write_bytes(b"an older one")

    def full(*_: Any, **__: Any) -> None:
        raise OSError(28, "full")

    with monkeypatch.context() as patch:
        patch.setattr(Image.Image, "save", full)
        with pytest.raises(OSError, match="full"):
            making.make(source, target, 60)
        assert target.read_bytes() == b"an older one"
    making.make(source, target, 60)
    assert Image.open(io.BytesIO(target.read_bytes())).size == (60, 40)
    assert {path.name for path in tmp_path.iterdir()} == {"source", "one.jpg"}


def test_two_that_make_the_same_copy_do_not_write_into_one_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    source, target = tmp_path / "source", tmp_path / "one.jpg"
    source.write_bytes(saved(drawn()))
    other = target.with_name("one.jpg.1.part")
    other.write_bytes(b"what another process is writing")
    making.make(source, target, 60)
    assert other.read_bytes() == b"what another process is writing"
    assert files.part_of(target, os.getpid()) != files.part_of(target, 1) == other


def test_one_for_print_is_as_sharp_as_it_is_and_no_sharper(tmp_path: Path) -> None:
    source = tmp_path / "source"
    source.write_bytes(saved(drawn(900, 600), "PNG", icc_profile=wide()))
    for longest, size in ((300, (300, 200)), (5000, (900, 600))):
        path = making.printable(source, tmp_path / "print", longest)
        assert path.suffix == ".jpg"
        image = Image.open(io.BytesIO(path.read_bytes()))
        assert image.size == size and "icc_profile" not in image.info
        near(image, 0.2, 0.2, RED[::-1], 5)


# --- in a process of its own


def run(*args: object) -> Any:
    out = Path(str(args[-1]))
    command = [sys.executable, "-m", "clcbook.photos.making", *map(str, args)]
    done = subprocess.run(command, capture_output=True, cwd=ROOT)
    assert (done.returncode, done.stdout) == (0, b""), done.stderr[-500:]
    return json.loads(out.read_text())


def test_the_process_says_what_it_found_and_makes_both(tmp_path: Path) -> None:
    source, small, large = tmp_path / "source", tmp_path / "m/small.jpg", tmp_path / "m/large.jpg"
    said = exif({ORIENTATION: 6, DESCRIPTION: "The boat"}, "1987:06:14 00:00:00")
    source.write_bytes(saved(laid_down(drawn(3000, 2000), 6), exif=said))
    assert run(source, small, large, tmp_path / "out") == {
        "width": 3000,
        "height": 2000,
        "caption": [{"type": "text", "text": "The boat"}],
        "credit": "",
        "taken": {"date-parts": [[1987, 6, 14]]},
    }
    for path, size in ((small, (400, 267)), (large, (1600, 1067))):
        image = Image.open(io.BytesIO(path.read_bytes()))
        assert image.size == size
        is_upright(image)


def test_the_process_says_why_it_cannot(tmp_path: Path) -> None:
    source = tmp_path / "source"
    rest = (tmp_path / "small.jpg", tmp_path / "large.jpg", tmp_path / "out")
    assert run(source, *rest) == {"problem": "photo_unreadable", "why": "FileNotFoundError"}
    source.write_bytes(saved(drawn(900, 900))[:5000])
    answer = run(source, *rest)
    assert answer["problem"] == "photo_damaged"
    # The same under the name of a whole file: then the drive has lost the rest, or it is not
    # brought back yet.
    kept = tmp_path / f"{'ab' * 32}.jpg"
    kept.write_bytes(source.read_bytes())
    assert run(kept, *rest) == {"problem": "photo_unreadable", "why": "not what was sent"}
    kept = kept.rename(tmp_path / f"{hashlib.sha256(kept.read_bytes()).hexdigest()}.jpg")
    assert run(kept, *rest)["problem"] == "photo_damaged"
    kept.unlink()
    # A thin one, of few bytes, that would unfold to more pixels than are allowed.
    source.write_bytes(saved(Image.new("1", (100_001, 2_000)), "PNG"))
    assert run(source, *rest)["problem"] == "photo_too_large"
    assert not list(tmp_path.glob("*.jpg"))


def test_words_without_end_are_no_reason_to_refuse_the_picture(tmp_path: Path) -> None:
    source = tmp_path / "source"
    words = b"boat " * 20_000_000
    source.write_bytes(saved(drawn(), "TIFF", tiffinfo={DESCRIPTION: words}))
    answer = run(source, tmp_path / "small.jpg", tmp_path / "large.jpg", tmp_path / "out")
    assert answer["width"] == 120
    caption = answer["caption"][0]["text"]
    assert 1900 < len(caption) <= 2000 and set(caption.split()) == {"boat"}


@pytest.mark.parametrize("mode", ["RGBA", "P", "CMYK"])
def test_the_largest_that_is_taken_needs_about_a_gigabyte(mode: str, tmp_path: Path) -> None:
    """With what the process itself needs. More is refused by the limit that it sets itself."""
    source = tmp_path / "source"
    kind = "TIFF" if mode == "CMYK" else "PNG"
    options = {"compression": "tiff_lzw"} if kind == "TIFF" else {"compress_level": 1}
    source.write_bytes(saved(Image.new(mode, (16_000, 12_500)), kind, **options))
    code = (
        "import sys; from clcbook.photos.making import main; main(*sys.argv[1:]);"
        "print(open('/proc/self/status').read())"
    )
    places = [tmp_path / name for name in ("small.jpg", "large.jpg", "out")]
    done = subprocess.run(
        [sys.executable, "-c", code, source, *places], cwd=ROOT, capture_output=True, text=True
    )
    assert json.loads(places[2].read_text()).get("width") == 16_000, done.stderr[-500:]
    most = next(line.split()[1] for line in done.stdout.splitlines() if "VmHWM" in line)
    assert int(most) < 1_050_000  # in kilobytes


def test_the_server_itself_never_loads_what_decodes_pictures() -> None:
    code = "import sys, clcbook.app, clcbook.exports.worker; sys.exit('PIL' in sys.modules)"
    assert subprocess.run([sys.executable, "-c", code], cwd=ROOT).returncode == 0
