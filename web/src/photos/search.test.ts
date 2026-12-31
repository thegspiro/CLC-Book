import { expect, test } from "vitest";
import { hill, some as subjects } from "../subjects/sample";
import { photo, said, some, usedOnce } from "./sample";
import { filtered, indexed, namesOf, searchPhotos, type Filter } from "./search";
import { shortOf } from "./words";

const all = some.map(shortOf);
const index = indexed(all, namesOf(subjects));
const found = (words: string) => searchPhotos(all, words, index).map(({ id }) => id);
const shown = (filter: Filter, used: typeof usedOnce | null = usedOnce) =>
  filtered(all, filter, used).map(({ id }) => id);

test("a photo is found by its caption, credit, year, people, place, and file", () => {
  expect(found("old choir")).toEqual([15]);
  expect(found("emile")).toEqual([15]);
  expect(found("1951")).toEqual([15]);
  expect(found("simek zoe")).toEqual([15]);
  expect(found("brother avery hall")).toEqual([15]); // another name, and the place
  expect(found("scan 12")).toEqual([12]);
  expect(found("choir picnic")).toEqual([]);
});

test("no words find all, in the order in which they are given", () => {
  expect(found(" , ")).toEqual(all.map(({ id }) => id));
  expect(found("scan")).toEqual(all.map(({ id }) => id));
});

test("each filter leaves only those that it names, and none that was removed", () => {
  expect(shown("all")).toEqual([17, 16, 15, 14, 13, 12]);
  expect(shown("no_caption")).toEqual([17, 16, 14, 13]);
  expect(shown("in_book")).toEqual([15]);
  expect(shown("not_used")).toEqual([17, 16, 14, 13, 12]);
  expect(shown("prepared")).toEqual([16]);
  expect(shown("faulty")).toEqual([13]);
  expect(shown("removed")).toEqual([11]);
});

test("nothing is called unused before that is known", () => {
  expect(shown("not_used", null)).toEqual([]);
  expect(shown("in_book", null)).toEqual([]);
});

test("what the server answers to a change becomes a row of the list", () => {
  const long = photo(5, {
    caption: [said("a".repeat(150), "bold"), said("é".repeat(100))],
    ...{ taken: { "date-parts": [[1948], [1950]], circa: true }, place_id: hill.id },
  });
  const row = shortOf(long);
  expect(row.words).toBe("a".repeat(150) + "é".repeat(50));
  expect(row.year).toBe(1948);
  expect(Object.keys(row)).not.toContain("caption");
  expect(shortOf(photo(6, { taken: { literal: "Before the war" } })).year).toBeNull();
});

test("two thousand are looked through at once", () => {
  const many = Array.from({ length: 2000 }, (_, n) =>
    shortOf(photo(n + 1, { file_name: "x.jpg", caption: [said(`Picnic ${n} by the river`)] })),
  );
  const names = namesOf(subjects);
  const start = performance.now();
  const its = indexed(many, names);
  expect(searchPhotos(many, "picnic 1999", its)).toHaveLength(1);
  expect(performance.now() - start).toBeLessThan(500);
});
