import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../App";
import { SessionProvider, useSession } from "../session";
import { subjectsModel } from "../subjects/sample";
import { SubjectsProvider } from "../subjects/SubjectsProvider";
import { fakeServer, me } from "../testing";
import { Queue } from "../uploads/queue";
import { file, serve } from "../uploads/sample";
import { useOnce } from "../useOnce";
import { PhotosProvider } from "./PhotosProvider";
import { photo, photosModel, said, some } from "./sample";
import type { Photo, Short } from "./types";
import { Wall } from "./Wall";

const queues = vi.hoisted((): { now: unknown } => ({ now: null }));
vi.mock("../uploads/queue", async (original) => ({
  ...(await original<object>()),
  uploadsFor: () => queues.now,
}));
beforeEach(() => {
  queues.now = new Queue(serve().server);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const site = { public_origin: "https://book.example.org" };

async function open(start: Photo[] = some, who: object = me) {
  history.replaceState(null, "", "/photos");
  const model = photosModel(start);
  const server = fakeServer({ "GET /me": who, ...subjectsModel().routes, ...model.routes });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { level: 1 });
  return { ...model, server };
}

const list = () => screen.findByRole("list", { name: /^Photos/ });
const tiles = async (role = "link") => within(await list()).getAllByRole(role);
const names = async (role?: string) => (await tiles(role)).map((one) => one.textContent);
const search = (words: string) => {
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: words } });
};
const show = (value: string) => {
  fireEvent.change(screen.getByLabelText("Show"), { target: { value } });
};
const choose = (...files: File[]) => {
  fireEvent.change(document.querySelector("input[type=file]") as Element, { target: { files } });
};

test("an empty library says what it is for, with one main button", async () => {
  await open([]);
  expect(await screen.findByText(/Add all of them at once/)).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Add photos" })).toHaveLength(1);
  expect(screen.queryByRole("searchbox")).toBeNull();
});

test("the wall has the newest first, each with its caption or else the name of its file", async () => {
  await open();
  expect(await names()).toEqual([
    "No caption yet: scan 17.jpg",
    "Being preparedNo caption yet: scan 16.jpg",
    "The choir in front of the old hall",
    "No caption yet: scan 14.jpg",
    "Cannot be shown. Its file is damaged.No caption yet: scan 13.jpg",
    "A picnic by the river",
  ]);
  expect(screen.getByText("6 photos")).toBeTruthy();
  const [first] = await tiles();
  expect(first?.getAttribute("href")).toBe("/photos/17");
  const picture = first?.querySelector("img");
  expect(picture?.getAttribute("src")).toBe("/api/photos/17/file/small?file=a1a1a1a1a1a1");
  expect(picture?.getAttribute("loading")).toBe("lazy");
  expect([picture?.width, picture?.height]).toEqual([1200, 800]);
});

test("words and what is shown narrow it, and all come back", async () => {
  await open();
  await list();
  search("tom 1951");
  expect(await names()).toEqual(["The choir in front of the old hall"]);
  expect(screen.getByText("1 of 6 photos")).toBeTruthy();
  search("");
  show("no_caption");
  expect(await tiles()).toHaveLength(4);
  await waitFor(() => {
    expect(screen.getByRole("option", { name: "Not used yet (5)" })).toBeTruthy();
  });
  show("in_book");
  expect(await names()).toEqual(["The choir in front of the old hall"]);
  search("picnic");
  expect(screen.getByText("No photo has all of these words.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show all" }));
  expect(await tiles()).toHaveLength(6);
  show("removed");
  expect(await names()).toEqual(["Taken out"]);
});

test("only one photo is reached with Tab, and the arrows lead to the others", async () => {
  await open();
  const all = await tiles();
  vi.spyOn(window, "getComputedStyle").mockReturnValue({
    gridTemplateColumns: "10px 10px 10px 10px",
  } as CSSStyleDeclaration);
  const stops = () => all.filter((one) => one.tabIndex === 0);
  expect(stops()).toEqual([all[0]]);
  act(() => all[0]?.focus());
  const press = (key: string) => fireEvent.keyDown(document.activeElement as Element, { key });
  press("ArrowRight");
  expect(document.activeElement).toBe(all[1]);
  press("ArrowDown");
  expect(document.activeElement).toBe(all[5]);
  press("Home");
  expect(document.activeElement).toBe(all[0]);
  press("End");
  expect(document.activeElement).toBe(all[5]);
  expect(stops()).toEqual([all[5]]);
});

test("a picture that does not come is asked for again, and then waits with the list", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { put, server } = await open([photo(5)]);
  const picture = () => document.querySelector(".photo-wall img");
  await list();
  fireEvent.error(picture() as Element);
  // Its copy was lost, and is made again.
  put(5, { state: "waits" });
  await act(() => vi.advanceTimersByTimeAsync(2_100));
  expect(await screen.findByText("Being prepared")).toBeTruthy();
  put(5, { state: "ready" });
  await act(() => vi.advanceTimersByTimeAsync(4_100));
  expect(picture()).toBeTruthy();
  const asked = server.count("GET /photos");
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(server.count("GET /photos")).toBe(asked); // nothing is waited for any more
});

test("many pictures that do not come are asked for again one after another, and the list once or twice", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { server } = await open(Array.from({ length: 60 }, (_, at) => photo(at + 1)));
  await list();
  const before = server.count("GET /photos");
  const pictures = [...document.querySelectorAll(".photo-wall img")];
  expect(pictures).toHaveLength(60);
  for (const one of pictures) fireEvent.error(one);
  const again = () => pictures.filter((one) => !one.isConnected).length;
  await act(() => vi.advanceTimersByTimeAsync(700));
  expect(again()).toBe(0);
  await act(() => vi.advanceTimersByTimeAsync(700));
  expect(again()).toBeGreaterThan(5);
  expect(again()).toBeLessThan(55);
  await act(() => vi.advanceTimersByTimeAsync(900));
  expect(again()).toBe(60);
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  const asked = server.count("GET /photos") - before;
  expect(asked).toBeGreaterThan(0);
  expect(asked).toBeLessThanOrEqual(2);
});

test("photos are added, and said to be here already if they are", async () => {
  const { twice } = await open();
  twice.set(2, 12);
  twice.set(3, 11);
  await list();
  choose(file("new.jpg"), file("again.jpg"), file("back.jpg"));
  expect(await screen.findByText("1 photo was added. 2 were here already.")).toBeTruthy();
  expect((await names())[0]).toBe("Being preparedNo caption yet: scan 18.jpg");
  fireEvent.click(screen.getByRole("button", { name: "Show the list" }));
  expect(screen.getByText(/^This one was in the library already/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Put back back.jpg" }));
  await waitFor(async () => {
    expect(await names()).toContain("Taken out");
  });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("region", { name: "Photos on their way" })).toBeNull();
});

test("signing out asks while photos are on their way", async () => {
  const { server } = await open();
  await list();
  let arrive: (value: object) => void = () => undefined;
  server.routes["POST /photos"] = () => new Promise<object>((resolve) => (arrive = resolve));
  choose(file("a.jpg"));
  await waitFor(() => {
    expect(server.count("POST /photos")).toBe(1);
  });
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(screen.getByRole("dialog", { name: "Files are still being sent" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Stay here" }));
  await act(async () => {
    arrive({ photo: photo(18), was_there: false });
    await Promise.resolve();
  });
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
});

test("files are let go of over the page, and nothing else is taken", async () => {
  await open();
  await list();
  const drag = (type: string, types: string[], files: File[] = []) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    fireEvent(window, Object.assign(event, { dataTransfer: { types, files, items: [] } }));
    return event.defaultPrevented;
  };
  expect(drag("dragover", ["text/plain"])).toBe(false);
  expect(screen.queryByText("Let go to add these photos")).toBeNull();
  expect(drag("dragover", ["Files"])).toBe(true);
  expect(screen.getByText("Let go to add these photos")).toBeTruthy();
  expect(drag("drop", ["Files"], [file("dropped.jpg")])).toBe(true);
  expect(screen.queryByText("Let go to add these photos")).toBeNull();
  expect(await screen.findByText("1 photo was added.")).toBeTruthy();
});

test("a reviewer has no such page and no link to it, and nothing is asked for", async () => {
  const { server } = await open(some, { ...me, role: "reviewer" });
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("There is no page here");
  expect(screen.queryByRole("link", { name: "Photos" })).toBeNull();
  expect(server.calls).not.toContain("GET /photos");
});

test("without a connection it says so, and tries again", async () => {
  history.replaceState(null, "", "/photos");
  const { routes } = photosModel();
  const server = fakeServer({
    ...{ "GET /me": me, ...subjectsModel().routes, ...routes },
    "GET /photos": { status: 503, error: "busy" },
  });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("alert");
  Object.assign(server.routes, routes);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await tiles()).toHaveLength(6);
});

test("two thousand photos are looked through soon", async () => {
  const many = Array.from({ length: 2000 }, (_, n) =>
    photo(2000 - n, { file_name: "x.jpg", caption: n % 2 === 0 ? [said(`Picnic ${n}`)] : [] }),
  );
  await open(many);
  await list();
  const start = performance.now();
  search("picnic 1998");
  await waitFor(async () => {
    expect(await tiles()).toHaveLength(1);
  });
  expect(performance.now() - start).toBeLessThan(1_500);
});

test("in a dialog a press chooses one, and the page keeps what it was narrowed to", async () => {
  const chosen: Short[] = [];
  const model = photosModel();
  fakeServer({ "GET /me": me, ...subjectsModel().routes, ...model.routes });
  function Harness() {
    const { state, load } = useSession();
    const [isOpen, setOpen] = useState(true);
    useOnce(load);
    if (state.status !== "in") return null;
    return (
      <SubjectsProvider>
        <PhotosProvider>
          {isOpen && (
            <Wall
              onChoose={(one) => {
                chosen.push(one);
                setOpen(false);
              }}
            />
          )}
        </PhotosProvider>
      </SubjectsProvider>
    );
  }
  render(
    <MemoryRouter>
      <SessionProvider>
        <Harness />
      </SessionProvider>
    </MemoryRouter>,
  );
  // Without the one that cannot be shown, and none that was removed can be looked for.
  expect(await tiles("button")).toHaveLength(5);
  expect(screen.queryByRole("option", { name: /^Removed/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Add photos" })).toBeTruthy();
  search("choir");
  fireEvent.click((await tiles("button"))[0] as Element);
  expect(chosen.map(({ id }) => id)).toEqual([15]);
  expect(chosen[0]).toMatchObject({ width: 1200, words: "The choir in front of the old hall" });
  cleanup();
});

test("the field for files outlives the first photo, so that what is chosen in it arrives", async () => {
  await open([]);
  await screen.findByText(/Add all of them at once/);
  const input = document.querySelector("input[type=file]");
  choose(file("one.jpg"));
  await waitFor(async () => {
    expect(await names()).toHaveLength(1);
  });
  expect(document.querySelectorAll("input[type=file]")).toHaveLength(1);
  expect(document.querySelector("input[type=file]")).toBe(input);
  fireEvent.change(input as Element, { target: { files: [file("two.jpg")] } });
  await waitFor(async () => {
    expect(await names()).toHaveLength(2);
  });
});

test("Stop asks first, and then says what has arrived", async () => {
  const { server } = await open([]);
  server.routes["POST /photos"] = () => new Promise<object>(() => undefined);
  await screen.findByText(/Add all of them at once/);
  choose(file("one.jpg"), file("two.jpg"), file("three.jpg"));
  fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText(/of 3 are here, and stay/)).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Stop" }));
  expect(await screen.findByText(/left out, as you stopped/)).toBeTruthy();
});
