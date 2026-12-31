import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "../api";
import { Queue } from "../uploads/queue";
import { file, offline, serve, signedOut } from "../uploads/sample";
import { photo } from "./sample";
import { PhotosSending } from "./incoming";
import type { Added } from "./types";

let failure: ((call: string) => Error | null) | null;
let make: (key: string, upload: number) => Promise<Added>;
let ended: string[];
let added: number[];

beforeEach(() => {
  vi.useFakeTimers();
  failure = null;
  [ended, added] = [[], []];
  make = (_, upload) => Promise.resolve({ photo: photo(upload), was_there: false });
});
afterEach(() => {
  vi.useRealTimers();
});

function begin() {
  const store = serve((call) => failure?.(call) ?? null);
  const queue = new Queue(store.server);
  const sending = new PhotosSending(queue, {
    make: (key, upload) => make(key, upload),
    onAdded: ({ photo: { id } }) => added.push(id),
    onEnded: (code) => ended.push(code),
  });
  sending.start();
  const look = () => sending.now().files.map(({ name, is, error }) => ({ name, is, error }));
  return { store, queue, sending, look };
}
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

test("each file becomes a photo, one after another, and is counted", async () => {
  const { sending } = begin();
  sending.add([file("a"), file("b"), file("c")]);
  expect(sending.now()).toMatchObject({ total: 3, added: 0 });
  expect(sending.isSending()).toBe(true);
  await settle();
  expect(added).toEqual([1, 2, 3]);
  expect(sending.now()).toEqual({ files: [], total: 3, added: 3, stopped: 0 });
  expect(sending.isSending()).toBe(false);
  // The next ones are counted by themselves.
  sending.add([file("d")]);
  expect(sending.now()).toMatchObject({ total: 1, added: 0 });
});

test("two thousand files do not all wait in the queue, which tells of each at every step", async () => {
  const { sending, queue } = begin();
  let most = 0;
  queue.subscribe(() => (most = Math.max(most, queue.now().length)));
  sending.add(Array.from({ length: 2000 }, (_, n) => file(`${n}`)));
  await settle();
  expect(added).toHaveLength(2000);
  expect(most).toBeLessThanOrEqual(3);
});

test("one that was there already is named, also if it was removed", async () => {
  make = (_, upload) =>
    Promise.resolve({ photo: photo(upload, { removed: upload === 2 }), was_there: upload < 3 });
  const { sending, look } = begin();
  sending.add([file("a"), file("b"), file("c")]);
  await settle();
  expect(look()).toEqual([
    { name: "a", is: "there", error: null },
    { name: "b", is: "removed", error: null },
  ]);
  expect(sending.now().added).toBe(1);
  expect(sending.isSending()).toBe(false);
  sending.close();
  expect(sending.now()).toEqual({ files: [], total: 0, added: 0, stopped: 0 });
});

test("one that is refused holds up no other, and is tried again only if that can help", async () => {
  failure = (call) =>
    call === "begin a" ? new ApiError(422, "wrong_kind") : call === "begin b" ? noRoom : null;
  const noRoom = new ApiError(507, "no_room");
  const { sending, look } = begin();
  sending.add([file("a"), file("b"), file("c"), file("d")]);
  await settle();
  expect(added).toHaveLength(2);
  expect(look()).toEqual([
    { name: "a", is: "wrong", error: "wrong_kind" },
    { name: "b", is: "wrong", error: "no_room" },
  ]);
  expect(sending.isSending()).toBe(true); // b can still arrive
  failure = null;
  sending.tryAgain();
  await settle();
  expect(look()).toEqual([{ name: "a", is: "wrong", error: "wrong_kind" }]);
  expect(sending.isSending()).toBe(false);
});

test("a file with nothing in it, or that is too large, is not sent at all", async () => {
  const { sending, look, store } = begin();
  const large = file("large");
  Object.defineProperty(large, "size", { value: 500_000_001 });
  sending.add([file("empty", 0), large]);
  await settle();
  expect(look().map(({ error }) => error)).toEqual(["empty_file", "too_big"]);
  expect(store.calls).toEqual([]);
});

test("an answer that is lost is asked for again with the same key", async () => {
  const keys: string[] = [];
  make = (key, upload) => {
    keys.push(key);
    return keys.length === 1
      ? Promise.reject(offline)
      : Promise.resolve({ photo: photo(upload), was_there: false });
  };
  const { sending, look } = begin();
  sending.add([file("a")]);
  await settle();
  expect(look()).toEqual([{ name: "a", is: "held", error: "offline" }]);
  await settle(1_000);
  expect(added).toEqual([1]);
  expect(new Set(keys).size).toBe(1);
  expect(keys).toHaveLength(2);
});

test("when the session has ended it says so once, and goes on when the person is back", async () => {
  let isIn = false;
  make = (_, upload) =>
    isIn ? Promise.resolve({ photo: photo(upload), was_there: false }) : Promise.reject(signedOut);
  const { sending } = begin();
  sending.add([file("a")]);
  await settle();
  expect(ended).toEqual(["not_signed_in"]);
  expect(sending.isSending()).toBe(true);
  isIn = true;
  sending.goOn();
  await settle();
  expect(added).toEqual([1]);
});

test("one or all can be stopped, and nothing is sent after that", async () => {
  failure = () => offline;
  const { sending, queue, look } = begin();
  sending.add([file("a"), file("b"), file("c")]);
  await settle();
  const [first] = sending.now().files;
  sending.stop(first?.key ?? "");
  expect(look().map(({ name }) => name)).toEqual(["b", "c"]);
  sending.stopAll();
  expect(sending.now()).toEqual({ files: [], total: 0, added: 0, stopped: 0 });
  failure = null;
  await settle(60_000);
  expect(queue.now()).toEqual([]);
  expect(added).toEqual([]);
});

test("stopping the rest says how many there are and how many were left out", async () => {
  const { sending } = begin();
  sending.add([file("a")]);
  await settle();
  failure = () => offline;
  sending.add([file("b"), file("c")]);
  await settle();
  sending.stopRest();
  expect(sending.now()).toMatchObject({ files: [], total: 0, stopped: 2 });
  expect(sending.isSending()).toBe(false);
  failure = null;
  await settle(60_000);
  expect(added).toHaveLength(1);
});

test("whoever leaves takes them along", async () => {
  const { sending, store } = begin();
  sending.add([file("a"), file("b")]);
  sending.end();
  await settle();
  expect(added).toEqual([]);
  expect(sending.isSending()).toBe(false);
  expect(store.calls.filter((call) => call.startsWith("begin b"))).toEqual([]);
});
