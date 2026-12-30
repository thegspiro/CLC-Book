import { expect, test } from "vitest";
import { lantern, thomas } from "./sample";
import type { Content } from "./types";
import { differences, isSame, kindOf, spoken, turned } from "./words";

test.each([
  ["Thomas Avery", "Avery, Thomas"],
  ["  Thomas   B.  Avery ", "Avery, Thomas B."],
  ["Mary-Ann Doe-Roe", "Doe-Roe, Mary-Ann"],
  ["Anna van der Berg", "van der Berg, Anna"],
  ["Mary Van Dyke", "Van Dyke, Mary"],
  ["Juan de la Cruz", "de la Cruz, Juan"],
  ["Zoë de Šimek", "de Šimek, Zoë"],
  ["Thomas Avery Jr.", "Avery, Thomas, Jr."],
  ["Thomas Avery, Jr.", "Avery, Thomas, Jr."],
  ["Thomas Avery III", "Avery, Thomas, III"],
  ["Anna van Dyke Sr", "van Dyke, Anna, Sr"],
])("%s stands in the index as %s, and is said the same way again", (said, listed) => {
  expect(turned(said)).toBe(listed);
  expect(spoken(listed)).toBe(said.replace(/\s+/g, " ").trim().replace(", Jr.", " Jr."));
});

test.each([
  ...["", "Thomas", "Avery, Thomas", "Avery, Thomas, Jr.", "Doe, Ann, of Springfield"],
  ...["Van Dyke", "de la Cruz", "Avery Jr.", "Avery, Jr.", "Henry VIII", "Thomas Avery, D.D."],
  ...["Catherine of Springfield", "Thomas the Elder", "Thomas Avery (the baker)"],
])("“%s” is not turned", (name) => {
  expect(turned(name)).toBe(name);
});

test.each([...["", "Thomas", "Thomas Avery", "Avery, Jr.", "Doe, Ann, of Springfield", "Avery,"]])(
  "“%s” is said as it is",
  (name) => {
    expect(spoken(name)).toBe(name);
  },
);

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
