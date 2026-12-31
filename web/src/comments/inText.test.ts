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
  expect(found(text, about("hall by the", "They met in a "))).toBe("hall by the");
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
    line(words("They sang loudly in the rain.")),
    line(words("They sang loudly in the rain.")),
    heading(1, "Finding a home", "findingahome"),
    line(words("They sang loudly in the rain.")),
    line(words("They sang loudly in the rain.")),
  );
  const at = (more: object) =>
    wordsInText(
      text,
      comment(1, { ...about("They sang", "", " loudly in the rain."), ...more }),
      [],
    )?.from;
  expect(at({ place: 0 })).toBe(1);
  // Its heading is the title of its page, and not in its text.
  const before = text.child(0).nodeSize * 2 + text.child(2).nodeSize;
  expect(at({ place: 0, part: HOME })).toBe(before + 1);
  expect(at({ place: 30, part: HOME })).toBe(before + text.child(3).nodeSize + 1);
});

test("a title that is too long for one is in the text of its section too", () => {
  const title = "They sang and sang. ".repeat(16);
  const text = doc(
    line(words("Before.")),
    heading(1, title, "findingahome"),
    line(words("Then they slept.")),
  );
  const place = title.lastIndexOf("They sang");
  const range = wordsInText(
    text,
    comment(1, { ...about("They sang and sang.", "They sang and sang. "), place, part: HOME }),
    [],
  );
  expect(range?.from).toBe(text.child(0).nodeSize + 1 + place);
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
  expect(found(text, about("Bert had borrowed", "", " a piano from"), people)).toBe(
    "Tom had borrowed",
  );
  expect(found(text, about("from Bertram Hale", " a piano ", " senior."), people)).toBe(
    "from Thomas Avery",
  );
  expect(found(text, about("Ruth had borrowed", "", " a chair."), people)).toBe(
    "Ruth had borrowed",
  );
  expect(found(text, about("Bert had borrowed", "", " a piano from"))).toBeNull();
  // The name was given after it was published.
  expect(found(text, about("Tom had borrowed", "", " a piano from"), people)).toBe(
    "Tom had borrowed",
  );
});

test("a tag on a passage, a last name alone, and somebody who was merged", () => {
  const text = doc(line(tag("the Averys’ house, which Avery built", 9)));
  const people = [person(7, { published: "Hale, Bertram" }), person(9, { merged_into: 7 })];
  expect(found(text, about("Hales’ house, which Hale"), people)).toBe("Averys’ house, which Avery");
});

test("a name that was given later does not lead to somebody else", () => {
  const text = doc(
    line(tag("Thomas"), words(" sang first, before the rain.")),
    line(words("Thomas was the name of the boat.")),
  );
  const people = [person(7, { published: "Hale, Bertram" })];
  const range = wordsInText(
    text,
    comment(1, { ...about("Thomas", "", " sang first, before the rain."), place: 0 }),
    people,
  );
  expect(range).toMatchObject({ from: 1, to: 7 });
});

test("where both fit as well, it is the published name that was read", () => {
  const text = doc(
    line(words("Bertram sang. Then it rained.")),
    line(tag("Thomas"), words(" sang. Then it rained.")),
  );
  const people = [person(7, { published: "Hale, Bertram" })];
  const range = wordsInText(
    text,
    comment(1, { ...about("Bertram sang.", "", " Then it rained."), place: 30 }),
    people,
  );
  expect(range?.from).toBe(text.child(0).nodeSize + 1);
});

test("initials stand for initials", () => {
  const people = [person(7, { name: "Avery, Thomas John", published: "Hale, Bertram Louis" })];
  const says = [
    ["T. Avery", "B. Hale"],
    ["Thomas J. Avery", "Bertram Hale"],
    ["T.J. Avery", "B.L. Hale"],
    ["T.J.", "B.L."],
  ];
  for (const [real = "", other = ""] of says)
    expect(
      found(
        doc(line(tag(real), words(" sang in the hall."))),
        about(`${other} sang`, "", " in the hall."),
        people,
      ),
    ).toBe(`${real} sang`);
});
