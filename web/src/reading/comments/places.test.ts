import { afterEach, expect, test } from "vitest";
import cases from "../../../../shared/reading/places.json";
import type { Block } from "../types";
import { extent, find, plain, wordsIn } from "./places";

test.each(cases.plain)("the text of $name", ({ blocks, text }) => {
  expect(plain(blocks as Block[])).toBe(text);
});

test.each(cases.find)("the place: $name", (one) => {
  expect(find(one.text, one)).toBe(one.found);
});

test("in a long text the words are found at once", () => {
  const text = "so it was, and so it is. ".repeat(8000);
  const start = performance.now();
  expect(find(text, { words: "so", before: "and ", after: " it is", place: 100_015 })).toBe(
    100_015,
  );
  expect(performance.now() - start).toBeLessThan(1000);
});

test("how far words go where the white space is another", () => {
  expect(extent("It rained.", "It rained", 0)).toBe(9);
  expect(extent("So it\n\n rained.", "it rained", 3)).toBe(14);
  expect(extent("So it rained.", "it \n rained", 3)).toBe(12);
  expect(extent("So it rained.", "it rained", 2)).toBeNull();
  expect(extent("So it", "it rained", 3)).toBeNull();
});

// --- what is selected

const line = '<p>One <b>two</b><a href="#n">1</a> three.</p>';
const page = `<h1>Title</h1><div id="text">${line}<blockquote><p>Four<br>five 🌧</p></blockquote><hr><ul><li><p>Six.</p></li></ul><section class="reader-notes"><h2>Footnotes</h2><ol><li><span>As they said.</span></li></ol></section></div><p>After</p>`;
const TEXT = "One two three.\nFour\nfive 🌧\nSix.";

afterEach(() => {
  document.body.innerHTML = "";
});

function show(html = page): HTMLElement {
  document.body.innerHTML = html;
  const root = document.getElementById("text");
  if (root === null) throw new Error("no text");
  return root;
}

/** The text node with these words. */
function said(words: string): Text {
  const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (nodes.nextNode()) {
    const node = nodes.currentNode as Text;
    if (node.data.includes(words)) return node;
  }
  throw new Error(`no ${words}`);
}

function select(from: [Node, number], to: [Node, number]): Range {
  const range = document.createRange();
  range.setStart(...from);
  range.setEnd(...to);
  return range;
}
const whole = (node: Node) => {
  const range = document.createRange();
  range.selectNodeContents(node);
  return range;
};

test("words in one line, with what stands on each side", () => {
  const found = wordsIn(show(), select([said("One "), 1], [said("One "), 3]), TEXT);
  expect(found).toEqual({
    words: "ne",
    before: "O",
    after: " two three.\nFour\nfive 🌧\nSix.",
    place: 1,
  });
});

test("the number of a footnote is no part of the words", () => {
  const root = show();
  const over = wordsIn(root, select([said("two"), 0], [said(" three."), 6]), TEXT);
  expect(over).toMatchObject({ words: "two three", place: 4 });
  expect(wordsIn(root, whole(said("1")), TEXT)).toBeNull();
  expect(wordsIn(root, select([said("1"), 0], [said(" three."), 3]), TEXT)).toMatchObject({
    words: "th",
  });
});

test("over several lines, and after an emoji", () => {
  const root = show();
  expect(wordsIn(root, select([said("three"), 1], [said("five"), 4]), TEXT)).toMatchObject({
    words: "three.\nFour\nfive",
    place: 8,
  });
  const six = wordsIn(root, whole(said("Six")), TEXT);
  expect(six).toMatchObject({ words: "Six.", place: TEXT.indexOf("Six") });
});

test("what is outside the text is cut off", () => {
  const root = show();
  expect(wordsIn(root, whole(document.body), TEXT)).toEqual({
    ...{ words: TEXT, before: "", after: "", place: 0 },
  });
  expect(wordsIn(root, select([said("Six"), 0], [said("After"), 3]), TEXT)).toMatchObject({
    words: "Six.",
  });
  for (const one of ["Title", "After", "Footnotes", "As they said"])
    expect(wordsIn(root, whole(said(one)), TEXT)).toBeNull();
});

test("white space at the ends does not count, and alone it is nothing", () => {
  const root = show();
  expect(wordsIn(root, select([said("One "), 3], [said(" three."), 1]), TEXT)).toMatchObject({
    words: "two",
    place: 4,
  });
  expect(wordsIn(root, select([said("One "), 3], [said("One "), 4]), TEXT)).toBeNull();
  expect(wordsIn(root, select([said("One "), 2], [said("One "), 2]), TEXT)).toBeNull();
});

test("a character of two units is never cut in two", () => {
  const root = show();
  expect(wordsIn(root, select([said("five"), 6], [said("five"), 7]), TEXT)).toMatchObject({
    words: "🌧",
  });
  const text = `${"🌧".repeat(40)}x${"🌧".repeat(40)}`;
  const long = show(`<div id="text"><p>a${text}b</p></div>`);
  const found = wordsIn(long, select([said("x"), 81], [said("x"), 82]), `a${text}b`);
  expect(found).toMatchObject({ words: "x", before: "🌧".repeat(30), after: "🌧".repeat(30) });
  // An odd number of units is left on each side.
  const odd = `${"🌧".repeat(40)}yx${"y" + "🌧".repeat(40)}`;
  const other = show(`<div id="text"><p>${odd}</p></div>`);
  expect(wordsIn(other, select([said("x"), 81], [said("x"), 82]), odd)).toMatchObject({
    before: `${"🌧".repeat(29)}y`,
    after: `y${"🌧".repeat(29)}`,
  });
});

test("too many words are told apart from none", () => {
  const text = "🌧".repeat(1001);
  const root = show(`<div id="text"><p>${text}</p></div>`);
  expect(wordsIn(root, whole(said("🌧")), text)).toBe("too long");
  expect(wordsIn(root, select([said("🌧"), 0], [said("🌧"), 2000]), text)).toMatchObject({
    place: 0,
  });
});

test("a page that does not have this text has no places", () => {
  expect(wordsIn(show(), whole(said("two")), "Something else.")).toBeNull();
});
