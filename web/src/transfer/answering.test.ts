import { afterEach, expect, test, vi } from "vitest";
import { ApiError } from "../api";
import { Answering } from "./answering";
import { keepingWords } from "./book";
import type { ImportServer } from "./server";
import "../testing";
import type { Answer } from "./types";

const title = (item: string, title: string): Answer => ({ kind: "title", item, value: { title } });
const undo = (item: string): Answer => ({ kind: "title", item, value: null });

function serve() {
  const now = { fail: null as Error | null, batches: [] as Answer[][], refuse: "" };
  const all = new Map<string, Answer>();
  const server = {
    answer: (_: number, answers: readonly Answer[]) => {
      now.batches.push([...answers]);
      if (now.fail !== null) return Promise.reject(now.fail);
      if (answers.some(({ item }) => item === now.refuse))
        return Promise.reject(new ApiError(422, "bad_answer"));
      for (const one of answers)
        if (one.value === null) all.delete(one.item);
        else all.set(one.item, one);
      return Promise.resolve([...all.values()]);
    },
  } as unknown as ImportServer;
  const make = () => new Answering(server, "a", 7, [...all.values()]);
  return { now, all, make };
}
const saved = (answering: Answering) =>
  vi.waitFor(() => {
    expect(answering.now()).toMatchObject({ waiting: 0, error: null });
  });

afterEach(() => {
  vi.useRealTimers();
});

test("an answer is shown at once, and sent in the order it was given", async () => {
  const { now, make } = serve();
  const answering = make();
  answering.give([title("0", "One")]);
  answering.give([undo("0"), title("1", "Two")]);
  expect([...answering.now().answers.keys()]).toEqual(["title 1"]);
  expect(answering.now().waiting).toBe(3);
  await saved(answering);
  expect(now.batches.flat()).toEqual([title("0", "One"), undo("0"), title("1", "Two")]);
});

test("many go a hundred at a time", async () => {
  const { now, make } = serve();
  const answering = make();
  answering.give(Array.from({ length: 250 }, (_, index) => keepingWords(`${index}`)));
  await answering.settled();
  expect(now.batches.map(({ length }) => length)).toEqual([100, 100, 50]);
});

test("while someone types, only the last words are sent", async () => {
  const { now, make } = serve();
  const answering = make();
  for (const words of ["O", "On", "One"]) answering.give([title("0", words)], true);
  await answering.settled();
  expect(now.batches).toEqual([[title("0", "One")]]);
});

test("what could not be sent is kept in this browser, and sent when the page is opened again", async () => {
  const { now, all, make } = serve();
  now.fail = new ApiError(0, "offline");
  const answering = make();
  answering.give([title("0", "One")]);
  await vi.waitFor(() => {
    expect(answering.now().error).toBe("offline");
  });
  now.fail = null;
  const next = make();
  expect(next.now().answers.has("title 0")).toBe(true);
  await saved(next);
  expect(all.get("0")).toEqual(title("0", "One"));
  expect(make().now().waiting).toBe(0);
});

test("it is tried again by itself", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { now, make } = serve();
  now.fail = new ApiError(503, "unavailable");
  const answering = make();
  answering.give([title("0", "One")]);
  await expect(answering.settled()).rejects.toThrow("unavailable");
  now.fail = null;
  await vi.advanceTimersByTimeAsync(1_500);
  await saved(answering);
});

test("one that is refused does not take the others with it", async () => {
  const { now, all, make } = serve();
  now.refuse = "1";
  const answering = make();
  answering.give(["0", "1", "2"].map((item) => title(item, "x")));
  await saved(answering);
  expect(answering.now().refused).toBe("bad_answer");
  expect([...all.keys()]).toEqual(["0", "2"]);
  expect([...answering.now().answers.keys()]).toEqual(["title 0", "title 2"]);
});

test("when the session ends it waits until it is told to go on", async () => {
  const { now, make } = serve();
  now.fail = new ApiError(401, "not_signed_in");
  const answering = make();
  answering.give([title("0", "One")]);
  await vi.waitFor(() => {
    expect(answering.now().error).toBe("not_signed_in");
  });
  now.fail = null;
  answering.go();
  await saved(answering);
});

test("when the book was brought in meanwhile, nothing waits any more", async () => {
  const { now, make } = serve();
  now.fail = new ApiError(409, "brought_in");
  const answering = make();
  answering.give([title("0", "One")]);
  await vi.waitFor(() => {
    expect(answering.now()).toMatchObject({ isOver: true, waiting: 0 });
  });
  expect(make().now().waiting).toBe(0);
});
