import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { dateWords, parseDate } from "./dates.ts";
import type { CslDate } from "./types.ts";

function range(...parts: number[][]): CslDate {
  return { "date-parts": parts };
}

// What is typed, what it means, and how it is shown after that.
const DATES: [string, CslDate, string][] = [
  ["1987", range([1987]), "1987"],
  ["June 1987", range([1987, 6]), "June 1987"],
  ["June 14, 1987", range([1987, 6, 14]), "June 14, 1987"],
  ["6/14/1987", range([1987, 6, 14]), "June 14, 1987"],
  ["1987-06-14", range([1987, 6, 14]), "June 14, 1987"],
  ["14 June 1987", range([1987, 6, 14]), "June 14, 1987"],
  ["about 1987", { "date-parts": [[1987]], circa: true }, "about 1987"],
  ["c. 1987", { "date-parts": [[1987]], circa: true }, "about 1987"],
  ["Spring 1987", { "date-parts": [[1987]], season: 1 }, "Spring 1987"],
  ["1998–2001", range([1998], [2001]), "1998–2001"],
  ["May–June 1998", range([1998, 5], [1998, 6]), "May–June 1998"],
  ["May/June 1998", range([1998, 5], [1998, 6]), "May–June 1998"],
  ["sometime in the war", { literal: "sometime in the war" }, "sometime in the war"],
  ["February 30, 1987", { literal: "February 30, 1987" }, "February 30, 1987"],

  ["  june   14,1987 ", range([1987, 6, 14]), "June 14, 1987"],
  ["Sept. 1977", range([1977, 9]), "September 1977"],
  ["June 14th, 1987", range([1987, 6, 14]), "June 14, 1987"],
  ["1987-06", range([1987, 6]), "June 1987"],
  ["1998-99", range([1998], [1999]), "1998–1999"],
  ["1998 - 2001", range([1998], [2001]), "1998–2001"],
  ["June 3-5, 1998", range([1998, 6, 3], [1998, 6, 5]), "June 3–5, 1998"],
  ["3–5 June 1998", range([1998, 6, 3], [1998, 6, 5]), "June 3–5, 1998"],
  ["June 30–July 2, 1998", range([1998, 6, 30], [1998, 7, 2]), "June 30 – July 2, 1998"],
  ["December 1998–January 1999", range([1998, 12], [1999, 1]), "December 1998–January 1999"],
  ["February 29, 2000", range([2000, 2, 29]), "February 29, 2000"],
  // It would be printed as "Autumn".
  ["Fall 1987", { literal: "Fall 1987" }, "Fall 1987"],
  // Not guessed at: 14 is no month, and a range does not go back.
  ["14/6/1987", { literal: "14/6/1987" }, "14/6/1987"],
  ["2001–1998", { literal: "2001–1998" }, "2001–1998"],
  [
    "about the time of the flood",
    { literal: "about the time of the flood" },
    "about the time of the flood",
  ],
  ["June 14", { literal: "June 14" }, "June 14"],
  ["14, 1987", { literal: "14, 1987" }, "14, 1987"],
  ["1987, 1988", { literal: "1987, 1988" }, "1987, 1988"],
];

for (const [typed, date, shown] of DATES) {
  void test(`the date "${typed}"`, () => {
    assert.deepEqual(parseDate(typed), date);
    assert.equal(dateWords(date), shown);
    assert.deepEqual(parseDate(shown), date);
  });
}

void test("an empty date is none", () => {
  assert.equal(parseDate(""), null);
  assert.equal(parseDate("  "), null);
});

void test("every month and season is read as it is shown", () => {
  for (let month = 1; month <= 12; month += 1) {
    const date = range([1950, month, 28]);
    assert.deepEqual(parseDate(dateWords(date)), date);
  }
  for (let season = 1; season <= 4; season += 1) {
    const date = { "date-parts": [[1950]], season };
    assert.deepEqual(parseDate(dateWords(date)), date);
  }
});

// The server writes dates in the same words, and reads the same cases.
const CASES = JSON.parse(
  readFileSync(new URL("../../shared/sources/date-cases.json", import.meta.url), "utf8"),
) as { date: CslDate; words: string }[];

void test("dates are said as the server says them", () => {
  for (const { date, words } of CASES) assert.equal(dateWords(date), words);
});
