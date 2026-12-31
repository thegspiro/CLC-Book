import { expect, test } from "vitest";
import { beforeIt, firstFrom, nextAfter, peopleBefore, toCaptions, withoutCaption } from "./run";
import { photo, some } from "./sample";
import { shortOf } from "./words";

const all = some.map(shortOf);
const left = withoutCaption(all);

test("only those that can be seen and have no caption are left", () => {
  expect(left.map(({ id }) => id)).toEqual([17, 14]);
});

test("it begins where the person was, and at the first if there is none after it", () => {
  expect(firstFrom(left, null)).toBe(17);
  expect(firstFrom(left, 14)).toBe(14);
  expect(firstFrom(left, 15)).toBe(14); // it has its caption by now
  expect(firstFrom(left, 12)).toBe(17);
  expect(firstFrom([], 12)).toBeNull();
});

test("the next one is the next without a caption, and the way back goes over those seen", () => {
  expect(nextAfter(left, 17)).toBe(14);
  expect(nextAfter(left, 14)).toBeNull();
  expect(beforeIt(all, left, new Set(), 14)).toBe(17);
  expect(beforeIt(all, left, new Set([15]), 14)).toBe(15);
  expect(beforeIt(all, left, new Set(), 17)).toBeNull();
});

test("the people are those of the last one seen with any, or of the nearest before", () => {
  const more = [photo(4, { people: [1] }), photo(3), photo(2, { people: [2, 3] }), photo(1)];
  const list = more.map(shortOf);
  expect(peopleBefore(list, [], 3)).toEqual([1]);
  expect(peopleBefore(list, [2, 3], 1)).toEqual([2, 3]);
  expect(peopleBefore(list, [4, 2], 2)).toEqual([1]);
  expect(peopleBefore(list, [], 4)).toEqual([]);
});

test("the words of the search go along", () => {
  expect(toCaptions("  ")).toBe("/photos/captions");
  expect(toCaptions("tent & hall")).toBe("/photos/captions?words=tent%20%26%20hall");
});
