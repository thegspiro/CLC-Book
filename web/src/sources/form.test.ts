import { expect, test } from "vitest";
import { dateWords as theirWords, parseDate } from "../../../citations/src/index.ts";
import {
  address,
  asGroup,
  canBeFound,
  contentOf,
  emptyForm,
  emptyName,
  formOf,
  problemsOf,
} from "./form";
import { fieldLabels, kinds } from "./kinds";
import { some, source } from "./sample";
import type { Name } from "./types";
import { dateWords, differences, isSame } from "./words";

const typed = [
  ...["1987", "June 1987", "June 14, 1987", "6/14/1987", "1987-06-14", "14 June 1987"],
  ...["about 1987", "c. June 14, 1987", "Spring 1987", "1998–2001", "May–June 1998"],
  ...["June 3–5, 1998", "June 30 – July 2, 1998", "December 1998 – January 1999"],
  ...["June 14, 1987 – May 3, 1988", "sometime in the war", "February 30, 1987", "Fall 1987"],
];
test.each(typed)("“%s” is shown in the same words as the formatter has for it", (words) => {
  const date = parseDate(words);
  if (date === null) throw new Error("no date");
  expect(dateWords(date)).toBe(theirWords(date));
});

test("a source that is only looked at comes out of the form as it went in", () => {
  const parts: Name = { family: "Dyke", "non-dropping-particle": "van", given: "Jo" };
  const names = { author: [parts, { family: "King", suffix: "Jr." }, { literal: "The Hall" }] };
  const odd = source("book", { ...names, issued: { "date-parts": [[1987]], season: 3 } });
  for (const one of [...some, odd])
    expect(isSame(contentOf(formOf(one), one.fields, parseDate), one)).toBe(true);
});

const named = (last: string, first = "Jo") => {
  const names = { author: [{ ...emptyName(), first, last }] };
  return contentOf({ ...emptyForm(), names }).fields.author?.[0];
};
test("Jr. and the like are not part of the last name", () => {
  expect(named("King Jr.")).toEqual({ family: "King", given: "Jo", suffix: "Jr." });
  expect(named("King, Jr")).toEqual({ family: "King", given: "Jo", suffix: "Jr" });
  expect(named("Doe III")).toEqual({ family: "Doe", given: "Jo", suffix: "III" });
  expect(named("Nguyen Vi")).toEqual({ family: "Nguyen Vi", given: "Jo" });
  expect(named(" ", "")).toBeUndefined();
});

test("a person that becomes a group and back keeps the name", () => {
  const person = { ...emptyName(), first: "Example", last: "Church" };
  const group = asGroup(person, true);
  expect(group.whole).toBe("Example Church");
  expect(asGroup(group, false)).toMatchObject({ first: "Example", last: "Church", group: false });
  expect(asGroup({ ...group, whole: "Hill Street Church" }, false)).toMatchObject({
    ...{ first: "Hill Street", last: "Church" },
  });
});

test("an address gets its beginning, and a DOI loses it", () => {
  expect(address("www.example.org/a")).toBe("https://www.example.org/a");
  expect(address("example.org")).toBe("https://example.org");
  expect(address("http://example.org")).toBe("http://example.org");
  expect(address("ask Ann")).toBe("ask Ann");
  const text = { DOI: "https://doi.org/10.1000/182", title: " Two\n lines ", URL: "ask Ann" };
  const content = contentOf({ ...emptyForm(), text });
  expect(content.fields).toEqual({ DOI: "10.1000/182", title: "Two lines", URL: "ask Ann" });
  expect([...problemsOf(content).keys()]).toEqual(["URL"]);
});

test("without the formatter a new date is kept as typed, and an old one as it was", () => {
  const before = { issued: { "date-parts": [[1987, 6]] } };
  const form = { ...emptyForm(), dates: { issued: "June 1987", accessed: "May 2, 2020" } };
  expect(contentOf(form, before).fields).toEqual({
    ...before,
    accessed: { literal: "May 2, 2020" },
  });
});

test("it takes a title, a larger work, a name, or an address to find it by", () => {
  const holds = (text: object) => canBeFound(contentOf({ ...emptyForm(), text }));
  expect(holds({ title: "A" })).toBe(true);
  expect(holds({ "container-title": "A" })).toBe(true);
  expect(holds({ URL: "www.example.org" })).toBe(true);
  expect(holds({ publisher: "A", title: " " })).toBe(false);
});

test("each field stands in a kind once, and each has a kind to stand in", () => {
  const used = new Set<string>();
  for (const { fields, more } of Object.values(kinds)) {
    const names = [...fields, ...more].map(({ field }) => field);
    expect(new Set(names).size).toBe(names.length);
    names.forEach((name) => used.add(name));
  }
  expect([...used].sort()).toEqual(Object.keys(fieldLabels).sort());
});

test("differences are told by the names of the fields", () => {
  const [one] = some;
  if (one === undefined) throw new Error("none");
  const other = { ...one, note: "Lent out", fields: { ...one.fields, title: "Rivers" } };
  expect(differences(one, other)).toEqual([
    { label: "Title of the book", one: "A History of Rivers", other: "Rivers" },
    { label: "Notes to yourself", one: "", other: "Lent out" },
  ]);
});
