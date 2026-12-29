import { expect, test } from "vitest";
import { outline, piece, sample, section, topic } from "./sample";
import { landed, madeBy, moved, moveWords, rowsOf, trashed, without, changed } from "./tree";
import type { OutlineData } from "./types";

const book = ["front", "body", "back"] as const;
/** Each row as it is seen: indented, with its number. */
const seen = (
  o: OutlineData | null,
  which: readonly ("front" | "body" | "back" | "loose")[] = book,
) =>
  o === null
    ? null
    : rowsOf(o, which).map(
        (r) => `${"  ".repeat(r.depth)}${r.number === null ? "" : `${r.number}. `}${r.title}`,
      );
const heading = (piece_id: number, name: string) => ({
  piece_id,
  heading_id: name.padEnd(12, "0").slice(0, 12),
});
const home = heading(11, "findingahome");
const gathering = heading(11, "thefirstgathering");
const piano = heading(11, "theborrowedpiano");
const roof = heading(13, "theroof");

test("the rows are the outline of the book, in order", () => {
  expect(seen(sample())).toEqual([
    "Preface",
    "Part one: Beginnings",
    "  1. A rented hall",
    "    The first gathering",
    "      The borrowed piano",
    "      The first winter",
    "    Finding a home",
    "  2. Breaking ground",
    "Part two: Growth",
    "  3. The new building",
    "    The roof",
  ]);
  const [, , hall] = rowsOf(sample(), book);
  expect(hall?.last).toBe("11.findingahome");
});

test("a folded chapter hides its sections and says what they hold", () => {
  const folded = rowsOf(sample(), book, new Set([11]));
  expect(folded.map((row) => row.title)).not.toContain("The first winter");
  expect(folded[2]).toMatchObject({ folded: true, sections: 2, comeBack: 1, last: "11" });
  // Open, the count stands at the topic and nowhere else.
  const open = rowsOf(sample(), book);
  expect(open.map((row) => row.comeBack)).toEqual([0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
});

test("a chapter moves to another part, and the numbers follow", () => {
  const after = moved(sample(), { piece_id: 13 }, { part_id: 10, before: 12 });
  expect(seen(after)?.filter((line) => /\d\./.test(line))).toEqual([
    "  1. A rented hall",
    "  2. The new building",
    "  3. Breaking ground",
  ]);
  expect(after?.body.map((entry) => entry.words)).toEqual([7350, 0]);
  const out = moved(sample(), { piece_id: 11 }, { place: "body", before: 20 });
  expect(seen(out)?.slice(1, 4)).toEqual([
    "Part one: Beginnings",
    "  1. Breaking ground",
    "2. A rented hall",
  ]);
});

test("a chapter put before the others becomes a page with no number", () => {
  const after = moved(sample(), { piece_id: 12 }, { place: "front" });
  expect(after?.front[1]).toMatchObject({ title: "Breaking ground", kind: "page", number: null });
});

test("a section takes its topics and words along", () => {
  const after = moved(sample(), gathering, { piece_id: 12 });
  expect(seen(after)?.slice(2, 8)).toEqual([
    "  1. A rented hall",
    "    Finding a home",
    "  2. Breaking ground",
    "    The first gathering",
    "      The borrowed piano",
    "      The first winter",
  ]);
  const [one, two] = rowsOf(after as OutlineData, book).filter((row) => row.number !== null);
  expect([one?.words, two?.words]).toEqual([1600, 2600]);
});

test("a topic goes to another section", () => {
  const after = moved(sample(), piano, { piece_id: 11 });
  expect(seen(after)?.slice(3, 7)).toEqual([
    "    The first gathering",
    "      The first winter",
    "    Finding a home",
    "      The borrowed piano",
  ]);
});

test("what cannot be is null, and what changes nothing is the same", () => {
  const all = sample();
  expect(moved(all, piano, { piece_id: 12 })).toBeNull(); // no section to be in
  expect(moved(all, home, { piece_id: 11, before: "theborrowedp" })).toBeNull(); // would take it
  expect(moved(all, gathering, { piece_id: 11, before: "theborrowedp" })).toBeNull(); // into itself
  expect(moved(all, { piece_id: 10 }, { place: "loose" })).toBeNull();
  expect(moved(all, { piece_id: 11 }, { piece_id: 11 })).toBeNull();
  expect(moved(all, home, { piece_id: 11 })).toBe(all);
  expect(moved(all, { piece_id: 12 }, { part_id: 10 })).toBe(all);
  expect(moved(all, { piece_id: 10 }, { place: "body", before: 20 })).toBe(all);
});

test("a part moves with its chapters, and leaves them when deleted", () => {
  const after = moved(sample(), { piece_id: 20 }, { place: "body", before: 10 });
  expect(seen(after)?.slice(1, 4)).toEqual([
    "Part two: Growth",
    "  1. The new building",
    "    The roof",
  ]);
  const gone = trashed(sample(), { piece_id: 10 }, new Date());
  expect(seen(gone)?.slice(1, 3)).toEqual(["1. A rented hall", "  The first gathering"]);
  expect(gone.trash[0]).toMatchObject({ title: "Part one: Beginnings", kind: "part" });
});

test("a new title for a section, and a section gone", () => {
  const after = changed(sample(), home, { title: "A home at last" });
  expect(seen(after)).toContain("    A home at last");
  expect(seen(without(sample(), gathering))?.slice(2, 4)).toEqual([
    "  1. A rented hall",
    "    Finding a home",
  ]);
});

test("finds what a row became", () => {
  const before = sample();
  const across = moved(before, home, { piece_id: 12 }) as OutlineData;
  expect(landed({ before, after: across }, home)).toBe("12.findingahome");
  const made = { ...without(before, home), loose: [piece(99, "Finding a home")] };
  expect(landed({ before, after: made }, home)).toBe("99");
  expect(landed({ before, after: without(before, home) }, home)).toBeNull();
});

test("what a change made is what the server says, and without its answer never a guess", () => {
  const before = sample();
  const blank = piece(98, "Blank");
  const own = { ...before, loose: [...before.loose, piece(99, "Mine")] };
  const both = { ...own, front: [...own.front, blank] };
  expect(madeBy({ before, after: both, made: "99" })).toBe("99");
  expect(madeBy({ before, after: own, made: null })).toBeNull();
  expect(madeBy({ before, after: own })).toBe("99");
  expect(madeBy({ before, after: both })).toBeNull();
  // A section goes by its own id.
  const across = moved({ ...before, front: [blank] }, home, { piece_id: 12 }) as OutlineData;
  expect(landed({ before, after: across }, home)).toBe("12.findingahome");
  expect(landed({ before, after: both, made: "99" }, { piece_id: 77 })).toBe("99");
});

test("says where something went", () => {
  const before = sample();
  const say = (was: { piece_id: number; heading_id?: string }, to: object, now = was) =>
    moveWords(before, moved(before, was, to as never) as OutlineData, was, now);
  expect(say(home, { piece_id: 12 }, { ...home, piece_id: 12 })).toBe(
    "Moved Finding a home to chapter 2",
  );
  expect(say(home, { piece_id: 11, before: gathering.heading_id })).toBe(
    "Moved Finding a home to the start of chapter 1",
  );
  expect(say(gathering, { piece_id: 11 })).toBe(
    "Moved The first gathering. It is now after Finding a home",
  );
  expect(say({ piece_id: 12 }, { part_id: 20 })).toBe("Moved Breaking ground to Part two: Growth");
  expect(say({ piece_id: 12 }, { place: "aside" })).toBe("Moved Breaking ground to Set aside");
  expect(say(roof, { piece_id: 1 }, { ...roof, piece_id: 1 })).toBe("Moved The roof to Preface");
});

test("topics before the first section stand by themselves", () => {
  const all = outline({
    body: [piece(1, "One", [topic("Alone"), section("Later")], { kind: "chapter", number: 1 })],
  });
  expect(seen(all)).toEqual(["1. One", "    Alone", "  Later"]);
  expect(seen(moved(all, heading(1, "alone"), { piece_id: 1 }))).toEqual([
    "1. One",
    "  Later",
    "    Alone",
  ]);
});
