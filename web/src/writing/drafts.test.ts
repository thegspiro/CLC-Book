import { expect, test } from "vitest";
import { browserDrafts, same, type Draft } from "./drafts";

test("the server may give the parts of a text back in another order", () => {
  expect(same({ a: 1, b: [{ c: 2, d: 3 }] }, { b: [{ d: 3, c: 2 }], a: 1 })).toBe(true);
  expect(same({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
});

// The rest is in web/e2e/saving.spec.ts, as jsdom has no IndexedDB.
test("the last words of a closing page are found again, by their owner, even without IndexedDB", async () => {
  const draft: Draft = {
    ...{ id: "x", user: "a", piece: 1, title: "", token: "t", base: 1 },
    ...{ text: { type: "doc" }, sent: null, at: 5 },
  };
  await expect(browserDrafts().of("a")).rejects.toThrow();
  browserDrafts().putNow(draft);
  expect(await browserDrafts().of("a")).toEqual([draft]);
  await expect(browserDrafts().of("b")).rejects.toThrow();
});
