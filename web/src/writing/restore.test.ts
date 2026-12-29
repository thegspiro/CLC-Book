import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { NOT_SAVED, type Desk, type Desks } from "./desks";
import { settled } from "./restore";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** A text that is open here, and that does not close within the time there is. */
function stuck(isSent: () => boolean): Desks {
  const desk = { saver: { isSent } } as unknown as Desk;
  return { here: () => desk, close: () => new Promise(() => undefined) } as unknown as Desks;
}
const outcome = async (desks: Desks) => {
  const waits = settled(desks, 11).then(
    () => "settled",
    (cause: unknown) => (cause as { code: string }).code,
  );
  await vi.advanceTimersByTimeAsync(10_000);
  return waits;
};

test("words that are not sent in ten seconds are said to be not saved", async () => {
  expect(await outcome(stuck(() => false))).toBe(NOT_SAVED);
});

test("but not if all of them are there, and only the closing takes longer", async () => {
  let isSent = false;
  setTimeout(() => (isSent = true), 9_000);
  expect(await outcome(stuck(() => isSent))).toBe("settled");
});
