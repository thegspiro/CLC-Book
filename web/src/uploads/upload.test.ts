import { afterEach, expect, test, vi } from "vitest";
import { ApiError } from "../api";
import { file, offline, serve, signedOut } from "./sample";
import { PIECE, Upload } from "./upload";

const SIZE = PIECE * 2 + 500;
const end = (upload: Upload, is = "done") =>
  vi.waitFor(() => {
    expect(upload.now().is).toBe(is);
  });
/** Not with toEqual(), which takes seconds for so many bytes. */
const isWhole = async (kept: Uint8Array | undefined, what: File) =>
  kept !== undefined && Buffer.from(kept).equals(Buffer.from(await what.arrayBuffer()));

afterEach(() => {
  vi.useRealTimers();
});

test("is begun, and sent in pieces", async () => {
  const { server, all, calls } = serve();
  const what = file("a.png", SIZE);
  const upload = new Upload(server, "scan", what);
  upload.go();
  await end(upload);
  expect(calls).toEqual(["begin a.png", "put 1 0", `put 1 ${PIECE}`, `put 1 ${2 * PIECE}`]);
  expect(await isWhole(all[0]?.kept, what)).toBe(true);
  expect(upload.id).toBe(1);
});

test("goes on by itself, in smaller pieces, when the connection was gone", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 200 });
  let turn = 0;
  const { server, all, calls } = serve(() => {
    turn += 1;
    return turn === 1 || turn === 4 ? "lost" : turn === 5 ? offline : null;
  });
  const what = file("a.png", SIZE);
  const upload = new Upload(server, "scan", what);
  upload.go();
  await end(upload, "waiting");
  await vi.advanceTimersByTimeAsync(20_000);
  await end(upload);
  expect(all).toHaveLength(1); // the key is the same
  expect(await isWhole(all[0]?.kept, what)).toBe(true);
  // A slow connection may never carry a large piece in time.
  expect(calls).toContain("put 1 1000000");
});

test("begins again if the server gave it up meanwhile, but not for ever", async () => {
  let isGone = false;
  const { server, all, calls } = serve((call) => {
    if (call === `put 1 ${PIECE}` && !isGone) {
      isGone = true;
      const [one] = all;
      if (one) Object.assign(one, { isGivenUp: true, kept: new Uint8Array() });
    }
    return null;
  });
  const what = file("a.png", SIZE);
  const upload = new Upload(server, "scan", what);
  upload.go();
  await end(upload);
  expect(await isWhole(all[0]?.kept, what)).toBe(true);
  expect(calls.filter((call) => call === "begin a.png")).toHaveLength(2);

  const gone = new ApiError(404, "not_found");
  const never = serve((call) => (call.startsWith("put") ? gone : null));
  const hopeless = new Upload(never.server, "scan", what);
  hopeless.go();
  await end(hopeless, "stopped");
  expect(hopeless.now().error).toBe("not_found");
  expect(never.calls).toHaveLength(4);
});

test("asks where to go on when the server has less than was thought", async () => {
  let isLess = false;
  const { server, all, calls } = serve((call) => {
    if (call === `put 1 ${PIECE}` && !isLess) {
      isLess = true;
      if (all[0]) all[0].kept = all[0].kept.slice(0, 1000);
    }
    return null;
  });
  const what = file("a.png", SIZE);
  const upload = new Upload(server, "scan", what);
  upload.go();
  await end(upload);
  expect(calls).toContain("where 1");
  expect(calls).toContain("put 1 1000");
  expect(await isWhole(all[0]?.kept, what)).toBe(true);
});

test("with all of it there, an empty piece ends it", async () => {
  const { server } = serve();
  const put = vi.fn(server.put);
  const whole = { id: 1, received: 10, done: false };
  const begin = () => Promise.resolve(whole);
  put.mockResolvedValueOnce({ ...whole, done: true });
  const upload = new Upload({ ...server, begin, put }, "scan", file("a.png"));
  upload.go();
  await end(upload);
  expect(put.mock.calls[0]?.slice(0, 3)).toEqual([1, 10, new Uint8Array()]);
});

test("waits for whoever is signed out, and stops at what does not pass", async () => {
  let failure: Error | null = signedOut;
  const { server } = serve(() => failure);
  const upload = new Upload(server, "scan", file("a.png"));
  upload.go();
  await end(upload, "paused");
  failure = new ApiError(507, "no_room");
  upload.go();
  await end(upload, "stopped");
  expect(upload.now().error).toBe("no_room");
  failure = null;
  upload.go();
  await end(upload);
});

test("a fault of the server is not tried for ever, as others may wait behind it", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 200 });
  const { server } = serve(() => new ApiError(500, "server_error"));
  const upload = new Upload(server, "scan", file("a.png"));
  upload.go();
  await end(upload, "waiting");
  await vi.advanceTimersByTimeAsync(60_000);
  await end(upload, "stopped");
  expect(upload.now().error).toBe("server_error");
});

test("a file that is not the one that was begun is begun anew at the next try", async () => {
  let isOther = true;
  const { server, all, calls } = serve((call) =>
    isOther && call === `put 1 ${PIECE}` ? new ApiError(409, "other_file") : null,
  );
  const what = file("a.png", SIZE);
  const upload = new Upload(server, "scan", what);
  upload.go();
  await end(upload, "stopped");
  expect(upload.now().error).toBe("other_file");
  expect(all[0]?.isGivenUp).toBe(true);
  isOther = false;
  calls.length = 0;
  upload.go();
  await end(upload);
  expect(calls.slice(0, 2)).toEqual(["begin a.png", "put 2 0"]);
  expect(upload.id).toBe(2);
  expect(await isWhole(all[1]?.kept, what)).toBe(true);
});

test("called off while it asks where to go on, nothing more is sent", async () => {
  const { server, calls } = serve((call) =>
    call.startsWith("put") ? new ApiError(409, "wrong_place") : null,
  );
  let answer: (received: number) => void = () => undefined;
  const where = vi.fn(
    () =>
      new Promise<number>((resolve) => {
        answer = resolve;
      }),
  );
  const upload = new Upload({ ...server, where }, "scan", file("a.png"));
  upload.go();
  await vi.waitFor(() => {
    expect(where).toHaveBeenCalled();
  });
  upload.cancel();
  answer(0);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(calls).toEqual(["begin a.png", "put 1 0", "give up 1"]);
});

test("called off while a piece is on its way, it is not begun again", async () => {
  const { server, calls } = serve();
  let fail: (why: Error) => void = () => undefined;
  const put = vi.fn(
    () =>
      new Promise<never>((_, reject) => {
        fail = reject;
      }),
  );
  const upload = new Upload({ ...server, put }, "scan", file("a.png"));
  upload.go();
  await vi.waitFor(() => {
    expect(put).toHaveBeenCalled();
  });
  upload.cancel();
  fail(new ApiError(404, "not_found"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(calls).toEqual(["begin a.png", "give up 1"]);
});

test("called off, it is given up on the server too, unless it is done", async () => {
  const { server, calls } = serve((call) => (call.startsWith("put") ? offline : null));
  const upload = new Upload(server, "scan", file("a.png"));
  upload.go();
  await end(upload, "waiting");
  upload.cancel();
  upload.go();
  expect(calls).toEqual(["begin a.png", "put 1 0", "give up 1"]);

  const other = serve();
  const done = new Upload(other.server, "scan", file("a.png"));
  done.go();
  await end(done);
  done.cancel();
  expect(other.calls).toEqual(["begin a.png", "put 1 0"]);
});
