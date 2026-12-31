import { expect, test } from "vitest";
import { compared } from "./compared";

const of = (width: number | null, height: number | null) => ({ width, height });

test("one that is as large or larger, and has the same shape, needs no word", () => {
  expect(compared(of(300, 200), of(3000, 2000))).toEqual([]);
  expect(compared(of(300, 200), of(300, 200))).toEqual([]);
  expect(compared(of(1500, 1000), of(3011, 1996))).toEqual([]);
  expect(compared(of(15, 10), of(1500, 1040))).toEqual([]);
});

test("one that is smaller, or has another shape, is named with its pixels", () => {
  const [smaller, shape, ...more] = compared(of(1500, 1000), of(90, 140));
  expect(smaller).toContain("90 by 140 pixels, and not 1,500 by 1,000 pixels");
  expect(shape).toContain("another shape");
  expect(more).toEqual([]);
  expect(compared(of(300, 200), of(150, 100))).toHaveLength(1);
  expect(compared(of(300, 200), of(2000, 3000))).toEqual([expect.stringContaining("shape")]);
});

test("without the size of both there is nothing to compare", () => {
  expect(compared(of(null, null), of(90, 140))).toEqual([]);
  expect(compared(of(90, 140), of(null, null))).toEqual([]);
});
