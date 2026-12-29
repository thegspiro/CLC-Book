"""The looks, their fonts, and the folder of the templates."""

from decimal import Decimal
from pathlib import Path

import pytest
from fontTools.ttLib import TTFont

from clcbook.exports import looks
from clcbook.exports.looks import DEFAULT_LOOK, DEFAULT_PAGE_SIZE, LOOKS, PAGE_SIZES, typeset_dir

FAMILIES = {
    "open": {"Literata"},
    "old_style": {"EB Garamond"},
    "modern": {"Source Serif 4", "Source Sans 3"},
}


def test_the_names_that_are_stored() -> None:
    assert list(LOOKS) == ["open", "old_style", "modern"]
    assert all(name == look.name for name, look in LOOKS.items())
    assert DEFAULT_LOOK == "open"
    assert DEFAULT_PAGE_SIZE == "6x9"
    assert dict(PAGE_SIZES) == {
        "6x9": (Decimal(6), Decimal(9)),
        "5.5x8.5": (Decimal("5.5"), Decimal("8.5")),
        "7x10": (Decimal(7), Decimal(10)),
    }


@pytest.mark.parametrize("name", LOOKS)
def test_the_fonts_of_a_look_are_there_with_their_license(name: str) -> None:
    families = set()
    for path in LOOKS[name].fonts:
        with TTFont(path) as font:
            names = font["name"]
            families.add(names.getDebugName(16) or names.getDebugName(1))
        assert list(path.parent.glob("OFL.txt")) + list(path.parent.glob("LICENSE_FONT"))
    assert families == FAMILIES[name]


def test_every_font_that_is_kept_belongs_to_a_look() -> None:
    kept = set((typeset_dir() / "fonts").rglob("*.ttf"))
    assert kept == {path for look in LOOKS.values() for path in look.fonts}


@pytest.mark.parametrize("package", ["app/clcbook", "repository/server/clcbook"])
def test_the_templates_are_found_in_the_image_and_in_the_repository(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, package: str
) -> None:
    (tmp_path / package.split("/")[0] / "typeset").mkdir(parents=True)
    monkeypatch.setattr(looks, "__file__", str(tmp_path / package / "exports" / "looks.py"))
    assert typeset_dir() == tmp_path / package.split("/")[0] / "typeset"


def test_templates_that_are_nowhere_are_named(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(looks, "__file__", str(tmp_path / "a/server/clcbook/exports/looks.py"))
    with pytest.raises(FileNotFoundError, match="typeset"):
        typeset_dir()
