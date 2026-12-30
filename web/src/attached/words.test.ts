import { expect, test } from "vitest";
import { carried, carry } from "./carried";
import { lineAt } from "./Recording";
import { locatorAt, msOf, pageOf, partAt, placeName, timeWords } from "./words";

test.each([
  [0, "0:00"],
  [5_999, "0:05"],
  [754_000, "12:34"],
  [3_600_000, "1:00:00"],
  [3_723_500, "1:02:03"],
])("%i thousandths are %s", (ms, words) => {
  expect(timeWords(ms)).toBe(words);
  expect(msOf(words)).toBe(Math.floor(ms / 1000) * 1000);
});

test.each([
  ["12:34–13:00", 754_000],
  [" 90:05 ", 5_405_000],
  ["1:02:03, and later", 3_723_000],
  ["12:75", null],
  ["12", null],
  ["side 2, 4:10", null],
  ["1:2:3", null],
  ["1:02:03:04", null],
  ["", null],
])("the time in “%s” begins at %s", (words, ms) => {
  expect(msOf(words)).toBe(ms);
});

const book = { kind: "text" as const, has_pages: true, first_page: -3, parts: 100 };

test("pages have the numbers that are printed on them", () => {
  expect([0, 3, 4, 99].map((n) => pageOf(book, n))).toEqual([null, null, 1, 96]);
  expect(placeName(book, 4)).toBe("Page 1");
  expect(placeName(book, 1)).toBe("Before page 1, sheet 2");
  expect(placeName({ ...book, has_pages: false }, 1)).toBe("Part 2");
});

test.each([
  ["1", 4],
  ["45–47", 48],
  ["45-47", 48],
  ["96", 99],
  ["97", null],
  ["0", null],
  ["-2", null],
  ["xii", null],
  ["1234567", null],
])("page “%s” is part %s", (words, n) => {
  expect(partAt(book, words)).toBe(n);
  expect(partAt({ ...book, has_pages: false }, words)).toBeNull();
});

test("a place is cited by its page, its pages, or its time", () => {
  expect(locatorAt(book, { n: 4, ms: null })).toEqual({ type: "page", value: "1" });
  expect(locatorAt(book, { n: 4, last: 6, ms: null })).toEqual({ type: "page", value: "1–3" });
  expect(locatorAt(book, { n: 0, last: 5, ms: null })).toBeNull();
  const spoken = { ...book, kind: "transcript" as const };
  expect(locatorAt(spoken, { n: 7, ms: 61_000 })).toEqual({ type: "time", value: "1:01" });
});

test("the line that is said is the last that has begun", () => {
  const line = (n: number, starts_ms: number) => ({
    ...{ n, starts_ms, ends_ms: starts_ms + 500, words: "", was: null, scan: null },
  });
  const lines = [line(0, 1000), line(1, 2000), line(2, 2000), line(3, 9000)];
  expect([0, 1000, 1999, 2000, 8000, 99_000].map((ms) => lineAt(lines, ms))).toEqual([
    ...[-1, 0, 0, 2, 2, 3],
  ]);
  expect(lineAt([], 5)).toBe(-1);
});

test("what is carried to a chapter is for one person, until it is used", () => {
  const what = { source_id: 4, locator: { type: "page" as const, value: "12" }, title: "News" };
  carry("a", what);
  expect(carried("a")).toEqual(what);
  expect(carried("b")).toBeNull();
  carry("a", null);
  expect(carried("a")).toBeNull();
});

test.each([
  "7",
  "[]",
  '{"source_id":"4","locator":null,"title":"News"}',
  '{"source_id":4,"locator":{"type":"verse","value":"1"},"title":"News"}',
  "{",
])("something else that is kept there is nothing: %s", (kept) => {
  localStorage.setItem("clc.attached.cite.a", kept);
  expect(carried("a")).toBeNull();
});
