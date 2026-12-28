import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "../api";
import { createSaver, type SaveState } from "./saving";

const text = (words: string) => ({ type: "doc", words });

/** A saver whose server answers as it is told, and all that it was sent. */
function start() {
  const sent: [string, number][] = [];
  const states: string[] = [];
  const answers: (() => Promise<{ revision: number }>)[] = [];
  const saver = createSaver({
    revision: 1,
    send: (doc, revision) => {
      sent.push([(doc as { words: string }).words, revision]);
      return answers.shift()?.() ?? Promise.resolve({ revision: revision + 1 });
    },
    onState: (state: SaveState) => states.push(state.is),
  });
  const type = (words: string) => {
    saver.changed(() => text(words));
  };
  const fail = (status: number, code: string) =>
    answers.push(() => Promise.reject(new ApiError(status, code)));
  return { saver, sent, states, answers, type, fail };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test("saves two seconds after the last key, and only then reads the text", async () => {
  const { saver, sent, states } = start();
  const read = vi.fn(() => text("a"));
  saver.changed(read);
  await vi.advanceTimersByTimeAsync(1900);
  saver.changed(read);
  await vi.advanceTimersByTimeAsync(1900);
  expect(read).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  expect(sent).toEqual([["a", 1]]);
  expect(states).toEqual(["waiting", "saving", "saved"]);
});

test("someone who never stops typing is saved all the same", async () => {
  const { sent, type } = start();
  for (let second = 0; second < 12; second++) {
    type(`${second}`);
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(sent).toHaveLength(1);
});

test("one save at a time; what is typed meanwhile goes next", async () => {
  const { sent, type, answers, saver } = start();
  let answer: (value: { revision: number }) => void = () => undefined;
  answers.push(() => new Promise((resolve) => (answer = resolve)));
  type("a");
  await vi.advanceTimersByTimeAsync(2000);
  type("ab");
  await vi.advanceTimersByTimeAsync(5000);
  expect(sent).toEqual([["a", 1]]);
  answer({ revision: 2 });
  expect(await saver.flush()).toBe(true);
  expect(sent).toEqual([
    ["a", 1],
    ["ab", 2],
  ]);
});

test("after a lost answer the very same is sent first, and then the rest", async () => {
  const { sent, type, fail, saver } = start();
  fail(0, "offline");
  type("a");
  expect(await saver.flush()).toBe(false);
  expect(saver.state()).toEqual({ is: "failed", code: "offline", final: false });
  type("ab");
  await vi.advanceTimersByTimeAsync(2000);
  expect(sent).toEqual([
    ["a", 1],
    ["a", 1],
    ["ab", 2],
  ]);
  expect(saver.state()).toEqual({ is: "saved" });
});

test("it tries again by itself, also after the session has ended", async () => {
  const { sent, type, fail, saver } = start();
  fail(401, "not_signed_in");
  type("a");
  await saver.flush();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(sent).toHaveLength(2);
  expect(saver.state().is).toBe("saved");
});

test("where the text belongs to someone else now, nothing more is sent", async () => {
  const { sent, type, fail, saver } = start();
  fail(409, "moved_elsewhere");
  type("a");
  await saver.flush();
  type("ab");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await saver.flush()).toBe(false);
  expect(sent).toHaveLength(1);
  expect(saver.state()).toMatchObject({ code: "moved_elsewhere", final: true });
});

test("a refused text is sent again once it is changed", async () => {
  const { sent, type, fail, saver } = start();
  fail(422, "bad_text");
  type("bad");
  await saver.flush();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sent).toHaveLength(1);
  type("good");
  await vi.advanceTimersByTimeAsync(2000);
  expect(sent.at(-1)).toEqual(["good", 1]);
});
