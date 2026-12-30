import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FormattedNote } from "../../../citations/src/index.ts";
import type { Answer, Ask } from "./beside";
import type { Source } from "./types";

const workers: FakeWorker[] = [];
class FakeWorker {
  onmessage: ((event: { data: Answer }) => void) | null = null;
  onerror: (() => void) | null = null;
  asked: Ask[] = [];
  isOver = false;
  constructor() {
    workers.push(this);
  }
  postMessage(ask: Ask) {
    this.asked.push(ask);
  }
  terminate() {
    this.isOver = true;
  }
  answer(at: number, made: Answer["made"]) {
    this.onmessage?.({ data: { ask: at < 0 ? 0 : (this.asked[at]?.ask ?? -1), made } });
  }
}

const made = (id: string): FormattedNote[] => [{ id, runs: [{ text: id }], missing: [] }];
const note = (id: string) => ({ id, unsure: false, parts: [] });
const sources: Source[] = [];

let beside: typeof import("./beside");
beforeEach(async () => {
  workers.length = 0;
  vi.resetModules();
  vi.stubGlobal("Worker", FakeWorker);
  beside = await import("./beside");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

test("each answer goes to the one who asked, and the sources are sent only when they are new", async () => {
  const first = beside.askBeside("18", [note("a")], sources);
  const second = beside.askBeside("18", [note("b")], sources);
  const [worker] = workers;
  worker?.answer(-1, null);
  worker?.answer(1, made("b"));
  worker?.answer(0, made("a"));
  expect(await first).toEqual(made("a"));
  expect(await second).toEqual(made("b"));
  void beside.askBeside("17", [note("c")], [...sources]);
  expect(workers).toHaveLength(1);
  expect(worker?.asked.map((ask) => "sources" in ask)).toEqual([true, false, true]);
});

test("the page is told to do it itself where nothing can be done beside it", async () => {
  const asked = beside.askBeside("18", [note("a")], sources);
  workers[0]?.onerror?.();
  expect(await asked).toBe("none");
  expect(beside.canAskBeside()).toBe(false);
  expect(await beside.askBeside("18", [note("a")], sources)).toBe("none");
  expect(workers).toHaveLength(1);
});

test("one that never answers has failed after a while, and is not waited for again", async () => {
  vi.useFakeTimers();
  try {
    const asked = beside.askBeside("18", [note("a")], sources);
    const next = beside.askBeside("18", [note("b")], sources);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(workers[0]?.isOver).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await asked).toBe("failed");
    expect(await next).toBe("failed");
    expect(workers[0]?.isOver).toBe(true);
    // One that is only slow has all the time again for what is left.
    const slow = beside.askBeside("18", [note("a")], sources);
    const after = beside.askBeside("18", [note("b")], sources);
    await vi.advanceTimersByTimeAsync(20_000);
    workers[1]?.answer(0, made("a"));
    await vi.advanceTimersByTimeAsync(20_000);
    workers[1]?.answer(1, made("b"));
    expect(await slow).toEqual(made("a"));
    expect(await after).toEqual(made("b"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(workers[1]?.isOver).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test("what failed is tried again from the start", async () => {
  const asked = beside.askBeside("18", [note("a")], sources);
  workers[0]?.answer(-1, null);
  workers[0]?.answer(0, null);
  expect(await asked).toBe("failed");
  const waits = beside.askBeside("18", [note("a")], sources);
  beside.startAgain();
  expect(await waits).toBe("failed");
  expect(workers[0]?.isOver).toBe(true);
  void beside.askBeside("18", [note("a")], sources);
  expect(workers).toHaveLength(2);
  expect(workers[1]?.asked[0]?.sources).toBe(sources);
});
