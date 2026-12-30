import { afterEach, expect, test } from "vitest";
import { draftsOf, forgetHere, keepDraft } from "./drafts";
import { alike, contentOf, emptyForm, formOf, problemsOf, type Form } from "./form";
import { lantern, thomas } from "./sample";

afterEach(forgetHere);

const other = (id: string, name: string, points = false) => ({ id, name, points });

test("a record comes out of its form as it went in", () => {
  for (const one of [thomas, lantern]) {
    const { kind, thing, name, others, note } = one;
    expect(contentOf(formOf(one))).toEqual({ kind, thing, name, others, note, facts: {} });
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
