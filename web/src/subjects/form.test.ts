import { afterEach, expect, test } from "vitest";
import { draftsOf, forgetHere, keepDraft } from "./drafts";
import {
  alike,
  completed,
  contentOf,
  emptyForm,
  formOf,
  hasStandIns,
  problemsOf,
  type Form,
} from "./form";
import { lantern, thomas } from "./sample";
import type { Content } from "./types";

afterEach(forgetHere);

const other = (id: string, name: string, points = false, published = "") => ({
  ...{ id, name, points, published },
});

test("a record comes out of its form as it went in", () => {
  for (const one of [thomas, lantern]) {
    const { kind, thing, name, others, note } = one;
    const published = "";
    expect(contentOf(formOf(one))).toEqual({
      ...{ kind, thing, name, published, others, note, facts: {} },
    });
  }
});

test("names are saved in one line, and those with nothing in them are left out", () => {
  const form: Form = {
    ...emptyForm(),
    ...{ name: "  Avery,\n Thomas ", note: " Ask.\n\nTwice. " },
    others: [other("one", " "), other("two", " Tom\t", true)],
  };
  expect(contentOf(form)).toEqual({
    ...{ kind: "person", thing: null, name: "Avery, Thomas", note: "Ask.\n\nTwice.", facts: {} },
    published: "",
    others: [{ name: "Tom", points: true }],
  });
});

test("what the server would refuse is said, by the field it is in, from the top", () => {
  expect([...problemsOf(emptyForm()).keys()]).toEqual(["name"]);
  const long = "a".repeat(301);
  const form: Form = {
    ...emptyForm(),
    ...{ name: long, note: "a".repeat(20_001) },
    others: [other("one", "Zoë"), other("two", " zoe\u0308 "), other("three", long)],
  };
  expect([...problemsOf(form).keys()]).toEqual(["name", "other-two", "other-three", "note"]);
  const many = Array.from({ length: 51 }, (_, at) => other(`${at}`, `Name ${at}`));
  expect([...problemsOf({ ...emptyForm(), name: "Tom", others: many }).keys()]).toEqual(["others"]);
  // As long as this for the server, which counts a letter outside the common ones once.
  expect(problemsOf({ ...emptyForm(), name: "𝒜".repeat(300) }).size).toBe(0);
});

const hale: Content = {
  ...thomas,
  published: "Hale, Bertram",
  others: [
    { name: "Tom", points: false, published: "Bert" },
    { name: "Brother Avery", points: true },
  ],
};

test("a published name and what stands in for the others go with a person only", () => {
  const form = formOf(hale);
  expect(contentOf(form)).toMatchObject({ published: "Hale, Bertram", others: hale.others });
  expect(hasStandIns(form)).toBe(true);
  expect(hasStandIns(formOf(thomas))).toBe(false);
  // What is there stays on the screen, and is saved, when the published name is taken out.
  const without = { ...form, published: " " };
  expect(hasStandIns(without)).toBe(true);
  expect(contentOf(without)).toMatchObject({ published: "", others: hale.others });
  const place: Form = { ...form, kind: "place" };
  expect(hasStandIns(place)).toBe(false);
  expect(contentOf(place)).toMatchObject({
    published: "",
    others: [
      { name: "Tom", points: false },
      { name: "Brother Avery", points: true },
    ],
  });
  expect(JSON.stringify(contentOf(place))).not.toContain("Bert");
});

test("a published name that is too long is said at its field", () => {
  const long = "a".repeat(301);
  const form = { ...emptyForm(), name: "Tom", published: long };
  const others = [other("one", "Tommy", false, long)];
  expect([...problemsOf({ ...form, others }).keys()]).toEqual(["published", "stand-in-one"]);
  expect([...problemsOf({ ...form, others, kind: "place" }).keys()]).toEqual([]);
});

test("unsaved words from before there were published names take none away", () => {
  const { published, others, ...rest } = formOf(hale);
  expect(published).toBe("Hale, Bertram");
  const old = {
    ...rest,
    others: [
      ...others.map(({ id, name, points }) => ({ id, name: name.toUpperCase(), points })),
      { id: "new", name: "Avery the Elder", points: false },
    ],
  };
  keepDraft("a", { key: "one", subject: 1, form: old as Form, revision: 1, at: 1 });
  const [draft] = draftsOf("a");
  if (draft === undefined) throw new Error("it was not taken for one");
  const now = contentOf(completed(draft.form, hale));
  expect(now.published).toBe("Hale, Bertram");
  expect(now.others.map((one) => one.published)).toEqual(["Bert", undefined, undefined]);
  expect(contentOf(completed(draft.form, null)).published).toBe("");
});

test("only what the form wrote is taken for unsaved words", () => {
  const draft = { key: "one", subject: 1, form: formOf(thomas), revision: 1, at: 1 };
  keepDraft("a", draft);
  const put = (key: string, form: object) => {
    localStorage.setItem(`clc.subject-draft.${key}.a`, JSON.stringify({ ...draft, key, form }));
  };
  put("two", { ...draft.form, kind: "scroll" });
  put("three", { ...draft.form, others: [{ name: "Tom" }] });
  put("four", { ...draft.form, kind: "thing", thing: null });
  put("five", { ...draft.form, thing: "event" });
  put("six", { ...draft.form, published: 1 });
  put("seven", { ...draft.form, others: [{ ...other("one", "Tom"), published: null }] });
  expect(draftsOf("a")).toEqual([draft]);
});

test.each([
  ["Weiß", "WEISS", true],
  ["Weiẞ", "weiss", true],
  ["Σίσυφος", "ΣΊΣΥΦΟΣ", true],
  ["Zoë", "ZOE\u0308", true],
  ["ﬁeld", "Field", true],
  ["Işık", "işik", false],
  ["Zoë", "Zoe", false],
])("for “%s” and “%s”, being alike is %s, as for the server", (one, other, are) => {
  expect(alike(one) === alike(other)).toBe(are);
});
