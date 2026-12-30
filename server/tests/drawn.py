"""Pictures that the tests draw themselves. No photo of anybody is among them."""

import random
from pathlib import Path

from PIL import Image, ImageDraw


def house(width: int, height: int, *, gray: bool = False, seed: int = 0) -> Image.Image:
    """A house on a hill, with a red corner at the top left and a blue one at the bottom right, so
    that one can see whether it is upright and whole."""
    its = random.Random(seed)
    picture = Image.linear_gradient("L").resize((width, height)).convert("RGB")
    picture = Image.blend(picture, Image.new("RGB", (width, height), (150, 190, 230)), 0.6)
    draw = ImageDraw.Draw(picture)
    unit = min(width, height) / 20
    ground = height * 0.75
    draw.ellipse((-width * 0.3, ground - unit, width * 1.3, height * 1.6), fill=(90, 130, 70))
    left = width / 2 - 4 * unit + its.uniform(-unit, unit)
    draw.rectangle((left, ground - 6 * unit, left + 8 * unit, ground + unit), fill=(170, 120, 80))
    roof = [
        (left - unit, ground - 6 * unit),
        (left + 4 * unit, ground - 10 * unit),
        (left + 9 * unit, ground - 6 * unit),
    ]
    draw.polygon(roof, fill=(110, 50, 40))
    draw.rectangle((left + 3 * unit, ground - 3 * unit, left + 5 * unit, ground + unit), fill=40)
    draw.rectangle((0, 0, 2 * unit, 2 * unit), fill=(220, 20, 20))
    draw.rectangle((width - 2 * unit, height - 2 * unit, width, height), fill=(20, 20, 220))
    return picture.convert("L") if gray else picture


def jpeg(path: Path, width: int, height: int, *, gray: bool = False, seed: int = 0) -> Path:
    house(width, height, gray=gray, seed=seed).save(path, "JPEG", quality=85)
    return path


def grainy(path: Path, width: int, height: int, *, seed: int = 0) -> Path:
    """As large a file as that of a real photo, which a drawing is not."""
    small = (width // 5, height // 5)
    noise = Image.frombytes("RGB", small, random.Random(seed).randbytes(small[0] * small[1] * 3))
    noise.resize((width, height), Image.Resampling.BICUBIC).save(path, "JPEG", quality=85)
    return path
