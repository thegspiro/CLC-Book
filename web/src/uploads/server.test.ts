import { afterEach, expect, test, vi } from "vitest";
import { fakeServer } from "../testing";
import { uploadServer, within } from "./server";

const never = new AbortController().signal;

afterEach(() => {
  vi.useRealTimers();
});

test("asks as the interface says, for the person whose page it is", async () => {
  const here = { id: 7, received: 0, done: false };
  const site = fakeServer({
    "POST /uploads": here,
    "PUT /uploads/7/file?at=4": { ...here, received: 6, done: true },
    "GET /uploads/7": { ...here, received: 4 },
    "DELETE /uploads/7": null,
  });
  const server = uploadServer("a");
  expect(await server.begin("scan", "made-up.png", 6, "k".repeat(12), never)).toEqual(here);
  expect(site.bodies["POST /uploads"]).toEqual({
    ...{ purpose: "scan", file_name: "made-up.png", bytes: 6, key: "k".repeat(12) },
  });
  expect(await server.put(7, 4, new Uint8Array(2), never)).toMatchObject({ done: true });
  expect(await server.where(7, never)).toBe(4);
  await server.giveUp(7);
  expect(site.names["POST /uploads"]).toBe("a");
  expect(site.names["PUT /uploads/7/file?at=4"]).toBe("a");
  expect(site.names["DELETE /uploads/7"]).toBe("a");
});

test("a name that is far too long is cut, as it is only shown", async () => {
  const site = fakeServer({ "POST /uploads": { id: 7, received: 0, done: false } });
  await uploadServer("a").begin("scan", "x".repeat(5000), 6, "k".repeat(12), never);
  expect((site.bodies["POST /uploads"] as { file_name: string }).file_name).toHaveLength(255);
});

/** Never answers, but gives up when it is told to, as the browser does. */
const hang = (signal: AbortSignal | null | undefined) =>
  new Promise<never>((_, reject) => {
    const stop = () => {
      reject(new DOMException("stopped", "AbortError"));
    };
    if (signal?.aborted) stop();
    signal?.addEventListener("abort", stop);
  });

test("what was called off before is not asked at all", async () => {
  const seen: boolean[] = [];
  const asked = within(1000, AbortSignal.abort(), (signal) => {
    seen.push(signal.aborted);
    return hang(signal);
  });
  await expect(asked).rejects.toThrow();
  expect(seen).toEqual([true]);
});

test("no request can hang for ever, also not the one that asks how much is there", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", (_: string, init?: RequestInit) => hang(init?.signal));
  const failed = expect(uploadServer("a").where(7, never)).rejects.toMatchObject({
    code: "offline",
  });
  await vi.advanceTimersByTimeAsync(31_000);
  await failed;
});
