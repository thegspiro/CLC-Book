import { Node } from "@tiptap/pm/model";
import { expect, test } from "vitest";
import type { Subject } from "../subjects/types";
import { block, footnote, heading, line, said, words } from "../writing/sampleText";
import { schema } from "../writing/schema";
import { comment, HOME } from "./sample";
import { wordsInText } from "./inText";

const doc = (...blocks: object[]) => Node.fromJSON(schema, block("doc", ...blocks));
const tag = (text: string, subject_id = 7, ...more: object[]) => ({
  ...{ type: "text", text },
  marks: [
    ...more,
    {
      type: "tag",
      attrs: { id: `tag${subject_id}`.padEnd(12, "0"), subject_id, sub: "", listed: true },
    },
  ],
});
const person = (id: number, more: Partial<Subject> = {}): Subject => ({
  ...{ id, revision: 1, updated_at: "", removed: false, merged_into: null },
  ...{ kind: "person", thing: null, name: "Avery, Thomas", others: [], note: "" },
  ...more,
});

/** What it leads to, with a line break between two paragraphs. */
function found(text: Node, about: Parameters<typeof comment>[1], people: Subject[] = []) {
  const range = wordsInText(text, comment(1, about), people);
  return (
    range &&
    text.textBetween(range.from, range.to, "\n", (node) =>
      node.type.name === "hardBreak" ? "\n" : "",
    )
  );
}
const about = (words: string, before = "", after = "", more = {}) => ({
  words,
  before,
  after,
  ...more,
});

test("words over marks, footnotes and lines", () => {
  const text = doc(
    line(
      words("They met in a "),
      words("hall", "bold"),
      footnote("a", said(words("Hall?"))),
      words(" by the river."),
    ),
    line(words("It rained."), { type: "hardBreak" }, words("Then it stopped.")),
  );
  expect(found(text, about("hall by the"))).toBe("hall by the");
  expect(found(text, about("river.\nIt rained.\nThen"))).toBe("river.\nIt rained.\nThen");
  expect(found(text, about("Hall?"))).toBeNull();
  expect(found(text, about("by the sea"))).toBeNull();
});

test("of the same words the ones with the same sides, and after an emoji", () => {
  const text = doc(line(words("🌧 the hall, the river, the bridge")));
  const range = wordsInText(text, comment(1, about("the", "hall, ", " river")), []);
  expect(range && text.textBetween(range.from, range.to + 6)).toBe("the river");
});

test("a section begins further down in its chapter", () => {
  const text = doc(
    line(words("They sang.")),
    line(words("They sang.")),
    heading(1, "Finding a home", "findingahome"),
    line(words("They sang.")),
    line(words("They sang.")),
  );
  const at = (more: object) =>
    wordsInText(text, comment(1, { ...about("They sang."), ...more }), [])?.from;
  expect(at({ place: 0 })).toBe(1);
  expect(at({ place: 15, part: HOME })).toBeGreaterThan(text.child(0).nodeSize * 2);
});

test("a guest has read the published name", () => {
  const text = doc(
    line(
      tag("Tom"),
      words(" had borrowed a piano from "),
      tag("Thomas "),
      tag("Avery", 7, { type: "bold" }),
      words(" senior."),
    ),
    line(tag("Ruth", 8), words(" had borrowed a chair.")),
  );
  const people = [
    person(7, {
      published: "Hale, Bertram",
      others: [{ name: "Tom", points: true, published: "Bert" }],
    }),
    person(8, { name: "Ellison, Ruth" }),
  ];
  expect(found(text, about("Bert had borrowed"), people)).toBe("Tom had borrowed");
  expect(found(text, about("from Bertram Hale"), people)).toBe("from Thomas Avery");
  expect(found(text, about("Ruth had borrowed"), people)).toBe("Ruth had borrowed");
  expect(found(text, about("Bert had borrowed"))).toBeNull();
  // The name was given after it was published.
  expect(found(text, about("Tom had borrowed"), people)).toBe("Tom had borrowed");
});

test("a tag on a passage, a last name alone, and somebody who was merged", () => {
  const text = doc(line(tag("the Averys’ house, which Avery built", 9)));
  const people = [person(7, { published: "Hale, Bertram" }), person(9, { merged_into: 7 })];
  expect(found(text, about("Hales’ house, which Hale"), people)).toBe("Averys’ house, which Avery");
});
