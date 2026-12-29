import { afterEach, expect, test, vi } from "vitest";
import { draftFor, draftSlots, forgetHere, isAsKept, isOnlyHere, keepDraft } from "./drafts";
import { emptyForm } from "./form";

const draft = (title: string) => ({
  form: { ...emptyForm(), text: { title } },
  revision: 1,
  key: "abcdefghijkl",
});

afterEach(forgetHere);

test("each person has their own, by source", () => {
  expect(keepDraft("a", 1, draft("One"))).toBe(true);
  keepDraft("a", "new", draft("New"));
  keepDraft("b", 1, draft("Theirs"));
  expect(draftFor("a", 1)?.form.text.title).toBe("One");
  expect(draftFor("b", 1)?.form.text.title).toBe("Theirs");
  expect(draftSlots("a")).toEqual([1, "new"]);
  keepDraft("a", 1, null);
  expect(draftFor("a", 1)).toBeNull();
  expect(draftSlots("a")).toEqual(["new"]);
  keepDraft("a", "new", null);
  expect(localStorage.getItem("clc.source-drafts.a")).toBeNull();
});

test("what a browser does not keep is there until the window closes", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  expect(keepDraft("a", 1, draft("One"))).toBe(false);
  expect(draftFor("a", 1)?.form.text.title).toBe("One");
  expect(draftSlots("a")).toEqual([1]);
  expect([isOnlyHere("a"), isOnlyHere("b"), isOnlyHere()]).toEqual([true, false, true]);
  vi.restoreAllMocks();
  expect(keepDraft("a", 1, draft("Two"))).toBe(true);
  expect(isOnlyHere()).toBe(false);
});

test("another window may have put something else in its place", () => {
  keepDraft("a", 1, draft("One"));
  expect(isAsKept("a", 1, draft("One"))).toBe(true);
  keepDraft("a", 1, draft("Two"));
  expect(isAsKept("a", 1, draft("One"))).toBe(false);
});

test("what is not a draft is not taken for one", () => {
  const stored = { 1: {}, 2: { form: { kind: "scroll" }, key: "x", revision: 1 }, 3: draft("Yes") };
  localStorage.setItem("clc.source-drafts.a", JSON.stringify(stored));
  expect(draftSlots("a")).toEqual([3]);
  localStorage.setItem("clc.source-drafts.a", "[1");
  expect(draftSlots("a")).toEqual([]);
});
