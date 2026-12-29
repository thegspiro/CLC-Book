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
