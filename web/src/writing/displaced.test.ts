import { expect, test } from "vitest";
import { displaced } from "./displaced";
import { piece, sample, section, topic } from "./sample";
import { block, heading, line, words } from "./sampleText";

const p = (text: string) => line(words(text));
const both = block(
  "doc",
  heading(1, "The first gathering", "thefirstgath"),
  p("One."),
  heading(1, "The roof", "theroof00000"),
  p("Two."),
  heading(2, "The slates", "theslates000"),
  p("Three."),
);
const one = block("doc", heading(1, "The first gathering", "thefirstgath"), p("One."));

test("a section that is in another chapter by now would be in the book twice", () => {
  expect(displaced(11, both, one, sample())).toEqual({
    twice: [{ title: "The roof", where: "3. The new building", sure: true }],
    gone: [],
  });
  // It is here too already, so a restore changes nothing about that.
  expect(displaced(11, both, both, sample())).toEqual({ twice: [], gone: [] });
});

test("one that became a chapter of its own is known only by its title, which is not sure", () => {
  const book = sample();
  book.loose.push(piece(31, "Cut", []));
  const cut = block("doc", heading(1, "Cut", "cut000000000"), p("x"));
  expect(displaced(11, cut, one, book).twice).toEqual([
    { title: "Cut", where: "Cut", sure: false },
  ]);
});

test("a section that is only in the text now would leave the book, and is named without its topics", () => {
  const book = sample();
  // The section is in another chapter too, but not its topic.
  expect(displaced(12, one, both, book).gone).toEqual(["The slates"]);
  expect(displaced(13, one, both, book)).toEqual({ twice: [], gone: ["The roof"] });
  book.loose.push(piece(31, "Copies", [section("The roof", 1, [topic("The slates", 1)])]));
  expect(displaced(13, one, both, book).gone).toEqual([]);
});

test("a topic alone, and a title without words, are told of too", () => {
  const old = block("doc", heading(1, "A", "aaaaaaaaaaaa"), p("x"));
  const now = block(
    "doc",
    heading(1, "A", "aaaaaaaaaaaa"),
    p("x"),
    heading(2, "", "bbbbbbbbbbbb"),
    p("y"),
  );
  expect(displaced(11, old, now, sample()).gone).toEqual(["Untitled"]);
});
