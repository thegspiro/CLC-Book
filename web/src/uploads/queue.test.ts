import { expect, test, vi } from "vitest";
import { ApiError } from "../api";
import { Queue, uploadsFor } from "./queue";
import { file, offline, serve, signedOut } from "./sample";

const shown = (queue: Queue) => queue.now().map(({ name, is }) => `${name} ${is}`);
const until = (queue: Queue, ...wanted: string[]) =>
  vi.waitFor(() => {
    expect(shown(queue)).toEqual(wanted);
  });
const never = new AbortController().signal;

test("many files go one after another, and one that is wrong does not stop the others", async () => {
  const { server, calls } = serve((call) =>
    call === "begin b" ? new ApiError(413, "too_big") : null,
  );
  const queue = new Queue(server);
  const seen: number[] = [];
  queue.subscribe(() => {
    seen.push(queue.now().filter(({ is }) => is === "sending").length);
  });
  queue.add("scan", [file("a"), file("b"), file("c")]);
  expect(shown(queue)).toEqual(["a sending", "b waits", "c waits"]);
  await until(queue, "a done", "b wrong", "c done");
  expect(calls).toEqual(["begin a", "put 1 0", "begin b", "begin c", "put 2 0"]);
  expect(Math.max(...seen)).toBe(1);
  expect(queue.now()).toMatchObject([
    { id: 1, percent: 100, error: null },
    { id: null, percent: 0, error: "too_big" },
    { id: 2, percent: 100 },
  ]);
});

test("tells how far it is, and 100 only when it is done", async () => {
  const { server } = serve();
  const queue = new Queue(server);
  const percents = new Set<number>();
  queue.subscribe(() => {
    for (const { percent, is } of queue.now()) if (is !== "done") percents.add(percent);
  });
  queue.add("scan", [file("a", 9_000_000)]);
  await until(queue, "a done");
  expect([...percents]).toEqual([0, 44, 88]);
});

test("the others wait while there is no connection, or until the person is back", async () => {
  let failure: Error | null = offline;
  const { server } = serve(() => failure);
  const queue = new Queue(server);
  queue.add("scan", [file("a"), file("b")]);
  await until(queue, "a held", "b waits");
  expect(queue.now()[0]?.error).toBe("offline");
  failure = signedOut;
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() => {
    expect(queue.now()[0]?.error).toBe("not_signed_in");
  });
  failure = null;
  queue.goOn();
  await until(queue, "a done", "b done");
});

test("one that was wrong can be tried again, from where it was", async () => {
  let isFull = true;
  const { server, calls } = serve((call) =>
    isFull && call === "put 1 4000000" ? new ApiError(507, "no_room") : null,
  );
  const queue = new Queue(server);
  const [key = 0] = queue.add("scan", [file("a", 5_000_000)]);
  await until(queue, "a wrong");
  isFull = false;
  queue.tryAgain(key);
  await until(queue, "a done");
  expect(calls).toEqual(["begin a", "put 1 0", "put 1 4000000", "put 1 4000000"]);
});

test("any of them can be called off", async () => {
  const { server, calls } = serve((call) => (call === "put 1 0" ? offline : null));
  const queue = new Queue(server);
  const [a = 0, b = 0] = queue.add("scan", [file("a"), file("b"), file("c")]);
  await until(queue, "a held", "b waits", "c waits");
  queue.callOff(b);
  queue.callOff(a);
  queue.callOff(a);
  await until(queue, "c done");
  expect(calls).toEqual(["begin a", "put 1 0", "give up 1", "begin c", "put 2 0"]);
  queue.forgetDone();
  expect(queue.now()).toEqual([]);
});

test("sendFile gives the number of the upload, and leaves nothing in the list", async () => {
  const { server, calls } = serve();
  const queue = new Queue(server);
  const told: string[] = [];
  const sent = [file("a"), file("b")].map((one) =>
    queue.sendFile(
      "scan",
      one,
      ({ name, is, percent }) => told.push(`${name} ${is} ${percent}`),
      never,
    ),
  );
  expect(await Promise.all(sent)).toEqual([1, 2]);
  expect(queue.now()).toEqual([]);
  expect(calls).toEqual(["begin a", "put 1 0", "begin b", "put 2 0"]);
  expect(told.filter((one, n) => one !== told[n - 1])).toEqual([
    ...["a sending 0", "b waits 0", "a sending 0", "a done 100", "b sending 0", "b done 100"],
  ]);
});

test("sendFile fails with the code of what is wrong, or when it is called off", async () => {
  const wrong = serve(() => new ApiError(422, "wrong_kind"));
  const telling = vi.fn();
  await expect(
    new Queue(wrong.server).sendFile("scan", file("a"), telling, never),
  ).rejects.toMatchObject({ code: "wrong_kind" });

  const stop = new AbortController();
  const held = serve((call) => (call === "put 1 0" ? offline : null));
  const queue = new Queue(held.server);
  const sent = queue.sendFile("scan", file("a"), telling, stop.signal);
  await until(queue, "a held");
  stop.abort();
  await expect(sent).rejects.toMatchObject({ name: "AbortError" });
  expect(held.calls.at(-1)).toBe("give up 1");
  await expect(queue.sendFile("scan", file("a"), telling, stop.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(queue.now()).toEqual([]);
});

test("each person has a queue of their own, which outlives the screen", () => {
  expect(uploadsFor("a")).toBe(uploadsFor("a"));
  expect(uploadsFor("a")).not.toBe(uploadsFor("b"));
});
