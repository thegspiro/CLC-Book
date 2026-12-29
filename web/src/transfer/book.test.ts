import { expect, test } from "vitest";
import { source } from "../sources/sample";
import { placeOf, type Answers } from "./answering";
import {
  afterSource,
  bookOf,
  chain,
  chapterPlan,
  confirming,
  keepingWords,
  leftIn,
  spelledAs,
  undoing,
  type SeenNote,
} from "./book";
import { barns, found, mills, weirs } from "./sample";
import type { Answer } from "./types";

const given = (...answers: Answer[]): Answers =>
  new Map(answers.flatMap((one) => (one.value === null ? [] : [[placeOf(one), one.value]])));
const same = (item: string, same_as: string): Answer => ({
  ...{ kind: "work", item },
  value: { same_as },
});
const note = (notes: SeenNote[], id: string) => {
  const one = notes.find((seen) => seen.id.startsWith(id));
  if (one === undefined) throw new Error(`no ${id}`);
  return one;
};

test("the works with a guess in them come first", () => {
  const { works } = bookOf(found(), given(), []);
  expect(works.map(({ key }) => key)).toEqual([mills.key, barns.key, weirs.key]);
  expect(works.map(({ isLeft }) => isLeft)).toEqual([true, false, false]);
});

test("the notes stand under the work that counts", () => {
  const answers = given(same(barns.key, weirs.key), same(weirs.key, mills.key));
  expect(chain(answers, barns.key)).toEqual([barns.key, weirs.key, mills.key]);
  const { works } = bookOf(found(), answers, []);
  const [first] = works;
  expect(first?.notes.map(({ note }) => note.id.replaceAll("0", ""))).toEqual([
    "one",
    "two",
    "three",
    "six",
  ]);
  expect(works[1]?.notes).toEqual([]);
  // The server takes no circle, and this must end all the same.
  expect(chain(given(same("a", "b"), same("b", "a")), "a")).toEqual(["a", "b"]);
});

test("a note is confirmed as it was found, or keeps its words", () => {
  const { notes } = bookOf(found(), given(), []);
  const one = note(notes, "one");
  expect(confirming(one)).toEqual({
    ...{ kind: "note", item: one.id },
    value: { as: "source", work: barns.key, locator: { type: "page", value: "45" }, suffix: "" },
  });
  expect(confirming(note(notes, "five")).value).toEqual({ as: "words" });
});

test("undoing puts back what was there before", () => {
  const answers = given(keepingWords("one"));
  const steps: Answer[] = [{ kind: "note", item: "one", value: null }, same("a", "b")];
  expect(undoing(answers, steps)).toEqual([
    { kind: "work", item: "a", value: null },
    keepingWords("one"),
  ]);
});

test("a source of the library is shown as it is there, until it is changed here", () => {
  const known = source("book", { title: "Barns, as corrected" });
  const inLibrary = { ...barns, source_id: known.id };
  const works = [inLibrary, mills, weirs];
  const see = (...answers: Answer[]) =>
    bookOf(found({ works }), given(...answers), [known]).works.find(({ key }) => key === barns.key);
  expect(see()).toMatchObject({
    isInLibrary: true,
    id: known.id,
    content: { fields: known.fields },
  });
  const value = { kind: "book" as const, fields: { title: "Other barns" } };
  const changed = see({ kind: "work", item: barns.key, value });
  expect(changed).toMatchObject({ isInLibrary: false, content: value });
  expect(changed?.id).not.toBe(known.id);
});

test("how a chapter prints: what is confirmed and what is proposed, but nothing of a skipped source", () => {
  const plan = (...answers: Answer[]) =>
    chapterPlan(bookOf(found(), given(...answers), []), 0, new Map([["three0000000", "so"]]));
  const kinds = (made: ReturnType<typeof plan>) => made.notes.map(({ parts }) => parts[0]?.type);
  expect(kinds(plan())).toEqual(["source", "source", "source"]);
  expect(plan().notes[2]?.parts[0]).toMatchObject({ suffix: "so" });
  expect(plan().sources).toHaveLength(2);
  expect(kinds(plan(keepingWords("one000000000")))).toEqual(["words", "source", "source"]);
  expect(kinds(plan({ kind: "work", item: barns.key, value: { skip: true } }))).toEqual([
    "words",
    "words",
    "source",
  ]);
});

test("what is left", () => {
  expect(leftIn(bookOf(found(), given(), []))).toEqual({
    ...{ chapters: 1, sources: 1, footnotes: 6, places: 2 },
  });
  const all = given(
    { kind: "title", item: "1", value: { title: "Spring" } },
    keepingWords("one000000000"),
    { kind: "sign", item: "signa0000000", value: { keep: false } },
    { kind: "work", item: mills.key, value: { kind: mills.kind, fields: mills.fields } },
  );
  expect(leftIn(bookOf(found(), all, []))).toEqual({
    ...{ chapters: 0, sources: 0, footnotes: 5, places: 1 },
  });
});

test("a remark becomes a sentence of its own after a source", () => {
  expect(afterSource(" She was there. ")).toBe(". She was there.");
  expect(afterSource("and so on")).toBe("and so on");
  expect(afterSource("(see also there)")).toBe("(see also there)");
});

test.each([
  ["Smyth", "Smith"],
  ["Smtih,", "Smith"],
  ["Smit", "Smith"],
  ["Jonh", "John"],
  ["She was there.", null],
  ["See", null],
  ["Smothers", null],
  ["Smyth, who was there", null],
])("whether “%s” is only a name with a slip", (words, name) => {
  const work = bookOf(found(), given(), []).works.find(({ key }) => key === barns.key);
  expect(work && spelledAs(words, work)).toBe(name);
});
