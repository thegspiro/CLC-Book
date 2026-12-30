import { describe, expect, test } from "vitest";
import type { NoteRun } from "../notes/words";
import { tellOf } from "./told";

const plain = (text: string): NoteRun[] => (text === "" ? [] : [{ text }]);
const italic = (text: string): NoteRun[] => [{ text, italic: true }];
const bold = (text: string): NoteRun[] => [{ text, bold: true }];
const told = (gone: NoteRun[], words: NoteRun[], before = "", after = "") =>
  tellOf({ gone, words, before, after })
    .map(({ text }) => text)
    .join("");

describe("in words", () => {
  test.each<[string, string, string, [string, string]?]>([
    ["old", "new", "“old” becomes “new”"],
    ["ie", "ei", "“recieve” becomes “receive”", ["rec", "ve"]],
    ["", "s", "“mill” becomes “mills”", ["mill", ""]],
    ["", "'", "“its” becomes “it's”", ["it", "s"]],
    ["", "old ", "Put in “old”"],
    [" old", "", "Take out “old”"],
    ["", ",", "Put in a comma"],
    [" ", "", "Take out a space"],
    ["  ", "", "Take out 2 spaces"],
    ["", ", ", "Put in a comma and a space"],
    [",", ";", "A comma becomes a semicolon"],
    ["-", "—", "A hyphen becomes a long dash"],
    ["\u00a0", " ", "A space that keeps words together becomes a space"],
    [".", " and", "A period becomes “and”"],
    ["*", "", "Take out “*”"],
    ["", "", "Nothing is different"],
  ])("%j to %j", (gone, words, says, [before, after] = ["", ""]) => {
    expect(told(plain(gone), plain(words), before, after)).toBe(says);
  });

  test("only another look", () => {
    expect(told(plain("mill"), italic("mill"))).toBe("“mill” in italics");
    expect(told(italic("mill"), plain("mill"))).toBe("“mill” no longer in italics");
    expect(told(plain("mill"), bold("mill"))).toBe("“mill” in bold");
    expect(told(bold("mill"), italic("mill"))).toBe("“mill” no longer in bold, in italics");
    expect(told(plain("a mill"), [{ text: "a " }, ...italic("mill")])).toBe(
      "“a mill” partly in italics",
    );
  });

  test("other words with another look", () => {
    expect(told(plain("mill"), italic("barn"))).toBe("“mill” becomes “barn”, in italics");
    expect(told(italic("mill"), italic("barn"))).toBe("“mill” becomes “barn”");
    expect(told(italic("mill"), plain("barn"))).toBe("“mill” becomes “barn”, no longer in italics");
    expect(told([], italic("barn"))).toBe("Put in “barn”, in italics");
    expect(told(italic("barn"), [])).toBe("Take out “barn”");
  });

  test("long ones are cut in the middle, and never within a letter", () => {
    const long = `${"a".repeat(29)}😀${"b".repeat(400)}😀${"c".repeat(29)}`;
    expect(told(plain(long), [])).toBe(`Take out “${"a".repeat(29)}😀 … 😀${"c".repeat(29)}”`);
  });
});

test("a long one is cut between words, if there is a space near", () => {
  const long = "They carried all of the old chairs in and out of the rented hall again and again.";
  expect(told(plain(long), [])).toBe(
    "Take out “They carried all of the old … rented hall again and again.”",
  );
});

test("what goes and what comes are told apart", () => {
  expect(tellOf({ gone: plain("ie"), words: plain("ei"), before: "rec", after: "ve" })).toEqual([
    { text: "“rec" },
    { text: "ie", is: "gone" },
    { text: "ve” becomes “rec" },
    { text: "ei", is: "new" },
    { text: "ve”" },
  ]);
});
