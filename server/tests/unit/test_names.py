"""Names said and listed, by the cases that the browser is held to as well."""

import json
from pathlib import Path

import pytest

from clcbook.subjects.names import spoken, turned

CASES = json.loads(
    (Path(__file__).parents[3] / "shared" / "subjects" / "name-cases.json").read_text("utf-8")
)


@pytest.mark.parametrize("case", CASES, ids=[case["name"] or "none" for case in CASES])
def test_a_name_is_turned_as_the_browser_turns_it(case: dict[str, str]) -> None:
    assert (spoken(case["name"]), turned(case["name"])) == (case["spoken"], case["turned"])
