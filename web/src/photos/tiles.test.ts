import { expect, test } from "vitest";
import { between, placeAfter } from "./tiles";

// Eight photos, three in a row.
const after = (key: string, at: number) => placeAfter(key, at, 8, 3);

test("the arrows go from photo to photo, and from row to row", () => {
  expect(after("ArrowRight", 2)).toBe(3);
  expect(after("ArrowLeft", 3)).toBe(2);
  expect(after("ArrowDown", 1)).toBe(4);
  expect(after("ArrowUp", 4)).toBe(1);
  expect(after("Home", 5)).toBe(0);
  expect(after("End", 0)).toBe(7);
});

test("they stop at the ends, and go down to a last row that is shorter", () => {
  expect(after("ArrowLeft", 0)).toBeNull();
  expect(after("ArrowRight", 7)).toBeNull();
  expect(after("ArrowUp", 2)).toBeNull();
  expect(after("ArrowDown", 5)).toBe(7);
  expect(after("ArrowDown", 6)).toBeNull();
  expect(after("a", 1)).toBeNull();
});

test("a range is the same from either end", () => {
  expect(between([9, 7, 5, 3], 7, 3)).toEqual([7, 5, 3]);
  expect(between([9, 7, 5, 3], 3, 7)).toEqual([7, 5, 3]);
  expect(between([9, 7], 4, 7)).toEqual([7]); // the first one is not shown any more
});
