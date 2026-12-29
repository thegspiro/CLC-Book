import { afterEach, expect, test, vi } from "vitest";
import { draftBy, draftsOf, dropDraft, forgetHere, isOnlyHere, keepDraft } from "./drafts";
import { emptyForm } from "./form";

const draft = (key: string, source: number | null, at = 1) => ({
  ...{ key, source, at, revision: source === null ? null : 1 },
  form: { ...emptyForm(), text: { title: `Of ${key}` } },
});
const keys = (user: string) => draftsOf(user).map(({ key }) => key);

afterEach(forgetHere);

test("each person has their own, and each form its own, the last one first", () => {
  expect(keepDraft("a", draft("one", 1, 1))).toBe(true);
  keepDraft("a", draft("two", 1, 3));
  keepDraft("a", draft("new", null, 2));
  keepDraft("b", draft("one", 1));
  expect(draftBy("a", "one")).toEqual(draft("one", 1, 1));
  expect(keys("a")).toEqual(["two", "new", "one"]);
  expect(keys("b")).toEqual(["one"]);
  dropDraft("a", "two");
  expect(draftBy("a", "two")).toBeNull();
  expect(keys("a")).toEqual(["new", "one"]);
});

test("what a browser does not keep is there until the window closes", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  expect(keepDraft("a", draft("one", 1))).toBe(false);
  expect(draftBy("a", "one")).toEqual(draft("one", 1));
  expect(keys("a")).toEqual(["one"]);
  expect([isOnlyHere("a"), isOnlyHere("b"), isOnlyHere()]).toEqual([true, false, true]);
  vi.restoreAllMocks();
  expect(keepDraft("a", draft("one", 1, 2))).toBe(true);
  expect(isOnlyHere()).toBe(false);
});

test("what is not a draft is not taken for one", () => {
  const put = (key: string, value: unknown) => {
    localStorage.setItem(`clc.source-draft.${key}.a`, JSON.stringify(value));
  };
  put("one", {});
  put("two", { ...draft("two", 1), form: { kind: "scroll" } });
  put("three", draft("three", 1));
  localStorage.setItem("clc.source-draft.four.a", "[1");
  expect(keys("a")).toEqual(["three"]);
});
