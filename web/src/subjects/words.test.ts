import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { lantern, thomas } from "./sample";
import type { Content } from "./types";
import { differences, isSame, kindOf, spoken, turned } from "./words";

interface Case {
  name: string;
  spoken: string;
  turned: string;
}
// The server finds mentions by the same rules, and reads the same cases.
const cases = JSON.parse(readFileSync("../shared/subjects/name-cases.json", "utf8")) as Case[];

test.each(cases)("“$name” is said “$spoken” and listed “$turned”", ({ name, ...wanted }) => {
  expect({ spoken: spoken(name), turned: turned(name) }).toEqual(wanted);
});

test("a name that is turned loses the spaces that it has too many", () => {
  expect(turned("  Thomas   B.  Avery ")).toBe("Avery, Thomas B.");
});

test("a thing is called by its own kind", () => {
  expect(kindOf(thomas)).toBe("Person");
  expect(kindOf(lantern)).toBe("Publication");
});

test("what two states do not have in common is told in words", () => {
  const other = {
    ...thomas,
    ...{ kind: "thing" as const, thing: "event" as const, note: "" },
    others: [{ name: "Tom", points: true }],
  };
  expect(differences(thomas, other)).toEqual([
    { label: "Kind", one: "Person", other: "Event" },
    {
      label: "Other names",
      one: "Tom; Brother Avery (with a pointer in the index)",
      other: "Tom (with a pointer in the index)",
    },
    { label: "Private notes", one: thomas.note, other: "" },
  ]);
  const saved: Content = { ...thomas };
  expect(isSame(thomas, saved)).toBe(true);
  expect(isSame(thomas, other)).toBe(false);
});

test("a published name is a difference, if both say something of it", () => {
  const [first = { name: "", points: false }, ...rest] = thomas.others;
  const named: Content = {
    ...thomas,
    published: "Hale, Bertram",
    others: [{ ...first, published: "Bert" }, ...rest],
  };
  const before: Content = { ...thomas, published: "" };
  expect(differences(before, named)).toEqual([
    { label: "Published name", one: "", other: "Hale, Bertram" },
    {
      label: "Other names",
      one: "Tom; Brother Avery (with a pointer in the index)",
      other: "Tom (published as Bert); Brother Avery (with a pointer in the index)",
    },
  ]);
  expect(isSame(before, named)).toBe(false);
  expect(isSame({ ...named, published: "" }, before)).toBe(false);
  const { published, ...silent } = named;
  expect([published, isSame(silent, before)]).toEqual(["Hale, Bertram", true]);
});
