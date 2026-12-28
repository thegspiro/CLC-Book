import { expect, test, vi } from "vitest";
import { browserDrafts, createKeeper, memoryDrafts, newest, same, type Draft } from "./drafts";

test("the server may give the parts of a text back in another order", () => {
  expect(same({ a: 1, b: [{ c: 2, d: 3 }] }, { b: [{ d: 3, c: 2 }], a: 1 })).toBe(true);
  expect(same({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
});

const draft = (more: Partial<Draft> = {}): Draft => ({
  ...{ id: "x", user: "a", piece: 1, title: "", token: "t", base: 1, count: 1 },
  ...{ text: { type: "doc" }, sent: null, at: 5 },
  ...more,
});

// The rest is in web/e2e/saving.spec.ts, as jsdom has no IndexedDB.
test("the last words of a closing page are found again, by their owner, even without IndexedDB", async () => {
  expect(await browserDrafts().of("a")).toEqual({ drafts: [], isAll: false });
  expect(browserDrafts().putNow(draft())).toBe(true);
  expect(await browserDrafts().of("a")).toEqual({ drafts: [draft()], isAll: false });
  expect(await browserDrafts().of("b")).toEqual({ drafts: [], isAll: false });
});

test("one of them that cannot be read does not hide the others", async () => {
  localStorage.setItem("clc.last-words.bad", "{");
  localStorage.setItem("clc.last-words.odd", "null");
  browserDrafts().putNow(draft());
  expect((await browserDrafts().of("a")).drafts).toEqual([draft()]);
});

test("one from before there was a count is found too", async () => {
  const { count, ...old } = draft();
  expect(count).toBe(1);
  localStorage.setItem("clc.last-words.x", JSON.stringify(old));
  expect((await browserDrafts().of("a")).drafts).toEqual([draft({ count: 0 })]);
});

test("where there is no room for them, that is said", () => {
  vi.stubGlobal("localStorage", {
    setItem: () => {
      throw new DOMException("full", "QuotaExceededError");
    },
    clear: () => undefined,
  });
  expect(browserDrafts().putNow(draft())).toBe(false);
});

test("the newer of two is told by its count, as the clock may be put back", () => {
  const [old, now] = [draft({ at: 900 }), draft({ count: 2, at: 100 })];
  expect(newest([old], [now])).toEqual([now]);
  expect(newest([now], [old])).toEqual([now]);
});

test("an older draft that is kept only now leaves newer last words alone", async () => {
  const drafts = memoryDrafts();
  drafts.putNow(draft({ count: 2 }));
  await drafts.put(draft());
  expect((await drafts.of("a")).drafts).toEqual([draft({ count: 2 })]);
  await drafts.put(draft({ count: 3 }));
  expect(drafts.last.size).toBe(0);
});

test("what could not be kept stays in the window, and is kept as soon as that works", async () => {
  const drafts = memoryDrafts();
  const put = drafts.put;
  drafts.put = () => Promise.reject(new Error("full"));
  const keeper = createKeeper(drafts, new Map());
  await expect(keeper.put(draft())).rejects.toThrow();
  expect(keeper.onlyHere("a")).toEqual([draft()]);
  expect(keeper.onlyHere("b")).toEqual([]);
  expect((await keeper.look("a")).drafts).toEqual([draft()]);
  drafts.put = put;
  await keeper.keepAgain("a", new Set(["x"]));
  expect(drafts.all.size).toBe(0);
  await keeper.keepAgain("a", new Set());
  expect(drafts.all.size).toBe(1);
  expect(keeper.onlyHere("a")).toEqual([]);
});

test("what could not be removed is not found again, and is removed later", async () => {
  const drafts = memoryDrafts();
  const { remove } = drafts;
  const keeper = createKeeper(drafts, new Map());
  await keeper.put(draft());
  drafts.remove = () => Promise.reject(new Error("no"));
  await expect(keeper.remove("x", 1)).rejects.toThrow();
  expect((await keeper.look("a")).drafts).toEqual([]);
  // What another window puts there later is not meant by that.
  await drafts.put(draft({ count: 2 }));
  expect((await keeper.look("a")).drafts).toEqual([draft({ count: 2 })]);
  await drafts.put(draft());
  drafts.remove = remove;
  await keeper.look("a");
  await Promise.resolve();
  expect(drafts.all.size).toBe(0);
});
