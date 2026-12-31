import { expect, test } from "vitest";
import { aim, may, places, possible, step, type MoveAs } from "./places";
import { outline, piece, sample, section, topic } from "./sample";
import { moved, rowsOf, shelves } from "./tree";
import type { OutlineData } from "./types";

const all = sample();
const rows = rowsOf(all, shelves);
const row = (title: string, of = rows) => {
  const found = of.find((one) => one.title === title);
  if (found === undefined) throw new Error(`no row ${title}`);
  return found;
};
const titles = (o: OutlineData | null) =>
  o === null ? null : rowsOf(o, shelves).map((one) => `${"  ".repeat(one.depth)}${one.title}`);
const list = (title: string, as: MoveAs = "itself", arranges = true) =>
  places(all, row(title), as, arranges).map(
    (p) => `${"  ".repeat(p.depth)}${p.label}${p.to === null ? ":" : ""}${p.here ? " *" : ""}`,
  );
const after = (title: string, way: "up" | "down") => {
  const to = step(all, row(title), way);
  return to === null ? null : titles(moved(all, row(title).item, to));
};
const drop = (title: string, over: string, height: number) =>
  aim(all, rows, row(title), row(over), height);

test("a contributor works inside a chapter, an admin everywhere, a reviewer nowhere", () => {
  expect(may("admin", "arrange the book")).toBe(true);
  expect(may("contributor", "arrange the book")).toBe(false);
  expect(may("contributor", "work in a chapter")).toBe(true);
  expect(may("reviewer", "work in a chapter")).toBe(false);
});

test("a section can go into every chapter, and be a piece of its own", () => {
  expect(list("Finding a home")).toEqual([
    "In Preface",
    "First in 1. A rented hall",
    "  After The first gathering *",
    "In 2. Breaking ground",
    "First in 3. The new building",
    "  After The roof",
    "In Missions, a loose piece",
    "In The piano tuner’s story, set aside",
    "Loose pieces",
    "Set aside",
  ]);
});

test("a topic can only go where there are sections", () => {
  expect(list("The first winter")).toEqual([
    "1. A rented hall:",
    "  First in The first gathering",
    "    After The borrowed piano *",
    "  In Finding a home",
    "3. The new building:",
    "  In The roof",
    "Loose pieces",
    "Set aside",
  ]);
});

test("a chapter can go in or between the parts, and before and after the chapters", () => {
  expect(list("Breaking ground")).toEqual([
    "Before the chapters:",
    "  First",
    "  After Preface",
    "Chapters:",
    "  First",
    "    First in Part one: Beginnings",
    "    After 1. A rented hall *",
    "  After Part one: Beginnings",
    "    First in Part two: Growth",
    "    After 3. The new building",
    "  After Part two: Growth",
    "After the chapters:",
    "  Here, such as for an appendix",
    "Loose pieces",
    "Set aside",
  ]);
  expect(list("Breaking ground", "section")[0]).toBe("In Preface");
});

test("a loose piece can become a chapter or a section, and a part only changes places", () => {
  const lines = list("Missions");
  expect(lines).toContain("As a section in a chapter:");
  expect(lines).toContain("  After Finding a home");
  expect(lines).toContain("Loose pieces *");
  expect(list("Part two: Growth")).toEqual([
    "Before everything else",
    "After Part one: Beginnings *",
  ]);
});

test("a contributor only gets the places in the same chapter", () => {
  expect(list("Finding a home", "itself", false)).toEqual([
    "First in 1. A rented hall",
    "  After The first gathering *",
  ]);
});

test("every place in every list can be, and none but the present one changes nothing", () => {
  for (const one of rows)
    for (const as of ["itself", "section"] as const) {
      if (as === "section" && one.type !== "piece") continue;
      const lines = places(all, one, as, true).filter((line) => line.to !== null);
      for (const { to, here, label } of lines) {
        const result = to === null ? null : moved(all, one.item, to);
        expect(result, `${one.title}: ${label}`).not.toBeNull();
        expect(result === all, `${one.title}: ${label}`).toBe(here);
      }
    }
});

test("a step goes past one neighbor, and in and out of parts", () => {
  expect(after("Breaking ground", "down")?.slice(7, 10)).toEqual([
    "Part two: Growth",
    "  Breaking ground",
    "  The new building",
  ]);
  expect(after("The new building", "up")?.slice(7, 11)).toEqual([
    "  Breaking ground",
    "  The new building",
    "    The roof",
    "Part two: Growth",
  ]);
  expect(after("A rented hall", "up")?.slice(0, 3)).toEqual([
    "Preface",
    "A rented hall",
    "  The first gathering",
  ]);
  expect(after("Finding a home", "up")?.slice(3, 5)).toEqual([
    "    Finding a home",
    "    The first gathering",
  ]);
  expect(after("The first winter", "down")?.slice(5, 7)).toEqual([
    "    Finding a home",
    "      The first winter",
  ]);
  expect(after("Finding a home", "down")).toBeNull();
  expect(after("The borrowed piano", "up")).toBeNull();
  expect(after("Preface", "up")).toBeNull();
});

test("the line shows where it lands", () => {
  // A section on another chapter: at its end.
  expect(drop("The roof", "A rented hall", 0.2)).toEqual({
    to: { piece_id: 11 },
    ...{ key: "11.findingahome", edge: "below", depth: 2, into: "11" },
  });
  expect(drop("Finding a home", "The first gathering", 0.2)).toMatchObject({
    to: { piece_id: 11, before: "thefirstgath" },
    ...{ key: "11.thefirstgath", edge: "above", depth: 2 },
  });
  // Below a section means below its topics.
  expect(drop("The roof", "The first gathering", 0.9)).toMatchObject({
    to: { piece_id: 11, before: "findingahome" },
    ...{ key: "11.thefirstwint", edge: "below" },
  });
  // A chapter into a part.
  expect(drop("Breaking ground", "Part two: Growth", 0.9)).toMatchObject({
    to: { part_id: 20, before: 13 },
    ...{ key: "20", edge: "below", depth: 1 },
  });
  // A topic under another section.
  expect(drop("The borrowed piano", "Finding a home", 0.9)).toMatchObject({
    to: { piece_id: 11 },
    ...{ key: "11.findingahome", edge: "below", depth: 3 },
  });
  // A loose piece into the middle of a chapter's row, or beside it.
  expect(drop("Missions", "Breaking ground", 0.5)).toMatchObject({
    to: { piece_id: 12 },
    into: "12",
  });
  expect(drop("Missions", "Breaking ground", 0.1)).toMatchObject({
    to: { part_id: 10, before: 12 },
  });
  // A part past another one, below its last visible row.
  expect(drop("Part one: Beginnings", "The new building", 0.4)).toMatchObject({
    to: { place: "body" },
    ...{ key: "13.theroof00000", edge: "below", depth: 0 },
  });
});

test("no line where it cannot land or would stay", () => {
  expect(drop("The borrowed piano", "Breaking ground", 0.5)).toBeNull();
  expect(drop("The roof", "Part one: Beginnings", 0.5)).toBeNull();
  expect(drop("Part one: Beginnings", "Missions", 0.5)).toBeNull();
  expect(drop("A rented hall", "Finding a home", 0.5)).toBeNull();
  expect(drop("Finding a home", "The first winter", 0.9)).toBeNull();
});

test("a line is always at a row that is there, wherever it is dragged", () => {
  for (const folded of [new Set<number>(), new Set([11, 13])]) {
    const visible = rowsOf(all, shelves, folded);
    const keys = new Set(visible.map((one) => one.key));
    for (const dragged of visible)
      for (const over of visible)
        for (const height of [0.1, 0.5, 0.9]) {
          const found = aim(all, visible, dragged, over, height);
          if (found !== null) expect(keys).toContain(found.key);
        }
  }
});

test("a row offers only what is possible for it", () => {
  const can = (title: string, role: "admin" | "contributor" = "admin") =>
    Object.entries(possible(all, row(title), role))
      .filter(([, value]) => value !== null && value !== false)
      .map(([name]) => name)
      .toSorted();
  expect(can("Part one: Beginnings")).toEqual(["addInside", "down", "edit", "moveTo", "trash"]);
  expect(can("Preface")).toEqual([
    ...["addInside", "aside", "chapter", "edit", "moveTo", "sectionSomewhere", "trash"],
  ]);
  // Nothing is before the first section, so nothing can be split off or combined.
  expect(can("The first gathering")).toEqual([
    ...["addInside", "aside", "chapter", "down", "edit", "moveTo", "trash"],
  ]);
  expect(can("Finding a home")).toEqual([
    ...["addInside", "aside", "chapter", "edit", "moveTo", "split", "topic", "trash", "up"],
  ]);
  expect(can("The first winter")).toEqual([
    ...["aside", "chapter", "combine", "down", "edit", "moveTo", "section", "split", "trash", "up"],
  ]);
  expect(can("The piano tuner’s story")).not.toContain("aside");
  expect(can("Part one: Beginnings", "contributor")).toEqual([]);
  expect(can("Breaking ground", "contributor")).toEqual(["addInside", "edit"]);
  expect(can("The first winter", "contributor")).toEqual([
    ...["combine", "down", "edit", "moveTo", "section", "up"],
  ]);
});

test("a chapter with words before its first section can be split there", () => {
  const with_ = outline({
    body: [piece(1, "One", [section("First", 50), topic("Below", 10)], { words: 90 })],
  });
  const [, first] = rowsOf(with_, shelves);
  expect(first && possible(with_, first, "admin").split).toBe(true);
});

test("a chapter with only a photo before its first section can be split there too", () => {
  const first = { ...section("First", 50, [{ ...topic("Below", 10), photos: 2 }]), photos: 3 };
  const splits = (photos: number) => {
    const [, row] = rowsOf(outline({ body: [piece(1, "One", [first], { photos })] }), shelves);
    return (
      row && possible(outline({ body: [piece(1, "One", [first], { photos })] }), row, "admin").split
    );
  };
  expect(splits(3)).toBe(false);
  expect(splits(4)).toBe(true);
});

test("photos go with the section that is moved", () => {
  const before = outline({
    body: [
      piece(1, "One", [{ ...section("First"), photos: 2 }], { photos: 3 }),
      piece(2, "Two", [section("Other")]),
    ],
  });
  const [, first] = rowsOf(before, shelves);
  const after = first && moved(before, first.item, { piece_id: 2 });
  expect(after?.body.map((entry) => "photos" in entry && entry.photos)).toEqual([1, 2]);
});
