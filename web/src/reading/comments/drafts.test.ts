import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { forgetComments, hasCommented, hasDrafts, readDraft, useDraft } from "./drafts";

const SLUG = "the-flood";
const open = (slug = SLUG) => {
  const { result, unmount } = renderHook(() => useDraft(slug));
  return {
    now: () => result.current,
    type: (said: string) => {
      act(() => {
        result.current.change({ said });
      });
    },
    unmount,
  };
};
/** One millisecond later, so that the newest is known. */
const later = () => {
  vi.setSystemTime(Date.now() + 1);
};
const stored = () => Object.keys(localStorage).filter((one) => one.startsWith("clc.comment."));

test("two tabs keep a draft each, and the newest is opened next", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const [one, two] = [open(), open()];
  one.type("From the first.");
  later();
  two.type("From the second.");
  later();
  one.type("From the first, longer.");
  expect(stored()).toHaveLength(2);
  expect(readDraft(SLUG)?.said).toBe("From the first, longer.");
  act(() => {
    one.now().sent();
  });
  expect(readDraft(SLUG)?.said).toBe("From the second.");
  vi.useRealTimers();
});

test("a tab that opens the draft of another does not write over it", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const one = open();
  one.type("Begun.");
  const two = open();
  expect(two.now().draft.said).toBe("Begun.");
  one.type("Begun, and more.");
  later();
  two.type("Begun, but otherwise.");
  expect(stored()).toHaveLength(2);
  act(() => {
    two.now().sent();
  });
  expect(readDraft(SLUG)?.said).toBe("Begun, and more.");
  vi.useRealTimers();
});

test("a draft that was opened again leaves nothing behind once it is sent", () => {
  const one = open();
  one.type("Begun.");
  one.unmount();
  const two = open();
  two.type("Begun and ended.");
  expect(stored()).toHaveLength(1);
  act(() => {
    two.now().sent();
  });
  expect(stored()).toHaveLength(0);
  expect(two.now().draft.said).toBe("");
});

test("a name alone does not hide a comment", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const [one, two] = [open(), open()];
  one.type("A comment.");
  later();
  act(() => {
    two.now().change({ name: "Ann" });
  });
  expect(readDraft(SLUG)?.said).toBe("A comment.");
  vi.useRealTimers();
});

const isAsked = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

test("what the browser does not keep is said, and closing the page asks first", () => {
  const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("no", "QuotaExceededError");
  });
  const one = open();
  one.type("Only here.");
  expect(one.now().isKept).toBe(false);
  expect(isAsked()).toBe(true);
  one.unmount(); // as when a password is wanted again
  expect(isAsked()).toBe(true);
  expect(hasDrafts()).toBe(true);
  set.mockRestore();
  const two = open();
  expect(two.now().draft.said).toBe("Only here.");
  expect(two.now().isKept).toBe(false);
  two.type("Now it is kept.");
  expect(two.now().isKept).toBe(true);
  expect(isAsked()).toBe(false);
});

test("after leaving nothing is left of any part, and nothing is written again", () => {
  const [one, other] = [open(), open("the-mill")];
  one.type("One.");
  other.type("Other.");
  act(() => {
    one.now().sent();
  });
  one.type("Another.");
  expect([hasDrafts(), hasCommented()]).toEqual([true, true]);
  forgetComments();
  other.type("Too late.");
  expect([hasDrafts(), hasCommented()]).toEqual([false, false]);
  expect(stored()).toHaveLength(0);
  expect(open().now().draft.said).toBe("");
});
