import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeServer } from "../../testing";
import { photoFacts, type KnownPhoto } from "./facts";

const hall: KnownPhoto = {
  ...{ caption: [{ type: "text", text: "The hall" }], credit: "Photo: Ann Lee" },
  ...{ width: 1200, height: 800, state: "ready", removed: false, file: "a1a1a1a1a1a1" },
};
const shown = (photo_id: number, more: Partial<KnownPhoto> = {}) => ({
  photo_id,
  ...hall,
  ...more,
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

test("all that a text shows is read in one request, and the others each by itself", async () => {
  const server = fakeServer({
    "GET /pieces/3/photos": [shown(1), shown(2)],
    "GET /photos/7": { ...hall, id: 7, note: "Only for us", credit: "Own" },
    "GET /photos/8": { error: "not_found", status: 404 },
  });
  const facts = photoFacts(3);
  await facts.read([1, 2]);
  expect(server.calls).toEqual(["GET /pieces/3/photos"]);
  expect(facts.of(1)).toEqual(hall);
  const tell = vi.fn();
  facts.watch(tell);
  for (const id of [1, 7, 8]) facts.want(id);
  expect(facts.of(7)).toBeNull();
  await wait();
  expect(facts.of(7)).toEqual({ ...hall, credit: "Own" });
  expect(facts.of(8)).toBe("none");
  expect(tell).toHaveBeenCalledTimes(1);
  await wait(300_000);
  expect(server.calls).toHaveLength(4);
});

test("one that is prepared is asked for again, less and less often, until it is there", async () => {
  let is: object[] = [shown(1, { state: "waits" })];
  const server = fakeServer({ "GET /pieces/3/photos": () => is });
  const facts = photoFacts(3);
  // As the place of it does.
  const look = () => {
    const one = facts.of(1);
    if (one !== "none" && one?.state === "waits") facts.again(1);
  };
  const leave = facts.watch(look);
  facts.want(1);
  await wait();
  await wait(60_000);
  const count = server.calls.length;
  expect(count).toBeGreaterThan(4);
  expect(count).toBeLessThan(15);
  is = [shown(1)];
  await wait(60_000);
  expect(facts.of(1)).toEqual(hall);
  const last = server.calls.length;
  await wait(300_000);
  expect(server.calls).toHaveLength(last);
  leave();
});

test("without a connection it goes on trying, and at once when it is asked to", async () => {
  const server = fakeServer({ "GET /pieces/3/photos": { error: "unavailable", status: 503 } });
  const facts = photoFacts(3);
  const leave = facts.watch(() => undefined);
  await facts.read([1]);
  expect(facts.of(1)).toBeNull();
  server.routes["GET /pieces/3/photos"] = [shown(1)];
  facts.refresh();
  await wait();
  expect(facts.of(1)).toEqual(hall);
  // What was written about it since, on another page.
  server.routes["GET /pieces/3/photos"] = [shown(1, { credit: "New" })];
  facts.refresh();
  await wait();
  expect(facts.of(1)).toMatchObject({ credit: "New" });
  // With nobody to see it nothing is asked for.
  leave();
  const { length } = server.calls;
  facts.again(1);
  facts.refresh();
  await wait(300_000);
  expect(server.calls).toHaveLength(length);
  facts.watch(() => undefined);
  facts.want(9);
  server.routes["GET /photos/9"] = hall;
  await wait();
  expect(facts.of(9)).toEqual(hall);
});
