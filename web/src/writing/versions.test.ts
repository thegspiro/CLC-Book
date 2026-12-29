import { afterEach, beforeEach, expect, test } from "vitest";
import type { Version } from "./types";
import { daysOf, whenLabel, whyOf } from "./versions";

const before = process.env.TZ;
beforeEach(() => {
  process.env.TZ = "America/New_York";
});
afterEach(() => {
  process.env.TZ = before;
});

let made = 0;
const version = (created_at: string, more: Partial<Version> = {}): Version => ({
  ...{ id: ++made, created_at, by: "Test Admin", words: 100, reason: "writing" },
  ...{ name: null, device: null, from_title: null, ...more },
});
const now = new Date("2026-12-28T20:00:00Z").getTime();
/** The list as it is read: days, times, and what is folded. */
const list = (versions: Version[], at = now, open: string[] = [], chosen: number[] = []) =>
  daysOf(versions, at, new Set(open), new Set(chosen)).map(({ label, rows }) => [
    label,
    ...rows.map((row) => (row.is === "version" ? row.time : `${row.count} more ${row.span}`)),
  ]);

test("days are the reader's own, in words", () => {
  const versions = [
    version("2026-12-28T19:05:00Z"),
    version("2026-12-28T04:59:59Z"), // one second before midnight in New York
    version("2026-12-22T19:05:00Z"),
    version("2025-12-31T17:00:00Z"),
  ];
  expect(list(versions)).toEqual([
    ["Today, December 28", "2:05 PM"],
    ["Yesterday, December 27", "11:59 PM"],
    ["Tuesday, December 22", "2:05 PM"],
    ["Wednesday, December 31, 2025", "12:00 PM"],
  ]);
  process.env.TZ = "Asia/Tokyo";
  expect(list(versions).map(([label]) => label)).toEqual([
    ...["Today, December 29", "Yesterday, December 28", "Wednesday, December 23"],
    "Thursday, January 1", // by then it was this year there
  ]);
});

test("of an hour of writing only the last is shown, and what is special always is", () => {
  const versions = [
    version("2026-12-22T19:55:00Z"),
    version("2026-12-22T19:40:00Z"),
    version("2026-12-22T19:30:00Z", { reason: "outline" }),
    version("2026-12-22T19:20:00Z", { name: "Before the March review" }),
    version("2026-12-22T19:10:00Z"),
    version("2026-12-22T18:59:59Z"),
  ];
  const folded = ["2:55 PM", "2 more between 2 PM and 3 PM", "2:30 PM", "2:20 PM", "1:59 PM"];
  expect(list(versions)).toEqual([["Tuesday, December 22", ...folded]]);
  const row = daysOf(versions, now, new Set(), new Set())[0]?.rows[1];
  if (row?.is !== "more") throw new Error("not folded");
  const all = ["2:55 PM", "2 more between 2 PM and 3 PM"];
  const open = [...all, "2:40 PM", "2:30 PM", "2:20 PM", "2:10 PM", "1:59 PM"];
  expect(list(versions, now, [row.hour])).toEqual([["Tuesday, December 22", ...open]]);
  // One that is read now is never hidden.
  expect(list(versions, now, [], [versions[4]?.id ?? 0])).toEqual([
    ["Tuesday, December 22", ...open],
  ]);
});

test("the hour that comes twice when the clocks go back is two hours, and they are told apart", () => {
  const versions = [
    version("2026-11-01T06:50:00Z"),
    version("2026-11-01T06:10:00Z"),
    version("2026-11-01T05:50:00Z"),
    version("2026-11-01T05:10:00Z"),
  ];
  expect(list(versions)).toEqual([
    [
      "Sunday, November 1",
      ...["1:50 AM EST", "1 more between 1 AM EST and 2 AM EST"],
      ...["1:50 AM EDT", "1 more between 1 AM EDT and 1 AM EST"],
    ],
  ]);
  // And the hour that is left out in spring.
  const spring = [version("2026-03-08T07:10:00Z"), version("2026-03-08T06:50:00Z")];
  expect(list([...spring, version("2026-03-08T06:20:00Z")])).toEqual([
    ["Sunday, March 8", "3:10 AM EDT", "1:50 AM EST", "1 more between 1 AM EST and 3 AM EDT"],
  ]);
});

test("an hour begins on the hour of the reader, also where that is a half hour elsewhere", () => {
  process.env.TZ = "Asia/Kolkata"; // 5:30 before Greenwich
  const versions = [
    version("2026-12-22T09:20:00Z"), // 2:50 PM
    version("2026-12-22T08:40:00Z"), // 2:10 PM
    version("2026-12-22T08:20:00Z"), // 1:50 PM
  ];
  expect(list(versions)).toEqual([
    ["Tuesday, December 22", "2:50 PM", "1 more between 2 PM and 3 PM", "1:50 PM"],
  ]);
});

test("when it was, for a heading or a sentence", () => {
  expect(whenLabel("2026-12-28T19:05:00Z", now)).toBe("today, 2:05 PM");
  expect(whenLabel("2026-12-27T19:05:00Z", now)).toBe("yesterday, 2:05 PM");
  expect(whenLabel("2026-12-22T19:05:00Z", now)).toBe("Tuesday, December 22, 2:05 PM");
  expect(whenLabel("2025-12-22T19:05:00Z", now)).toBe("Monday, December 22, 2025, 2:05 PM");
});

test("why it was kept, in words", () => {
  const why = (more: Partial<Version>) => whyOf(version("2026-12-22T19:05:00Z", more));
  expect(why({})).toBe("Kept while writing");
  expect(why({ reason: "outline" })).toBe("Before the outline changed");
  expect(why({ reason: "restore" })).toBe("Before a restore");
  expect(why({ reason: "unsent", device: "Tablet" })).toBe("Unsent words from Tablet");
  expect(why({ reason: "unsent" })).toBe("Unsent words");
  expect(why({ reason: "named", name: "x" })).toBe("Kept by hand");
});

test("2,000 versions are grouped at once", () => {
  const start = performance.now();
  const many = Array.from({ length: 2_000 }, (_, n) =>
    version(new Date(now - n * 137_000).toISOString()),
  );
  const rows = daysOf(many, now, new Set(), new Set()).flatMap((day) => day.rows);
  expect(rows.length).toBeLessThan(200);
  expect(performance.now() - start).toBeLessThan(300);
});
