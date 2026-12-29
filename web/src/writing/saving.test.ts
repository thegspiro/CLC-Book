import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "../api";
import { memoryDrafts } from "./drafts";
import { createSaver, realClock, type SaveState } from "./saving";
import type { Version } from "./types";

const text = (words: string) => ({ type: "doc", words });
const wordsOf = (doc: object | null | undefined) => (doc as { words: string } | null)?.words;
const version = { id: 7 } as Version;

/** A saver whose server answers as it is told, and all that it was sent. */
function start(unsent?: { text: object; at: number; isKept: boolean }) {
  const sent: [string | undefined, number][] = [];
  const aside: (string | undefined)[] = [];
  const states: string[] = [];
  const answers: (() => Promise<{ revision: number }>)[] = [];
  const asideAnswers: (() => Promise<Version>)[] = [];
  const signals: AbortSignal[] = [];
  const drafts = memoryDrafts();
  const saver = createSaver({
    ...{ id: "mine", user: "a", piece: 3, title: "A hall", token: "t", revision: 1 },
    ...(unsent === undefined ? {} : { unsent }),
    drafts,
    clock: realClock,
    send(doc, revision, signal) {
      sent.push([wordsOf(doc), revision]);
      signals.push(signal);
      return answers.shift()?.() ?? Promise.resolve({ revision: revision + 1 });
    },
    setAside(doc) {
      aside.push(wordsOf(doc));
      return asideAnswers.shift()?.() ?? Promise.resolve(version);
    },
    onState: (state: SaveState) => states.push(state.is),
  });
  const type = (words: string) => {
    saver.changed(() => text(words));
  };
  const no = (status: number, code: string) => () => Promise.reject(new ApiError(status, code));
  const fail = (status: number, code: string) => answers.push(no(status, code));
  const failAside = (status: number, code: string) => asideAnswers.push(no(status, code));
  const draft = () => {
    const kept = drafts.all.get("mine");
    return kept && { text: wordsOf(kept.text), sent: wordsOf(kept.sent), base: kept.base };
  };
  const never = () => answers.push(() => new Promise(() => undefined));
  return {
    ...{ saver, sent, aside, states, answers, signals, drafts, draft },
    ...{ type, fail, failAside, never },
  };
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test("saves two seconds after the last key, and only then reads the whole text", async () => {
  const { saver, sent, states, draft } = start();
  saver.changed(() => text("a"));
  await pass(1900);
  saver.changed(() => text("ab"));
  await pass(1900);
  expect(sent).toEqual([]);
  await pass(200);
  expect(sent).toEqual([["ab", 1]]);
  expect(states).toEqual(["waiting", "saving", "saved"]);
  expect(draft()).toBeUndefined();
});

test("someone who never stops typing is saved every ten seconds, and kept here every half", async () => {
  const { sent, type, draft } = start();
  for (let tenth = 0; tenth < 120; tenth++) {
    type(`${tenth}`);
    await pass(100);
    if (tenth >= 5) expect(tenth - Number(draft()?.text ?? tenth)).toBeLessThanOrEqual(5);
  }
  expect(sent).toHaveLength(1);
});

test("one save at a time; what is typed meanwhile goes next", async () => {
  const { sent, type, answers, saver, draft } = start();
  let answer: (value: { revision: number }) => void = () => undefined;
  answers.push(() => new Promise((resolve) => (answer = resolve)));
  type("a");
  await pass(2000);
  type("ab");
  await pass(5000);
  expect(sent).toEqual([["a", 1]]);
  expect(draft()).toEqual({ text: "ab", sent: "a", base: 1 });
  answer({ revision: 2 });
  expect(await saver.flush()).toBe(true);
  expect(sent).toEqual([
    ["a", 1],
    ["ab", 2],
  ]);
});

test("after a lost answer the very same is sent first, and then the rest", async () => {
  const { sent, type, fail, saver, draft } = start();
  fail(0, "offline");
  type("a");
  expect(await saver.flush()).toBe(false);
  expect(saver.state()).toMatchObject({ is: "offline", code: "offline", kept: true });
  type("ab");
  await pass(500);
  expect(draft()).toEqual({ text: "ab", sent: "a", base: 1 });
  await pass(1500);
  expect(sent).toEqual([
    ["a", 1],
    ["a", 1],
    ["ab", 2],
  ]);
  expect(saver.state().is).toBe("saved");
  expect(draft()).toBeUndefined();
});

test("with no connection it tries after 2, 5, 15, then every 30 seconds, whatever is typed", async () => {
  const { sent, type, fail } = start();
  for (let at = 0; at < 20; at++) fail(0, "offline");
  type("a");
  await pass(2000);
  const times: number[] = [];
  let seen = sent.length;
  for (let second = 1; second <= 85; second++) {
    if (second % 3 === 0) type(`a${second}`);
    await pass(1000);
    if (sent.length > seen) times.push(second);
    seen = sent.length;
  }
  expect(times).toEqual([2, 7, 22, 52, 82]);
});

test("and at once when the connection is back, also when a request hangs", async () => {
  const { sent, type, fail, saver, never, signals } = start();
  fail(0, "offline");
  type("a");
  await saver.flush();
  saver.retry();
  await pass(0);
  expect(sent).toHaveLength(2);
  expect(saver.state().is).toBe("saved");
  never();
  type("ab");
  await pass(2000);
  saver.retry();
  await pass(0);
  expect(signals[2]?.aborted).toBe(true);
  expect(sent.slice(2)).toEqual([
    ["ab", 2],
    ["ab", 2],
  ]);
  expect(saver.state().is).toBe("saved");
});

test("an answer that never comes is given up, with more time for the next", async () => {
  const { sent, type, saver, never } = start();
  never();
  never();
  type("a");
  await pass(2000 + 45_000);
  expect(saver.state().is).toBe("offline");
  await pass(2000 + 45_000);
  expect(sent).toHaveLength(2);
  await pass(45_000 + 5_000);
  expect(sent).toHaveLength(3);
  expect(saver.state().is).toBe("saved");
});

test("what did not come from the server itself is no refusal", async () => {
  // A 404 of a proxy, a 200 of the sign-in page of a hotel, and an answer without a revision.
  const { type, fail, saver, answers } = start();
  type("a");
  fail(404, "server_error");
  await saver.flush();
  expect(saver.state().is).toBe("offline");
  fail(200, "server_error");
  await saver.flush();
  expect(saver.state().is).toBe("offline");
  answers.push(() => Promise.resolve({} as { revision: number }));
  await saver.flush();
  expect(saver.state().is).toBe("offline");
  expect(await saver.flush()).toBe(true);
});

test("signed out, it waits to be told that the person is back, and keeps what is typed", async () => {
  const { sent, type, fail, saver, draft } = start();
  fail(401, "not_signed_in");
  type("a");
  await saver.flush();
  type("ab");
  await pass(120_000);
  expect(sent).toHaveLength(1);
  expect(saver.state()).toMatchObject({ is: "signed_out", locked: false });
  expect(draft()?.text).toBe("ab");
  saver.retry();
  await pass(0);
  expect(sent).toEqual([
    ["a", 1],
    ["a", 1],
    ["ab", 2],
  ]);
});

test("open elsewhere now: what is typed until a pause is kept as a version, and then it is locked", async () => {
  const { sent, aside, type, fail, saver, draft } = start();
  fail(409, "moved_elsewhere");
  type("a");
  await pass(2000);
  expect(saver.state()).toMatchObject({ is: "moved", locked: false, version: null });
  for (const more of ["ab", "abc", "abcd"]) {
    type(more);
    await pass(1000);
  }
  expect(aside).toEqual([]);
  expect(draft()?.text).toBe("abcd");
  await pass(600);
  expect(aside).toEqual(["abcd"]);
  expect(saver.state()).toMatchObject({ is: "moved", locked: true, version });
  expect(draft()).toBeUndefined();
  await pass(60_000);
  expect(sent).toHaveLength(1);
});

test("changed elsewhere, with no connection just then: the draft stays until the version is there", async () => {
  const { aside, type, fail, failAside, saver, draft } = start();
  fail(409, "changed_since");
  failAside(0, "offline");
  failAside(401, "not_signed_in");
  type("a");
  await pass(2000 + 1500);
  expect(saver.state()).toMatchObject({ is: "changed", locked: true, version: null });
  expect(draft()?.text).toBe("a");
  await pass(2000);
  expect(saver.state().is).toBe("signed_out");
  expect(draft()?.text).toBe("a");
  saver.retry();
  await pass(0);
  expect(aside).toEqual(["a", "a", "a"]);
  expect(saver.state()).toMatchObject({ is: "changed", version });
  expect(draft()).toBeUndefined();
});

test("a key that comes while the version is being kept is in another one", async () => {
  const { aside, type, fail, saver } = start();
  fail(409, "changed_since");
  type("a");
  await pass(2000 + 1500 - 1);
  const kept = saver.flush();
  type("ab");
  await kept;
  await pass(2000);
  expect(aside).toEqual(["a", "ab"]);
  expect(saver.state().version).toEqual(version);
});

test("deleted: kept as a version. Gone for good: the draft stays", async () => {
  const one = start();
  one.fail(409, "in_trash");
  one.type("a");
  await pass(4000);
  expect(one.saver.state()).toMatchObject({ is: "refused", code: "in_trash", version });

  // It may have gone into another piece, which only this tells.
  const joined = start();
  joined.fail(404, "not_found");
  joined.type("a");
  await pass(5_000);
  expect(joined.saver.state()).toMatchObject({ is: "refused", code: "not_found", version });
  expect(joined.draft()).toBeUndefined();

  for (const [first, then] of [
    ["not_found", "not_found"],
    ["moved_elsewhere", "not_found"],
  ] as const) {
    const two = start();
    two.fail(first === "not_found" ? 404 : 409, first);
    two.failAside(404, then);
    two.type("a");
    await pass(60_000);
    expect(two.saver.state()).toMatchObject({ is: "refused", code: "not_found", ended: true });
    expect(two.aside).toHaveLength(1);
    expect(two.draft()?.text).toBe("a");
    expect(two.sent).toHaveLength(1);
  }
});

for (const [status, code] of [
  [422, "bad_text"],
  [413, "too_large"],
  [422, "invalid_request"],
  [405, "method_not_allowed"],
  [409, "some_new_code"],
] as const)
  test(`${code} is said, keeps the draft, and is tried again once the text is another`, async () => {
    const { sent, type, fail, saver, draft, states } = start();
    fail(status, code);
    fail(status, code);
    type("bad");
    await saver.flush();
    await pass(60_000);
    expect(sent).toHaveLength(1);
    expect(saver.state()).toMatchObject({ is: "refused", code, locked: false });
    expect(draft()?.text).toBe("bad");
    type("bad too");
    await pass(2000);
    // It says so all the while, and does not blink.
    expect(states.slice(2)).toEqual(["refused"]);
    type("good");
    await pass(2000);
    expect(sent.at(-1)).toEqual(["good", 1]);
    expect(saver.state().is).toBe("saved");
    expect(draft()).toBeUndefined();
  });

test("where nothing can be kept here, it says so, and saves all the same", async () => {
  const { sent, type, saver, drafts } = start();
  const { put } = drafts;
  drafts.put = () => Promise.reject(new Error("full"));
  type("a");
  await pass(500);
  expect(saver.state()).toMatchObject({ is: "waiting", kept: false });
  await pass(1500);
  expect(sent).toHaveLength(1);
  expect(saver.state()).toMatchObject({ is: "saved", kept: false });
  drafts.put = put;
  type("ab");
  await pass(500);
  expect(saver.state()).toMatchObject({ is: "waiting", kept: true });
});

test("words brought back from a draft are sent like any others", async () => {
  const { sent, saver, draft } = start({ text: text("old"), at: 5, isKept: true });
  expect(saver.state().is).toBe("waiting");
  await pass(0);
  expect(sent).toEqual([["old", 1]]);
  expect(saver.state().is).toBe("saved");
  expect(draft()).toBeUndefined();
});

test("stopped, it keeps its last words and does no more", async () => {
  const { sent, type, saver, draft } = start();
  type("a");
  await saver.stop();
  expect(draft()?.text).toBe("a");
  await pass(60_000);
  expect(sent).toEqual([]);
});

test("the storage works again: it is kept without another key", async () => {
  const { type, fail, saver, drafts, draft } = start();
  for (let at = 0; at < 9; at++) fail(0, "offline");
  const { put } = drafts;
  drafts.put = () => Promise.reject(new Error("full"));
  type("a");
  await pass(3_000);
  expect(saver.state().kept).toBe(false);
  expect(saver.isAtRisk()).toBe(true);
  drafts.put = put;
  await pass(12_000);
  expect(saver.state().kept).toBe(true);
  expect(saver.isAtRisk()).toBe(false);
  expect(draft()?.text).toBe("a");
});

test("each draft counts on, so that the newest of them is known without a clock", async () => {
  const { type, drafts, saver } = start();
  type("a");
  await pass(400);
  const first = drafts.all.get("mine");
  vi.setSystemTime(0); // the clock is put back
  type("ab");
  expect(saver.isAtRisk()).toBe(false);
  const last = drafts.last.get("mine");
  expect(wordsOf(last?.text)).toBe("ab");
  expect(last?.count).toBeGreaterThan(first?.count ?? Infinity);
});

test("forgotten, nothing of it is left, and nothing is kept again", async () => {
  const { type, failAside, fail, saver, draft } = start();
  fail(404, "not_found");
  failAside(404, "not_found");
  type("a");
  await pass(6_000);
  saver.forget();
  expect(await saver.flush()).toBe(true);
  expect(await saver.keep()).toBe(true);
  await saver.stop();
  await pass(1_000);
  expect(draft()).toBeUndefined();
  expect(saver.isAtRisk()).toBe(false);
});
