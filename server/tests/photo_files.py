"""Pictures that the tests draw, as files of every kind that a photo comes in."""

import io
from typing import Any

import pillow_heif
from PIL import Image

pillow_heif.register_heif_opener()

RED, GREEN, BLUE, YELLOW = (220, 30, 30), (30, 160, 60), (30, 60, 200), (240, 210, 40)
CORNERS = (RED, GREEN, BLUE, YELLOW)  # at the top left, top right, bottom left, bottom right
ORIENTATION, DESCRIPTION, ARTIST, COPYRIGHT = 274, 270, 315, 33432
EXIF, GPS, TAKEN, DIGITIZED = 34665, 34853, 36867, 36868
# What has to be done to an upright picture so that this orientation makes it upright again.
_LAID_DOWN = {
    2: Image.Transpose.FLIP_LEFT_RIGHT,
    3: Image.Transpose.ROTATE_180,
    4: Image.Transpose.FLIP_TOP_BOTTOM,
    5: Image.Transpose.TRANSPOSE,
    6: Image.Transpose.ROTATE_90,
    7: Image.Transpose.TRANSVERSE,
    8: Image.Transpose.ROTATE_270,
}


def drawn(width: int = 120, height: int = 80) -> Image.Image:
    """Four fields of color, so that it can be told which way up it is."""
    image = Image.new("RGB", (width, height), RED)
    image.paste(GREEN, (width // 2, 0, width, height // 2))
    image.paste(BLUE, (0, height // 2, width // 2, height))
    image.paste(YELLOW, (width // 2, height // 2, width, height))
    return image


def laid_down(image: Image.Image, orientation: int) -> Image.Image:
    turn = _LAID_DOWN.get(orientation)
    return image if turn is None else image.transpose(turn)


def saved(image: Image.Image, kind: str = "JPEG", **options: Any) -> bytes:
    if kind == "JPEG":
        options = {"quality": 95, "subsampling": 0} | options
    file = io.BytesIO()
    image.save(file, kind, **options)
    return file.getvalue()


def exif(values: dict[int, Any], taken: str | None = None, **more: str) -> bytes:
    found = Image.Exif()
    for tag, value in values.items():
        found[tag] = value
    if taken is not None:
        found.get_ifd(EXIF)[TAKEN] = taken
    if "digitized" in more:
        found.get_ifd(EXIF)[DIGITIZED] = more["digitized"]
    return found.tobytes()


def iptc(values: dict[int, bytes], *, is_utf8: bool = True) -> bytes:
    """As Photoshop puts it into a JPEG: for JpegImagePlugin's `extra`."""
    fields = {(2, number): value for number, value in values.items()}
    if is_utf8:
        fields = {(1, 90): b"\x1b%G"} | fields
    block = b"".join(
        bytes([0x1C, *place]) + len(value).to_bytes(2, "big") + value
        for place, value in fields.items()
    )
    resource = (
        b"8BIM\x04\x04\0\0" + len(block).to_bytes(4, "big") + block + b"\0" * (len(block) % 2)
    )
    content = b"Photoshop 3.0\0" + resource
    return b"\xff\xed" + (len(content) + 2).to_bytes(2, "big") + content


def xmp(inside: str, attributes: str = "") -> bytes:
    return f"""<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF
 xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about=""
 xmlns:dc="http://purl.org/dc/elements/1.1/"
 xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/"
 xmlns:exif="http://ns.adobe.com/exif/1.0/" {attributes}>{inside}</rdf:Description></rdf:RDF>
</x:xmpmeta><?xpacket end="w"?>""".encode()
