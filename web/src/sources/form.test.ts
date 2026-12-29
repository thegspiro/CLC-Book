import { expect, test } from "vitest";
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
import { FIELDS_OF } from "./formatter";
import { alsoKept, fieldLabels, kinds, rarer } from "./kinds";
import { some, source } from "./sample";
import type { Kind, Name } from "./types";
import { differences, isSame } from "./words";

test("a source that is only looked at comes out of the form as it went in", () => {
  const parts: Name = { family: "Dyke", "non-dropping-particle": "van", given: "Jo" };
  const names = { author: [parts, { family: "King", suffix: "Jr." }, { literal: "The Hall" }] };
  const odd = source("book", { ...names, issued: { "date-parts": [[1987]], season: 3 } });
  for (const one of [...some, odd])
    expect(isSame(contentOf(formOf(one), one.fields), one)).toBe(true);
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

test.each([
  ["https://example.org/a?b=c#d", false],
  ["https://example .org/history", true],
  ["https://example.org/our history", true],
  ["https://?a", true],
])("whether there is a problem with the address %s", (URL, isOne) => {
  const content = contentOf({ ...emptyForm(), text: { URL } });
  expect(problemsOf(content).has("URL")).toBe(isOne);
});

test("a date that nobody touched stays as it was, unless it was kept as words and can be read", () => {
  const before = { issued: { "date-parts": [[1987, 6]], season: 2 } };
  const form = { ...emptyForm(), dates: { issued: "Summer 1987", accessed: "May 2, 2020" } };
  expect(contentOf(form, before).fields).toEqual({
    issued: before.issued,
    accessed: { "date-parts": [[2020, 5, 2]] },
  });
  const words = (literal: string) =>
    contentOf({ ...form, dates: { issued: literal } }, { issued: { literal } }).fields.issued;
  expect(words("6/7/1987")).toEqual({ "date-parts": [[1987, 6, 7]] });
  expect(words("in the war")).toEqual({ literal: "in the war" });
});

test("what the server would refuse is found first", () => {
  const long = "a".repeat(2001);
  const names = Array.from({ length: 60 }, () => ({ ...emptyName(), last: "Doe" }));
  const found = (changes: object) => [
    ...problemsOf(contentOf({ ...emptyForm(), ...changes })).keys(),
  ];
  expect(found({ names: { author: names, editor: names } })).toEqual(["editor"]);
  expect(found({ names: { author: [{ ...emptyName(), first: long }] } })).toEqual(["author"]);
  expect(found({ dates: { issued: long }, note: "a".repeat(20_001) })).toEqual(["issued", "note"]);
  const half = { text: { title: "Mud\ud83d" }, note: "Lent\0 out\ud83d" };
  expect(contentOf({ ...emptyForm(), ...half })).toMatchObject({
    ...{ fields: { title: "Mud" }, note: "Lent out" },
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

test("the form asks for what a kind prints, and shows the rest when it is there", () => {
  for (const [name, { fields, more }] of Object.entries(kinds)) {
    const kind = name as Kind;
    const asked = [...fields, ...more].map(({ field }) => field);
    expect(FIELDS_OF[kind]).toEqual(expect.arrayContaining(asked));
    const others = rarer(kind, () => true).map(({ field }) => field);
    expect([...asked, ...others].sort()).toEqual([...FIELDS_OF[kind]].sort());
    for (const { label } of rarer(kind, () => true)) expect(label).not.toBe("");
  }
  expect(alsoKept("letter", { title: "A", ISBN: "1", publisher: "B" })).toEqual(["ISBN"]);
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
