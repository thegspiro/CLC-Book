import { expect, test, vi } from "vitest";
import { gone, hill, lantern, some, subject, thomas, tommy, zoe } from "./sample";
import { endIn, isListed, searchSubjects } from "./search";
import type { Subject } from "./types";

const all = some.filter(isListed);
const found = (words: string, among: Subject[] = all) =>
  searchSubjects(among, words).map(({ name }) => name);

test("only what was neither removed nor merged is listed", () => {
  expect(all).toEqual([thomas, zoe, hill, lantern]);
});

test("with no words, all of them stand by name", () => {
  const names = ["Avery, Thomas", "Hill Street Hall", "Šimek, Zoë", "The Lantern"];
  expect(found("")).toEqual(names);
  expect(found(" , ")).toEqual(names);
});

test.each([
  ["Thomas Avery", "Avery, Thomas"],
  ["avery, thomas", "Avery, Thomas"],
  ["AVERY", "Avery, Thomas"],
  ["tom", "Avery, Thomas"],
  ["brother", "Avery, Thomas"],
  ["zoe simek", "Šimek, Zoë"],
  ["Zoë Šimek", "Šimek, Zoë"],
  ["street hill", "Hill Street Hall"],
])("“%s” finds one", (words, name) => {
  expect(found(words)).toEqual([name]);
});

test("every word has to be in it, and one word cannot begin in one name and end in the next", () => {
  expect(found("thomas hall")).toEqual([]);
  expect(found("tombrother")).toEqual([]);
});

test("the private notes are looked through only if that is asked for, and come last", () => {
  const letters = subject("Letters", { kind: "thing", thing: "other" });
  expect(found("letters")).toEqual([]);
  expect(
    searchSubjects([...all, letters], "letters", { notes: true }).map(({ name }) => name),
  ).toEqual(["Letters", "Avery, Thomas"]);
});

test("the long texts are only gone through for a search that needs them, and then once", () => {
  const long = subject("Long, Ann", { note: "Millrace", facts: { story: "By the river." } });
  const among = [...all, long];
  const normalize = vi.spyOn(String.prototype, "normalize");
  const times = () =>
    normalize.mock.contexts.filter((words) => String(words).includes("By the river")).length;
  const search = (words: string) => searchSubjects(among, words, { notes: true });
  try {
    search("");
    expect(searchSubjects(among, "river")).toEqual([]);
    expect(search("long ann")).toEqual([long]);
    expect(times()).toBe(0);
    expect(search("river")).toEqual([long]);
    expect(search("ann millrace")).toEqual([long]);
    expect(times()).toBe(1);
  } finally {
    normalize.mockRestore();
  }
});

test("the best comes first: the whole name, then its beginning, then its words, then parts", () => {
  const names = ["Doe, Joann", "Hall of Ann", "Anniversary", "Ann", "Doe, Ann", "Annex, Old"];
  const among = names.map((name) => subject(name));
  const other = subject("Zed", { others: [{ name: "Ann", points: false }] });
  expect(found("ann", [...among, other])).toEqual([
    ...["Ann", "Zed", "Doe, Ann", "Annex, Old", "Anniversary", "Hall of Ann", "Doe, Joann"],
  ]);
});

test("a name said the other way around is as good as the name", () => {
  const boat = subject("Ann Doe, the boat", { kind: "thing", thing: "other" });
  expect(found("ann doe", [boat, subject("Doe, Ann")])).toEqual(["Doe, Ann", "Ann Doe, the boat"]);
});

test("initials are found with and without their dots and apostrophes", () => {
  const among = [subject("O’Neal, C.J.")];
  for (const words of ["cj oneal", "C.J. O'Neal", "o'neal"])
    expect(found(words, among), words).toHaveLength(1);
});

test("the end of a merged record is found over several, and none for a number that nobody has", () => {
  const last = subject("Avery, T.");
  const middle = { ...thomas, merged_into: last.id };
  expect(endIn([middle, tommy, last], tommy.id)).toBe(last);
  expect(endIn(some, thomas.id)).toBe(thomas);
  expect(endIn(some, gone.id)).toBe(gone);
  expect(endIn(some, 9999)).toBeNull();
  expect(endIn([tommy], tommy.id)).toBeNull();
  // No server makes a circle, but a page must not hang on one.
  expect(endIn([{ ...thomas, merged_into: tommy.id }, tommy], tommy.id)).toBeNull();
});
