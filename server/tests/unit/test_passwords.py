"""How a guest password is read, scrambled, and suggested."""

import hashlib
import re
import threading
import time
from typing import Any

import pytest

from clcbook.errors import ApiError
from clcbook.sharing import passwords
from clcbook.sharing.passwords import WORDS, normal, scramble, suggest

SALT = b"s" * 16


@pytest.mark.parametrize(
    "typed",
    [
        "stone river maple lamp",
        "Stone River Maple Lamp",
        "STONE-RIVER-MAPLE-LAMP",
        "  stone \t river\nmaple   lamp ",
        "stone\u2013river\u2014maple\u2011lamp",  # en dash, em dash, and one that keeps together
        "stone - river -- maple\u2212lamp-",
        "stone\u00a0river\u3000maple\u2009lamp",  # other spaces
        "stone\u200b river maple\ufeff lamp\u00ad",  # what nobody sees, from copying
        "\uff33tone river maple lamp",  # a wide letter
    ],
)
def test_how_it_is_typed_does_not_matter(typed: str) -> None:
    assert normal(typed) == "stone river maple lamp"


@pytest.mark.parametrize(
    ("one", "other"),
    [("Stra\u00dfe", "STRASSE"), ("caf\u00e9", "CAFE\u0301"), ("\u0130a", "i\u0307a")],
)
def test_letters_of_other_languages(one: str, other: str) -> None:
    assert normal(one) == normal(other)
    assert normal(normal(one)) == normal(one)


def test_words_do_matter() -> None:
    assert normal("stoneriver") != normal("stone river")
    assert normal("--- \u2014 ") == ""


def test_scrambling() -> None:
    known = scramble("stone river", SALT)
    assert len(known) == 32
    assert scramble("STONE\u2014River", SALT) == known
    assert scramble("stone rivers", SALT) != known
    assert scramble("stone river", b"t" * 16) != known
    assert len(scramble("\ud800", SALT)) == 32  # half a character is only wrong


def test_two_are_scrambled_at_once(monkeypatch: pytest.MonkeyPatch) -> None:
    """Each takes 16 MB, and anybody can ask for one."""
    lock, now, most = threading.Lock(), 0, 0

    def slow(*args: Any, **more: Any) -> bytes:
        nonlocal now, most
        with lock:
            now += 1
            most = max(most, now)
        time.sleep(0.05)
        with lock:
            now -= 1
        return b"x" * 32

    monkeypatch.setattr(hashlib, "scrypt", slow)
    threads = [threading.Thread(target=scramble, args=("stone", SALT)) for _ in range(6)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert most == 2


def test_who_waits_too_long_is_told_so(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(passwords, "MOST_SECONDS", 0.01)
    with passwords._scrambling, passwords._scrambling, pytest.raises(ApiError) as refused:
        scramble("stone", SALT)
    assert (refused.value.status, refused.value.code) == (503, "busy")
    assert len(scramble("stone", SALT)) == 32


def test_the_words() -> None:
    assert len(WORDS) == len(set(WORDS)) == 1024
    assert all(re.fullmatch(r"[a-z]{3,7}", word) for word in WORDS)
    assert list(WORDS) == sorted(WORDS)
    # Of each of these only one could be there, and neither is.
    alike = "see sea two too flour flower pear pair night knight sun son right write week weak"
    assert not set(alike.split()) & set(WORDS)


def test_a_suggestion() -> None:
    found = {suggest() for _ in range(50)}
    assert len(found) == 50
    for each in found:
        assert len(each.split(" ")) == 4
        assert set(each.split(" ")) <= set(WORDS)
        assert normal(each) == each
        assert len(each) >= 12
