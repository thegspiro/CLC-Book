import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../App";
import { subjectsModel } from "../subjects/sample";
import { fakeServer, me } from "../testing";
import { folder, folderRun, photosModel, some } from "./sample";
import type { Photo } from "./types";

const site = { public_origin: "https://book.example.org" };
const none: Photo[] = [];

afterEach(() => {
  vi.useRealTimers();
});

async function open(set: (now: ReturnType<typeof photosModel>["now"]) => void, start = some) {
  history.replaceState(null, "", "/photos");
  const model = photosModel(start);
  set(model.now);
  const server = fakeServer({ "GET /me": me, ...subjectsModel().routes, ...model.routes });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { level: 1 });
  return { ...model, server };
}
const press = (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
};
const dialog = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "From the server" }));
  return screen.findByRole("dialog", { name: "Photos from the server" });
};
const line = () => screen.findByRole("region", { name: "Photos from the server" });
const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

test("it says how many there are, and what room they need, before anything starts", async () => {
  const { server } = await open(() => undefined, none);
  const shown = await dialog();
  await within(shown).findByText(/2,000 photos are in the folder/);
  expect(shown.textContent).toContain("/mnt/cache/appdata/book/uploads/incoming");
  expect(shown.textContent).toContain("21.2 GB");
  expect(shown.textContent).toContain("300 GB");
  expect(server.calls).not.toContain("POST /photos/folder/take-in");
  expect(screen.getAllByRole("button", { name: "Take them in" })).toHaveLength(1);
});

test("if there is not enough room it says so, and what happens then", async () => {
  await open((now) => {
    now.folder = { ...folder, free: 9_000_000_000, fits: false };
  });
  const shown = await dialog();
  await within(shown).findByText(/There is not enough room for all of them/);
  expect(within(shown).getByRole("button", { name: "Take in what fits" })).toBeTruthy();
});

test("a folder with nothing new in it has no button to begin", async () => {
  const { now } = await open((now) => {
    now.folder = { ...folder, photos: 0, new: 0, bytes: 0, needed: 0 };
  });
  const shown = await dialog();
  await within(shown).findByText(/no photos in the folder yet/);
  expect(screen.queryByRole("button", { name: "Take them in" })).toBeNull();
  now.folder = { ...folder, photos: 12, new: 0, bytes: 0, needed: 0 };
  press("Look again");
  await within(shown).findByText(/All 12 photos in the folder are in the library/);
});

test("it is seen how far it is, and at the end what was not taken in, and why", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { now, server } = await open(() => undefined);
  await dialog();
  fireEvent.click(await screen.findByRole("button", { name: "Take them in" }));
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  expect((await line()).textContent).toContain("Counting the photos");
  now.run = folderRun({ done: 612, new: 612 });
  await later(3_100);
  expect((await line()).textContent).toContain("612 of 2,000");
  expect(within(await line()).getByRole("progressbar")).toHaveProperty("value", 612);
  now.run = folderRun({
    ...{ state: "ended", done: 2_000, new: 1_990, there: 8, not_taken: 2 },
    troubles: [
      { name: "1987/a.jpg", problem: "still_copied" },
      { name: "1987/b.jpg", problem: "not_allowed_to_read" },
    ],
  });
  const read = server.count("GET /photos");
  await later(3_100);
  expect((await line()).textContent).toContain(
    "1,990 photos were taken in. 8 were here already. 2 could not be taken in.",
  );
  expect(server.count("GET /photos")).toBeGreaterThan(read);
  press("Show the list");
  const items = within(await line()).getAllByRole("listitem");
  expect(items[0]?.textContent).toMatch(/^1987\/a\.jpg.*still being copied/);
  expect(items[1]?.textContent).toMatch(/^1987\/b\.jpg.*may not read/);
  const asked = server.count("GET /photos/folder/run");
  await later(30_000);
  expect(server.count("GET /photos/folder/run")).toBe(asked);
  press("Close");
  expect(screen.queryByRole("region", { name: "Photos from the server" })).toBeNull();
});

test("one that goes on already is shown, and can be stopped", async () => {
  const { now } = await open((now) => {
    now.run = folderRun({ done: 40, new: 40 });
  });
  expect((await line()).textContent).toContain("40 of 2,000");
  press("Stop");
  await screen.findByText(/It was stopped\. 40 photos were taken in\./);
  expect(now.run?.state).toBe("stopped");
});

test("one that ran out of room says so, and can be tried again", async () => {
  const { now } = await open((now) => {
    now.run = folderRun({ state: "failed", problem: "no_room", done: 40, new: 40 });
  });
  expect((await line()).textContent).toMatch(/no room left/);
  press("Try again");
  await waitFor(() => {
    expect(now.run?.state).toBe("running");
  });
});

test("one that ended before this visit is not told again on the page", async () => {
  await open((now) => {
    now.run = folderRun({ state: "ended", done: 2_000, new: 2_000 });
  });
  await screen.findByRole("button", { name: "From the server" });
  expect(screen.queryByRole("region", { name: "Photos from the server" })).toBeNull();
  expect((await dialog()).textContent).toBeTruthy();
  await screen.findByText(/The last time, 2,000 photos were taken in\./);
});

test("whoever is no admin is asked for nothing of it", async () => {
  history.replaceState(null, "", "/photos");
  const model = photosModel();
  const who = { ...me, role: "contributor" };
  const server = fakeServer({ "GET /me": who, ...subjectsModel().routes, ...model.routes });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("list", { name: /^Photos/ });
  expect(screen.queryByRole("button", { name: "From the server" })).toBeNull();
  expect(server.calls.filter((call) => call.includes("folder"))).toEqual([]);
});

test("one that ends too early is in the list, though it was taken in", async () => {
  await open((now) => {
    now.run = folderRun({
      ...{ state: "failed", problem: "folder_gone", done: 5, new: 3, not_taken: 2, early: 1 },
      troubles: [
        { name: "a.jpg", problem: "ends_early" },
        { name: "b.jpg", problem: "no_room_for_it" },
      ],
    });
  });
  expect((await line()).textContent).toMatch(/folder .* is not there/);
  expect((await line()).textContent).toContain(
    "3 photos were taken in. 1 file ends too early. 2 could not be taken in.",
  );
  press("Show the list");
  const items = within(await line()).getAllByRole("listitem");
  expect(items[0]?.textContent).toMatch(/^a\.jpg.*ends too early.*copy it.*again/);
  expect(items[1]?.textContent).toMatch(/^b\.jpg.*larger than the room/);
  expect(items[2]?.textContent).toBe("and 1 more");
});

test("the damaged photo can be removed once its file came whole, and put back", async () => {
  const { now } = await open((now) => {
    now.run = folderRun({
      ...{ state: "failed", problem: "no_room", done: 2, new: 1, there: 1 },
      replaced: [{ photo_id: 13, name: "1987/a.jpg" }],
    });
  });
  expect((await line()).textContent).toContain("1 damaged photo can be removed.");
  press("Show the list");
  const item = await within(await line()).findByRole("listitem");
  expect(item.textContent).toMatch(/^1987\/a\.jpg.*damaged.*whole/);
  expect(within(item).getByRole("link", { name: "Look at the damaged one" })).toHaveProperty(
    "pathname",
    "/photos/13",
  );
  now.run = folderRun({ state: "failed", problem: "no_room" });
  fireEvent.click(within(item).getByRole("button", { name: "Remove the damaged one" }));
  await screen.findByText("The damaged photo was removed.");
  expect(now.photos.find(({ id }) => id === 13)?.removed).toBe(true);
  await waitFor(() => {
    expect(screen.queryByText(/1987\/a\.jpg/)).toBeNull();
  });
  press("Undo");
  await waitFor(() => {
    expect(now.photos.find(({ id }) => id === 13)?.removed).toBe(false);
  });
});
