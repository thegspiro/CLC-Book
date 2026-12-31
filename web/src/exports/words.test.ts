import { expect, test } from "vitest";
import { outline, part, piece, sample } from "../writing/sample";
import { Unsaved } from "../writing/unsaved";
import type { Check } from "./types";
import {
  checkLines,
  contentsOf,
  excerptOf,
  formatName,
  listed,
  noticeOf,
  placeName,
  sizeName,
  sizeOf,
  unsavedIn,
} from "./words";

const place = (piece_id: number | null, excerpt = "", heading_id: string | null = null) => ({
  ...{ piece_id, heading_id, source_id: null, subject_id: null, excerpt, title: "A rented hall" },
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
  expect(lines(check("subject_removed", 1), check("subject_missing", 2))).toEqual([
    "1 tag is for a person, place, or thing that was removed. The index leaves it out.",
    "2 tags are for people, places, or things that are not there. The index leaves them out.",
  ]);
  const named = (...titles: string[]) =>
    check(
      "same_name",
      titles.length,
      titles.map((title) => ({ ...place(null), title })),
    );
  expect(lines(named("Smith, John", "smith,  John "))).toEqual([
    "More than one person, place, or thing in the index has the same name: “Smith, John”. Nobody can tell their entries apart.",
  ]);
  expect(
    checkLines([named("Hall", "Hall", "Mill", "Mill", "Oak", "Oak", "Elm", "Elm")], "word"),
  ).toMatchObject([
    {
      words:
        "More than one person, place, or thing in the index has the same name: “Hall”; “Mill”; “Oak” and 1 more. Word makes one entry of them.",
    },
  ]);
  // Word tells names apart that differ in a capital.
  expect(checkLines([named("Smith, John", "smith, John")], "word")).toEqual([]);
  expect(checkLines([named("Smith, John", "smith, John", "Hall", "Hall")], "word")).toMatchObject([
    {
      count: 2,
      words:
        "More than one person, place, or thing in the index has the same name: “Hall”. Word makes one entry of them.",
    },
  ]);
  // One that this page does not know yet is still said.
  expect(lines(check("something_new", 4))).toEqual(["4 places to look at"]);
});

test("what could give a real name away has a line for each way", () => {
  const codes = [
    ...["name_untagged", "name_out_of_reach", "stand_in_missing"],
    ...["source_names_person", "relative_unchanged", "stand_in_taken"],
  ];
  const [one, many] = [1, 1200].map((count) => lines(...codes.map((code) => check(code, count))));
  expect(one?.map((words) => words.split(" ").slice(0, 3).join(" "))).toEqual([
    ...["1 real name", "1 real name", "1 place has"],
    ...["1 source names", "1 relative of", "1 published name"],
  ]);
  expect(many?.every((words) => words.startsWith("1,200 "))).toBe(true);
  expect(many?.join(" ")).not.toContain("to look at");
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
  expect(placeName(book, { ...place(null), subject_id: 5, title: "Avery" })).toBe("Avery");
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
  expect(formatName("draft")).toBe("Editing draft (PDF)");
  expect(formatName("word", "real")).toBe("Word file with real names");
  expect(formatName("draft", "published")).toBe("Editing draft (PDF) with published names");
  expect(sizeName("5.5x8.5")).toBe("5.5 × 8.5 inches");
  expect([sizeOf(900), sizeOf(840_000), sizeOf(1_260_000)]).toEqual(["1 KB", "840 KB", "1.3 MB"]);
  expect(sizeOf(999_990_000)).toBe("1 GB");
  expect(sizeOf(4_560_000_000)).toBe("4.6 GB");
  expect(listed(["a"])).toBe("a");
  expect(listed(["a", "b"])).toBe("a and b");
  expect(listed(["a", "b", "c"])).toBe("a, b, and c");
  expect(listed(["a", "b", "c", "d", "e"])).toBe("a, b, c, and 2 more");
  const whole = { layout: "draft", pieces: null, only: null } as const;
  expect(contentsOf(whole)).toBe("The whole book");
  expect(contentsOf({ ...whole, pieces: [{ id: 1, title: " " }] })).toBe("Untitled");
  expect(contentsOf({ ...whole, only: "bibliography" })).toBe("The bibliography");
  expect(contentsOf({ ...whole, only: "index" })).toBe("The index");
  expect(contentsOf({ ...whole, layout: "everything" })).toBe("Everything");
});

test("what is missing or damaged in the file of everything is counted, and where to read more", () => {
  expect(noticeOf("file_missing:1")).toBe(
    "1 file is missing from it, because the server could not find or read it. “Read me” in the zip file says which one. It may still be in the backups.",
  );
  expect(noticeOf("file_missing:1200")).toBe(
    "1,200 files are missing from it, because the server could not find or read them. “Read me” in the zip file says which ones. They may still be in the backups.",
  );
  expect(noticeOf("file_damaged:1")).toBe(
    "1 file in it is damaged: it is no longer the same as when it was sent. “Read me” in the zip file says which one. It may still be whole in the backups.",
  );
  expect(noticeOf("file_damaged:1200")).toBe(
    "1,200 files in it are damaged: they are no longer the same as when they were sent. “Read me” in the zip file says which ones. They may still be whole in the backups.",
  );
  expect(noticeOf("check_pages")).toMatch(/^Look over the page numbers/);
  expect(noticeOf("check_index")).toMatch(/^Look over the page numbers in the index/);
  expect(noticeOf("something_new")).toMatch(/^Look it over/);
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

test("everything has the loose pieces and those set aside too, and not what is in the trash", () => {
  const book = outline({
    body: [part(1, "Beginnings", [piece(2, "One")])],
    ...{ loose: [piece(3, "Missions")], aside: [piece(4, "An old ending")] },
  });
  const all = [waiting(2, "One"), waiting(3, "Missions"), waiting(4, "An old ending")];
  const news = { ...quiet, waiting: [...all, waiting(5, "Thrown away")] };
  const drafts = new Unsaved();
  drafts.titles.set("1", "The beginnings");
  drafts.titles.set("4", "Another ending");
  expect(unsavedIn(drafts, news, book, "everything")).toEqual([
    ...["“One”", "“Missions”", "“An old ending”"],
    ...["the title of “Beginnings”", "the title of “An old ending”"],
  ]);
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

test("photos have lines of their own, and those about the pictures only where they print", () => {
  const codes = [
    ...["photo_removed", "photo_faulty", "photo_no_caption", "photo_small", "photo_names_person"],
  ];
  const checks = codes.map((code) => ({ code, count: 2, places: [] }));
  const keys = (kind: "draft" | "reading" | "word") =>
    checkLines(checks, kind).map(({ key }) => key);
  expect(keys("reading")).toEqual(codes);
  expect(keys("draft")).toEqual(["photo_removed", "photo_no_caption", "photo_names_person"]);
  // Whether one is sharp enough is found out for the pages of the reading copy.
  expect(keys("word")).toEqual(keys("reading").filter((key) => key !== "photo_small"));
  for (const { words } of checkLines(checks, "reading")) expect(words).toMatch(/^2 photos /);
  expect(noticeOf("photo_unread:1")).toContain("1 photo could not be read");
  expect(noticeOf("photo_unread:3")).toContain("3 photos could not be read");
});

test("a reading copy does not show where a source is needed, and it says so", () => {
  const checks = [{ code: "source_needed", count: 1, places: [] }];
  expect(checkLines(checks, "reading")[0]?.words).toContain("does not show it");
  expect(checkLines(checks, "draft")[0]?.words).toContain("[source needed]");
});
