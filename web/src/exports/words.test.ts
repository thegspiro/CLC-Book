import { expect, test } from "vitest";
import { outline, piece, sample } from "../writing/sample";
import { Unsaved } from "../writing/unsaved";
import type { Check } from "./types";
import {
  checkLines,
  contentsOf,
  excerptOf,
  listed,
  placeName,
  sizeName,
  sizeOf,
  unsavedIn,
} from "./words";

const place = (piece_id: number | null, excerpt = "", heading_id: string | null = null) => ({
  ...{ piece_id, heading_id, source_id: null, excerpt, title: "A rented hall" },
});
const check = (code: string, count: number, places = [place(11)]): Check => ({
  ...{ code, count, places },
});
const lines = (...checks: Check[]) => checkLines(checks).map(({ words }) => words);

test("what to come back to and what to re-edit share a line", () => {
  expect(lines(check("come_back", 2), check("re_edit", 2))).toEqual([
    "2 places to come back to and 2 to re-edit",
  ]);
  expect(lines(check("come_back", 1))).toEqual(["1 place to come back to"]);
  expect(lines(check("re_edit", 1))).toEqual(["1 place to re-edit"]);
  const [line] = checkLines([check("come_back", 60), check("re_edit", 1)]);
  expect(line?.count).toBe(61);
  expect(line?.places.map(({ about }) => about)).toEqual(["To come back to", "To re-edit"]);
});

test("every other check has a line of its own", () => {
  expect(
    lines(check("source_needed", 1), check("unsure_note", 3), check("nothing_written", 1)),
  ).toEqual([
    "1 place where a source is needed. It prints as [source needed].",
    "3 footnotes you are not sure of",
    "1 chapter or page with nothing written in it",
  ]);
  expect(lines(check("no_title", 1, []))).toEqual(["The book has no title yet"]);
  expect(lines(check("source_removed", 1), check("source_missing", 1))).toEqual([
    "1 place cites a source that was removed from your list. It still prints.",
    "1 place cites a source that is not there. It prints as [source missing].",
  ]);
  expect(lines(check("source_removed", 2), check("source_missing", 1200))).toEqual([
    "2 places cite a source that was removed from your list. They still print.",
    "1,200 places cite a source that is not there. They print as [source missing].",
  ]);
  // One that this page does not know yet is still said.
  expect(lines(check("something_new", 4))).toEqual(["4 places to look at"]);
});

test("missing characters are named, once each, with what that means", () => {
  const [line] = checkLines([
    check("missing_characters", 2, [place(11, "漢 字"), place(null, "字 א")]),
  ]);
  expect(line?.words).toBe(
    "3 characters that this look does not have. Each would print as an empty box. Another look may have them.",
  );
  expect(line?.characters).toEqual(["漢", "字", "א"]);
});

test("a place is named as it is in the outline", () => {
  const book = sample();
  expect(placeName(book, place(11))).toBe("1. A rented hall");
  expect(placeName(book, place(11, "", "findingahome"))).toBe("1. A rented hall, Finding a home");
  expect(placeName(null, place(11))).toBe("A rented hall");
  expect(placeName(book, place(null))).toBe("The title page");
  // A source that no footnote cites, and one that a footnote cites.
  const source = { source_id: 7, title: "Rented Rooms" };
  expect(placeName(book, { ...place(null), ...source })).toBe("Rented Rooms");
  expect(placeName(book, { ...place(11), source_id: 7 })).toBe("1. A rented hall");
});

test("words that were cut off have three dots, and no half word", () => {
  expect(excerptOf("never asked", "re_edit")).toBe("never asked");
  const long = `${"word ".repeat(15)}cutof`;
  expect(long).toHaveLength(80);
  expect(excerptOf(long, "re_edit")).toBe(`${"word ".repeat(15).trim()}…`);
  for (const code of ["source_needed", "source_missing"])
    expect(excerptOf(long, code)).toBe(`…${"word ".repeat(14)}cutof`);
  // The name of the source.
  expect(excerptOf(long, "source_removed")).toBe(`${"word ".repeat(15).trim()}…`);
});

test("names and sizes", () => {
  expect(sizeName("5.5x8.5")).toBe("5.5 × 8.5 inches");
  expect([sizeOf(900), sizeOf(840_000), sizeOf(1_260_000)]).toEqual(["1 KB", "840 KB", "1.3 MB"]);
  expect(listed(["a"])).toBe("a");
  expect(listed(["a", "b"])).toBe("a and b");
  expect(listed(["a", "b", "c"])).toBe("a, b, and c");
  expect(listed(["a", "b", "c", "d", "e"])).toBe("a, b, c, and 2 more");
  expect(contentsOf({ pieces: null, only: null })).toBe("The whole book");
  expect(contentsOf({ pieces: [{ id: 1, title: " " }], only: null })).toBe("Untitled");
  expect(contentsOf({ pieces: null, only: "bibliography" })).toBe("The bibliography");
});

const quiet = { waiting: [], offers: [], isUnread: false, replacing: [] };
const waiting = (piece: number, title: string) => ({
  ...{ piece, title, at: 0, held: false, kept: true },
});

test("words that are not saved are named, if they belong in the PDF", () => {
  const book = sample();
  const news = { ...quiet, waiting: [waiting(11, "A rented hall"), waiting(30, "Missions")] };
  expect(unsavedIn(new Unsaved(), quiet, book, null)).toEqual([]);
  // A loose piece is not in the book, and is when it was chosen.
  expect(unsavedIn(new Unsaved(), news, book, null)).toEqual(["“A rented hall”"]);
  expect(unsavedIn(new Unsaved(), news, book, [30])).toEqual(["“Missions”"]);
});

test("so are titles and changes of the outline, but no planning notes, which never print", () => {
  const book = outline({ body: [piece(5, "One", [], { kind: "chapter", number: 1 })] });
  const drafts = new Unsaved();
  drafts.notes.set("5", "Ask");
  expect(unsavedIn(drafts, quiet, book, null)).toEqual([]);
  drafts.titles.set("5", "One and a half");
  drafts.onTheirWay = 1;
  expect(unsavedIn(drafts, quiet, book, null)).toEqual(["the title of “One”", "the outline"]);
});
