import { expect, test } from "vitest";
import { cafe, gone, news, rivers, source, talk } from "./sample";
import { searchSources } from "./search";
import type { Source } from "./types";
import { lineFor } from "./words";

const all = [talk, news, cafe, rivers];
const found = (words: string, among: Source[] = all) =>
  searchSources(among, words).map((one) => lineFor(one).what);

test("with no words, all of them stand by author and then title, and those without one last", () => {
  const other = source("book", { ...rivers.fields, title: "The Bridges" });
  expect(found("", [...all, other])).toEqual([
    ...["The Bridges", "A History of Rivers", "Interview by Ann Doe"],
    ...["The café that was a chapel", "River News"],
  ]);
});

test.each([
  ["history rivers", "A History of Rivers"],
  ["RIVERS doe", "A History of Rivers"],
  ["cafe", "The café that was a chapel"],
  ["simek zoe", "The café that was a chapel"],
  ["courier 1951", "The café that was a chapel"],
  ["photograph", "The café that was a chapel"],
  ["1977", "River News"],
  ["Roe, Bo", "A History of Rivers"],
  ["Moe, Eve;", "Interview by Ann Doe"],
])("“%s” finds one", (words, title) => {
  expect(found(words)).toEqual([title]);
});

test("every word has to be found somewhere", () => {
  expect(found("history chapel")).toEqual([]);
  expect(found(" , ")).toHaveLength(4);
});

test("what the list says in place of names is not looked through", () => {
  const author = ["Doe", "Moe", "Roe"].map((family) => ({ family }));
  expect(found("others", [source("book", { author, title: "Boats" })])).toEqual([]);
});

test("larger work, publisher, archive, and address are looked through", () => {
  const paper = source("archive", {
    ...{ title: "Diary", publisher: "Example Press", archive: "Hill Library" },
    ...{ "container-title": "Family Papers", URL: "https://example.org/diary" },
  });
  for (const words of ["press", "hill", "family papers", "example.org"])
    expect(found(words, [paper])).toEqual(["Diary"]);
});

test("the kind of apostrophe or dash does not matter", () => {
  const one = source("book", { title: "St. John’s Mid–Week Hour" });
  for (const words of ["john's", "john’s", "johns", "mid-week", "mid—week", "“hour”"])
    expect(found(words, [one])).toHaveLength(1);
});

test("those with all the words in the title or a name come first", () => {
  const about = source("book", {
    author: [{ family: "Aaron" }],
    title: "Boats",
    publisher: "River Books",
  });
  expect(found("river", [about, news, rivers])).toEqual([
    ...["A History of Rivers", "River News", "Boats"],
  ]);
});

test("a line says who, what, and when, and always what", () => {
  expect(lineFor(rivers)).toEqual({
    ...{ who: "Doe, Ann, and Bo Roe", what: "A History of Rivers", when: "1987" },
  });
  expect(lineFor(news)).toEqual({ who: "", what: "River News", when: "1977" });
  expect(lineFor(gone)).toEqual({ who: "Doe, Ann", what: "Letter to Poe", when: "" });
  const line = (...of: Parameters<typeof source>) => lineFor(source(...of));
  expect(line("website", { URL: "https://www.example.org/a" }).what).toBe("example.org");
  expect(line("other", { author: [{ literal: "Example Church" }] })).toEqual({
    ...{ who: "Example Church", what: "Something else", when: "" },
  });
  const king = { family: "King", given: "Martin", suffix: "Jr." };
  const many = [king, { family: "Dyke", given: "Jo", "non-dropping-particle": "van" }];
  expect(line("book", { title: "X", editor: many }).who).toBe(
    "King, Martin, Jr., and Jo van Dyke, editors",
  );
  expect(line("book", { title: "X", author: [...many, king] }).who).toBe(
    "King, Martin, Jr., and 2 others",
  );
  const when = (issued: Source["fields"]["issued"]) =>
    line("book", { title: "X", ...(issued && { issued }) }).when;
  expect(when({ "date-parts": [[1998], [2001]] })).toBe("1998–2001");
  expect(
    when({
      "date-parts": [
        [1998, 5],
        [1998, 6],
      ],
      circa: true,
    }),
  ).toBe("about 1998");
  expect(when({ literal: "sometime in the war" })).toBe("");
  expect(when({ literal: "Fall 1987" })).toBe("1987");
});
