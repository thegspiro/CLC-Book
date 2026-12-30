import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { beats } from "./locks";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test("without the browser's locks, a window counts as there while its heart beats", async () => {
  const [one, other] = [beats(), beats()];
  const release = await one.hold("a");
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(await other.claim("a", 0)).toBeNull();
  release();
  expect(await other.claim("a", 0)).not.toBeNull();
  expect(await one.claim("a", 0)).toBeNull();
});

test("one that ended without a word is gone after a while, and one that closed at once", async () => {
  localStorage.setItem("clc.draft.a", String(Date.now()));
  const locks = beats();
  expect(await locks.claim("a", 0)).toBeNull();
  await vi.advanceTimersByTimeAsync(150_000);
  expect(await locks.claim("a", 0)).not.toBeNull();
  await locks.hold("b");
  window.dispatchEvent(new Event("pagehide"));
  expect(await beats().claim("b", 0)).not.toBeNull();
});

test("what windows that ended without a word have left is cleared away, and no other", async () => {
  localStorage.setItem("clc.draft.gone", String(Date.now()));
  localStorage.setItem("clc.other", "1");
  await vi.advanceTimersByTimeAsync(140_000);
  await beats().hold("a");
  expect(Object.keys(localStorage).sort()).toEqual(["clc.draft.a", "clc.draft.gone", "clc.other"]);
  await vi.advanceTimersByTimeAsync(10_000);
  await beats().hold("b");
  expect(Object.keys(localStorage).sort()).toEqual(["clc.draft.a", "clc.draft.b", "clc.other"]);
});
