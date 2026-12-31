import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { App } from "../App";
import { photo, photosModel } from "../photos/sample";
import { fakeServer, me } from "../testing";
import { sample } from "../writing/sample";
import type { WordPhoto, WordPhotos } from "./wordPhotos";

const site = { public_origin: "https://book.example.org" };
const LIST = "GET /imports/in-the-book";
const READ = "GET /imports/7/photos";
const LIBRARY = "POST /imports/7/photos/library";
const TEXT = "POST /imports/7/photos/text";
const file = { id: 7, file_name: "My book.docx" };
const hall = { id: 11, title: "A rented hall", chapter: 1 };

const picture = (n: number, more: Partial<WordPhoto> = {}): WordPhoto => ({
  ...{ n, was_in: "A rented hall", before: `Line ${n} before it.`, after: "And after." },
  ...{ caption: `Picture of ${n}`, credit: "", can_be_shown: true, is_cropped: false },
  ...{ size: "text", width: 3000, height: 2000, photo_id: null, file: null },
  ...{ piece: hall, why: null, is_there: false, was_taken_out: false },
  ...more,
});
const all = (
  pictures: WordPhoto[],
  open: WordPhotos["open"] = [],
  open_with_photos: WordPhotos["open"] = [],
): WordPhotos => ({
  ...{ ...file, pictures, open, open_with_photos },
});

type Routes = Parameters<typeof fakeServer>[0];
function open(answer: Routes[string], more: Routes = {}, path = "/photos/from-word") {
  history.replaceState(null, "", path);
  const { routes } = photosModel([photo(5, { width: 3000, height: 2000 })]);
  const server = fakeServer({
    ...{ "GET /me": me, "GET /outline": sample(), ...routes },
    ...{ [LIST]: { imports: [file] }, [READ]: answer, ...more },
  });
  render(<App origin={site.public_origin} site={site} />);
  return server;
}
const title = () => screen.findByRole("heading", { level: 1, name: "Pictures from Word" });
const row = async (caption: string) => {
  const item = (await screen.findByRole("heading", { level: 3, name: caption })).closest("li");
  if (item === null) throw new Error("no such row");
  return within(item);
};
const press = (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
};
const PUT = "Put them in the library and in the text";
const outline = { ...sample(), can_undo: { id: 9, code: "photos" } };

test("each picture is there with its caption, its credit, its place, and whether it is sharp", async () => {
  open(
    all([
      picture(0, { credit: "Ann Roe" }),
      picture(1, { width: 400, height: 300 }),
      picture(2, { width: 400, height: 300, photo_id: 5, file: "abc", is_there: true }),
      picture(3, { caption: "", width: null, height: null, can_be_shown: false }),
      picture(4, { is_cropped: true }),
    ]),
  );
  await title();
  const first = await row("Picture of 0");
  first.getByText("Ann Roe");
  first.getByText("Sharp enough to print");
  first.getByText(/After “Line 0 before it\.”/);
  expect(first.getByRole("link", { name: "1. A rented hall" }).getAttribute("href")).toBe(
    "/write/11",
  );
  expect(first.getByRole("img").getAttribute("src")).toBe("/api/imports/7/pictures/0");
  (await row("Picture of 1")).getByText("Too small to print well");
  // The photo has a better file by now, and that is the one that counts.
  const better = await row("Picture of 2");
  await waitFor(() => better.getByText("Sharp enough to print"));
  expect(better.getByRole("link", { name: /photo’s page/ }).getAttribute("href")).toBe("/photos/5");
  (await row("Picture 4, no caption")).getByText("Nobody knows yet whether it is sharp");
  (await row("Picture of 4")).getByText(/Word showed only a part of it/);
  screen.getByText(/1 of them is too small to print well/);
});

test("they go to the library in small groups, then into the text in one step, and out again", async () => {
  const pictures = Array.from({ length: 25 }, (_, n) => picture(n));
  const asked: number[][] = [];
  const server = open(all(pictures), {
    [LIBRARY]: (body) => {
      const { numbers } = body as { numbers: number[] };
      asked.push(numbers);
      return { photos: Object.fromEntries(numbers.map((n) => [n, 100 + n])), without: [] };
    },
    [TEXT]: { put: pictures.map(({ n }) => n), open: [], without: [], outline },
  });
  await row("Picture of 0");
  server.routes[READ] = all(pictures.map((one) => ({ ...one, photo_id: 5, is_there: true })));
  fireEvent.click(screen.getAllByRole("button", { name: PUT })[0] as HTMLElement);
  await screen.findByText(/^25 photos are in the text now, each where it stood in Word\./);
  expect(asked.map((one) => one.length)).toEqual([20, 5]);
  expect(server.count(TEXT)).toBe(1);
  await screen.findByText("Nothing is left to put in. 25 are in the text.");
  server.routes["POST /outline/undo"] = { ...sample(), photos_left: 2 };
  press("Undo");
  await screen.findByText(
    "2 photos stay, because they were changed since. Any others are out of the text again. All of them stay in the library.",
  );
  expect(server.bodies["POST /outline/undo"]).toEqual({ step_id: 9 });
});

test("before they are taken out it is said that a chapter is open in another window", async () => {
  const UNDO = "POST /outline/undo";
  const server = open(all([picture(0)]), {
    [LIBRARY]: { photos: { 0: 100 }, without: [] },
    [TEXT]: { put: [0], open: [], without: [], outline },
    [UNDO]: sample(),
  });
  await row("Picture of 0");
  const there = [picture(0, { photo_id: 5, is_there: true })];
  server.routes[READ] = all(there);
  press(PUT);
  await screen.findByText(/^1 photo is in the text now/);
  // It is opened after they were put in.
  const its = { ...hall, mine: true };
  server.routes[READ] = all(there, [], [its, { ...its, id: 99, title: "Another" }]);
  press("Undo");
  const said = await screen.findByText(/^You have “A rented hall” open for writing/);
  expect(said.textContent).toContain("goes to the earlier versions");
  expect(server.count(UNDO)).toBe(0);
  press("Undo all the same");
  await screen.findByText(/^The photos are out of the text again\./);
  expect(server.bodies[UNDO]).toEqual({ step_id: 9 });
});

test("what is not wanted is left out, and what somebody took out is not put in again unasked", async () => {
  const server = open(
    all([picture(0), picture(1), picture(2, { photo_id: 5, was_taken_out: true })]),
    {
      [LIBRARY]: { photos: { 0: 100 }, without: [] },
      [TEXT]: { put: [0], open: [], without: [], outline },
    },
  );
  const tick = async (name: string) =>
    (await row(name)).getByRole<HTMLInputElement>("checkbox", { name: /^Put it in/ });
  expect((await tick("Picture of 0")).checked).toBe(true);
  expect((await tick("Picture of 2")).checked).toBe(false);
  (await row("Picture of 2")).getByText(/^It was taken out of the text/);
  fireEvent.click(await tick("Picture of 1"));
  press(PUT);
  await screen.findByText(/^1 photo is in the text now, where it stood in Word\./);
  expect(server.bodies[LIBRARY]).toEqual({ numbers: [0] });
  expect(server.bodies[TEXT]).toEqual({ numbers: [0] });
});

test("one whose place is not found goes to the library only, and is named", async () => {
  const lost = { piece: null } as const;
  const server = open(
    all([
      picture(0, { ...lost, why: "gone" }),
      picture(1, { ...lost, why: "note" }),
      picture(2, { ...lost, why: "kind" }),
      picture(3, { ...lost, why: "trash", photo_id: 5 }),
      picture(4, { why: "removed", photo_id: 5 }),
    ]),
    { [LIBRARY]: { photos: { 0: 100, 1: 101 }, without: [] } },
  );
  (await row("Picture of 0")).getByText(/^The lines beside it were changed or are gone/);
  (await row("Picture of 1")).getByText(/^It stood in a footnote/);
  (await row("Picture of 2")).getByText(/^It is a kind of drawing that cannot be a photo/);
  (await row("Picture of 3")).getByText(/is in the trash/);
  (await row("Picture of 4")).getByText(/was removed from the library/);
  expect(screen.getAllByRole("checkbox", { name: /^Put it in the library/ })).toHaveLength(2);
  press("Put them in the library");
  await screen.findByText(
    "2 photos are in the library only, because no place was found for them in the text: “Picture of 0”, “Picture of 1”.",
  );
  expect(server.bodies[LIBRARY]).toEqual({ numbers: [0, 1] });
  expect(server.count(TEXT)).toBe(0);
});

test("a chapter that is open is named before, and its photos wait", async () => {
  open(all([picture(0), picture(1)], [{ ...hall, mine: true }]), {
    [LIBRARY]: { photos: { 0: 100, 1: 101 }, without: [] },
    [TEXT]: { put: [0], open: [1], without: [], outline },
  });
  await screen.findByRole("heading", { level: 2, name: "2 of 2 pictures chosen to put in." });
  await screen.findByText(/^You have “A rented hall” open for writing in another window/);
  press(PUT);
  await screen.findByText(
    /^1 photo is in the text now, .* 1 photo waits, because its chapter is open for writing: “A rented hall”\. Close it there, then press the button again\./,
  );
});

test("if it breaks off, what is in the library stays there, and the text is as it was", async () => {
  let calls = 0;
  const server = open(all(Array.from({ length: 25 }, (_, n) => picture(n))), {
    [LIBRARY]: () => {
      calls += 1;
      return calls === 1 ? { photos: {}, without: [] } : { status: 503, error: "unavailable" };
    },
  });
  await row("Picture of 0");
  fireEvent.click(screen.getAllByRole("button", { name: PUT })[0] as HTMLElement);
  await screen.findByText(/20 are in the library already\. The text is as it was/);
  expect(server.count(TEXT)).toBe(0);
});

test("only those that are too small can be shown", async () => {
  open(all([picture(0), picture(1, { width: 400, height: 300 })]));
  await row("Picture of 0");
  fireEvent.click(screen.getByRole("checkbox", { name: "Show only those that are too small" }));
  await row("Picture of 1");
  expect(screen.queryByRole("heading", { level: 3, name: "Picture of 0" })).toBeNull();
});

test("without a Word file, without pictures, and if it cannot be read, that is said", async () => {
  open({}, { [LIST]: { imports: [] } });
  await screen.findByText(/^No Word file is in the book/);
});

test("a file without pictures says so", async () => {
  open(all([]));
  await screen.findByText("There is no picture in “My book.docx”.");
});

test("if they cannot be read, they can be asked for again", async () => {
  const server = open({ status: 503, error: "unavailable" });
  await screen.findByRole("button", { name: "Try again" });
  server.routes[READ] = all([picture(0)]);
  press("Try again");
  await row("Picture of 0");
});

test("the photos lead to it, if a Word file is in the book", async () => {
  open(all([picture(0)]), {}, "/photos");
  const link = await screen.findByRole("link", { name: "Pictures from Word" });
  fireEvent.click(link);
  await title();
});

test("a contributor is not led there", async () => {
  const server = open(all([]), { "GET /me": { ...me, role: "contributor" } }, "/photos");
  await screen.findByRole("heading", { level: 1, name: "Photos" });
  expect(screen.queryByRole("link", { name: "Pictures from Word" })).toBeNull();
  expect(server.count(LIST)).toBe(0);
});
