import { createHash } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import { ApiError } from "../api";
import { isSameFile, lookAt, PIECE, Sending } from "./sending";
import type { ImportServer } from "./server";
import { sent } from "./sample";
import type { Import } from "./types";

const SIZE = 2_500_000;
const all = Uint8Array.from({ length: SIZE }, (_, index) => index % 251);
const file = (bytes: Uint8Array<ArrayBuffer> = all) => new File([bytes], "My book.docx");
const offline = new ApiError(0, "offline");

/** Keeps the pieces as the server does. `fail` is asked before each. */
function serve(start = 0, fail: (turn: number) => Error | "lost" | null = () => null) {
  const kept = new Uint8Array(SIZE);
  kept.set(all.subarray(0, start));
  const now = { received: start, state: "sending" as Import["state"], turn: 0, id: 7 };
  const at: number[] = [];
  const checked: (string | undefined)[] = [];
  const server = {
    current: () => Promise.resolve(sent({ ...now, bytes: SIZE })),
    put: (_: number, from: number, bytes: Uint8Array, __: AbortSignal, before?: string) => {
      const failure = fail(++now.turn);
      at.push(from);
      checked.push(before);
      if (failure !== null && failure !== "lost") return Promise.reject(failure);
      if (from > now.received) return Promise.reject(new ApiError(409, "wrong_place"));
      const old = kept.subarray(from, Math.min(now.received, from + bytes.length));
      if (old.some((byte, index) => byte !== bytes[index]))
        return Promise.reject(new ApiError(409, "other_file"));
      kept.set(bytes, from);
      now.received = Math.max(now.received, from + bytes.length);
      if (now.received === SIZE) now.state = "reading";
      return failure === "lost" ? Promise.reject(offline) : Promise.resolve(now.received);
    },
  } as unknown as ImportServer;
  return { server, kept, now, at, checked };
}
const begin = (server: ImportServer, what: Blob | null, received = 0, isAgain = false) =>
  new Sending(server, sent({ bytes: SIZE, received, state: "sending" }), what, isAgain);
const end = (sending: Sending, is = "done") =>
  vi.waitFor(() => {
    expect(sending.now().is).toBe(is);
  });

afterEach(() => {
  vi.useRealTimers();
});

test("sends it in pieces, one after another", async () => {
  const { server, kept, at } = serve();
  const sending = begin(server, file());
  sending.go();
  sending.go(); // twice is once
  await end(sending);
  expect(at).toEqual([0, PIECE, 2 * PIECE]);
  expect(kept).toEqual(all);
  expect(sending.now().received).toBe(SIZE);
});

test("goes on by itself after the connection was gone, also if only the answer was lost", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 200 });
  const { server, kept } = serve(0, (turn) =>
    turn === 2 ? "lost" : turn < 5 && turn > 2 ? offline : null,
  );
  const sending = begin(server, file());
  sending.go();
  await end(sending, "waiting");
  expect(sending.now()).toMatchObject({ received: PIECE, error: "offline" });
  await vi.advanceTimersByTimeAsync(20_000);
  await end(sending);
  expect(kept).toEqual(all);
});

test("goes on at once when the device is online again", async () => {
  const { server } = serve(0, (turn) => (turn === 1 ? offline : null));
  const sending = begin(server, file());
  sending.go();
  await end(sending, "waiting");
  window.dispatchEvent(new Event("online"));
  await end(sending);
});

test("asks where to go on when the server has less than was thought", async () => {
  const { server, now, at } = serve();
  const sending = begin(server, file(), 2 * PIECE);
  now.received = PIECE;
  sending.go();
  await end(sending);
  expect(at).toEqual([2 * PIECE, PIECE, 2 * PIECE]);
});

test("a file that was chosen again begins with the last piece that is there", async () => {
  const { server, at, kept, checked } = serve(PIECE + 5, (turn) => (turn === 1 ? offline : null));
  const sending = begin(server, file(), PIECE + 5, true);
  sending.go();
  await end(sending, "waiting");
  window.dispatchEvent(new Event("online"));
  await end(sending);
  expect(at.slice(0, 2)).toEqual([5, 5]);
  expect(kept).toEqual(all);
  // What stands before it is compared by its sum, until the server has answered once.
  const sum = createHash("sha256").update(all.subarray(0, 5)).digest("hex");
  expect(checked).toEqual([sum, sum, undefined, undefined]);
});

test("another file is noticed, and nothing more of it is sent", async () => {
  const { server, at } = serve(PIECE);
  const sending = begin(server, file(all.map((byte) => byte + 1)), PIECE, true);
  sending.go();
  await end(sending, "stopped");
  expect(sending.now().error).toBe("other_file");
  expect(at).toEqual([0]);
});

test("with all of it there, an empty piece ends it without the file", async () => {
  const { server, at, now } = serve(SIZE);
  const sending = begin(server, null, SIZE);
  sending.go();
  await end(sending);
  expect(at).toEqual([SIZE]);
  expect(now.state).toBe("reading");
});

test("stops when there is no room, and waits for whoever is signed out", async () => {
  let failure: Error | null = new ApiError(507, "no_room");
  const { server } = serve(0, () => failure);
  const sending = begin(server, file());
  sending.go();
  await end(sending, "stopped");
  failure = new ApiError(401, "not_signed_in");
  await Promise.resolve();
  sending.go();
  await end(sending, "paused");
  failure = null;
  await Promise.resolve();
  sending.go();
  await end(sending);
});

test("a file that is gone from the device is not tried for ever", async () => {
  const gone = file();
  gone.slice = () => ({ arrayBuffer: () => Promise.reject(new Error("gone")) }) as unknown as Blob;
  const sending = begin(serve().server, gone);
  sending.go();
  await end(sending, "stopped");
  expect(sending.now().error).toBe("file_changed");
});

test("what is no Word file is known before it is sent", async () => {
  const beginning = (...bytes: number[]) => new File([new Uint8Array(bytes)], "x.docx");
  expect(await lookAt(beginning(0x50, 0x4b, 3, 4, 0))).toBeNull();
  expect(await lookAt(beginning(0xd0, 0xcf, 0x11, 0xe0, 0))).toBe("old_or_locked");
  expect(await lookAt(beginning(0x25, 0x50, 0x44, 0x46))).toBe("not_word");
  expect(await lookAt(beginning())).toBe("not_word");
  expect(await lookAt({ size: 100_000_001 } as File)).toBe("too_big");
});

test("the same file has the same size and name, as the server keeps names", () => {
  const begun = sent({ bytes: 4, file_name: "My book.docx" });
  const named = (name: string, size = 4) => new File([new Uint8Array(size)], name);
  expect(isSameFile(named("My \u200ebook.docx"), begun)).toBe(true);
  expect(isSameFile(named("My book.docx", 5), begun)).toBe(false);
  expect(isSameFile(named("My book 2.docx"), begun)).toBe(false);
});
