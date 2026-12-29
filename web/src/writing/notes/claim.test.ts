import { expect, test } from "vitest";
import { schema } from "../schema";
import { block, footnote, line, needed, said, words } from "../sampleText";
import { claimAt } from "./claim";
import { allNotes } from "./numbers";

/** The claim of the last note in a paragraph of these. */
const claim = (...content: object[]) => {
  const doc = schema.nodeFromJSON(block("doc", line(words("Before.")), line(...content)));
  return claimAt(doc, allNotes(doc).at(-1)?.pos ?? 0);
};
const here = needed("a");

// As the server has it for the list of claims.
test.each([
  ["Nobody came. It was cold.", "It was cold."],
  ["Nobody came. It was cold", "It was cold"],
  ["It was “cold.” Dr. Moe left", "Dr. Moe left"],
  ["It was ca. 1900 or so", "It was ca. 1900 or so"],
  ["Who came? everyone did", "Who came? everyone did"],
  [
    `${"One two three four. ".repeat(3)}${"word ".repeat(40)}end`,
    `${"word ".repeat(40)}end`.slice(-80),
  ],
])("the end of the sentence before the place: %s", (before, is) => {
  expect(claim(words(before), here)).toBe(is.trim());
});

test("what stands between is no word, and the words after it do where none are before", () => {
  const note = footnote("b", said(words("Not this")));
  expect(claim(words("So he "), note, words("said"), here)).toBe("So he said");
  expect(claim(here, words(" It was cold."))).toBe("It was cold.");
  expect(claim(here)).toBe("");
});
