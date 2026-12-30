import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { beats, browserLocks } from "./locks";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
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

/** Locks of a browser that answers only when it is told to. */
function slowLocks() {
  const isFree: boolean[] = [];
  const answers: (() => void)[] = [];
  const request = (_: string, __: LockOptions, work: (lock: object) => Promise<void>) =>
    new Promise<void>((resolve) => {
      answers.push(() => {
        const at = isFree.push(false) - 1;
        void work({}).then(() => {
          isFree[at] = true;
          resolve();
        });
      });
    });
  vi.stubGlobal("navigator", { locks: { request } });
  return { isFree, answers };
}

test("a lock that is never given holds nobody up, and one that comes late is let go of", async () => {
  const { isFree, answers } = slowLocks();
  const got = vi.fn<(release: () => void) => void>();
  void browserLocks().hold("a").then(got);
  await vi.advanceTimersByTimeAsync(4_900);
  expect(got).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  expect(got).toHaveBeenCalledOnce();
  answers[0]?.();
  await vi.advanceTimersByTimeAsync(0);
  expect(isFree).toEqual([false]); // it is as good as one that came in time
  got.mock.calls[0]?.[0]();
  await vi.advanceTimersByTimeAsync(0);
  expect(isFree).toEqual([true]);
});

test("without an answer the words of another window stay with it", async () => {
  const { isFree, answers } = slowLocks();
  const got = vi.fn<(release: unknown) => void>();
  void browserLocks().claim("a", 0).then(got);
  await vi.advanceTimersByTimeAsync(5_100);
  expect(got).toHaveBeenCalledExactlyOnceWith(null);
  answers[0]?.();
  await vi.advanceTimersByTimeAsync(0);
  expect(isFree).toEqual([true]);
});
