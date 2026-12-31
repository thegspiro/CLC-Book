import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { App } from "../App";
import { subjectsModel } from "../subjects/sample";
import { fakeServer, me } from "../testing";
import { Queue } from "../uploads/queue";
import { file, serve } from "../uploads/sample";
import { photoDrafts } from "./drafts";
import { photo, photosModel, said } from "./sample";

const queues = vi.hoisted((): { now: unknown } => ({ now: null }));
vi.mock("../uploads/queue", async (original) => ({
  ...(await original<object>()),
  uploadsFor: () => queues.now,
}));
beforeEach(() => {
  photoDrafts.forgetHere();
  queues.now = new Queue(serve().server);
});

const site = { public_origin: "https://book.example.org" };
const start = [
  photo(3, { caption: [said("The choir, scanned well")], width: 4000, height: 3000 }),
  photo(2, { caption: [said("A picnic")] }),
  photo(1, { caption: [said("The choir")], file_name: "small.jpg", width: 300, height: 200 }),
];

async function open() {
  history.replaceState(null, "", "/photos/1");
  const model = photosModel(start, {
    2: [{ piece_id: 3, block_id: "a1b2c3d4e5f6", section_id: null }],
  });
  const server = fakeServer({ "GET /me": me, ...subjectsModel().routes, ...model.routes });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("region", { name: "The file" });
  return { ...model, server };
}
const theFile = () => screen.getByRole("region", { name: "The file" });
const press = (name: string | RegExp, where = screen.getByRole("dialog")) => {
  fireEvent.click(within(where).getByRole("button", { name }));
};
const begin = () => {
  press("Use another file for this photo", theFile());
};
const send = (name = "better.jpg") => {
  const input = screen.getByRole("dialog").querySelector("input[type=file]");
  fireEvent.change(input as Element, { target: { files: [file(name, 9)] } });
};

const USE = "POST /photos/1/files";
const compare = (name = "Is this the better file?") => screen.findByRole("dialog", { name });
const inUse = async () => {
  press("Use this file");
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
};

test("a better file is seen beside the first one, and that one can be used again", async () => {
  const { find, server } = await open();
  begin();
  expect(screen.getByRole("dialog").textContent).toContain("wherever it stands in the book");
  send();
  const dialog = await compare();
  expect(within(dialog).getByText("300 by 200 pixels")).toBeTruthy();
  expect(within(dialog).getByText("3,000 by 2,000 pixels")).toBeTruthy();
  const pictures = [...dialog.querySelectorAll("img")].map((one) => one.getAttribute("src"));
  expect(pictures).toEqual([
    "/api/photos/1/file/large?file=a1a1a1a1a1a1",
    "/api/photos/looks/61/large?file=b2b2b2b2b2b2",
  ]);
  expect(dialog.querySelector(".notice")).toBeNull(); // it is better in every way
  expect(server.count(USE)).toBe(0);
  expect(find(1).file_name).toBe("small.jpg");
  await inUse();
  expect(within(theFile()).getByText("better.jpg")).toBeTruthy();
  expect(server.bodies[USE]).toEqual({ upload_id: 1, agreed: false });
  expect(find(1).caption).toEqual([said("The choir")]);
  expect(screen.getByText(/This photo has its new file/)).toBeTruthy();
  const before = await within(theFile()).findByRole("list", { name: "Files it had before" });
  expect(before.textContent).toContain("small.jpg");
  expect(before.textContent).toContain("300 by 200 pixels");
  press("Use again: small.jpg", before);
  expect((await compare()).textContent).toContain("smaller than the one that your photo has now");
  await inUse();
  expect(within(theFile()).getByText("300 by 200 pixels")).toBeTruthy();
  expect(server.bodies[USE]).toEqual({ file_id: 40, agreed: false });
});

test("a file that is smaller or has another shape is used only after a word of it", async () => {
  const { find, sent, server } = await open();
  sent.set(1, { width: 90, height: 140, file_name: "tiny.jpg" });
  begin();
  send("tiny.jpg");
  const dialog = await compare();
  expect(dialog.textContent).toContain("90 by 140 pixels, and not 300 by 200 pixels");
  expect(dialog.textContent).toContain("The other file has another shape.");
  press("Choose another file");
  expect(screen.getByRole("button", { name: "Choose a file" })).toBeTruthy();
  press("Cancel");
  expect([server.count(USE), find(1).file_name]).toEqual([0, "small.jpg"]);
});

test("one that cannot be shown cannot be used", async () => {
  const { find, sent, server } = await open();
  sent.set(1, { state: "faulty", problem: "photo_damaged", width: null, height: null });
  begin();
  send("torn.png");
  const dialog = await compare("This file cannot be used");
  expect(dialog.textContent).toContain("Its file is damaged. So nothing was changed");
  expect(within(dialog).queryByRole("button", { name: "Use this file" })).toBeNull();
  press("Cancel");
  expect([server.count(USE), find(1).file_name]).toEqual([0, "small.jpg"]);
});

test("nothing is said of it before the server has looked", async () => {
  const { server } = await open();
  const LOOK = "POST /photos/1/files/look";
  const answer = server.routes[LOOK] as (body: unknown) => object;
  server.routes[LOOK] = (body) => ({ ...answer(body), state: "waits", width: null, height: null });
  begin();
  send();
  await screen.findByText(/The server is looking at the file/);
  expect(screen.queryByRole("button", { name: "Use this file" })).toBeNull();
  server.routes[LOOK] = answer;
  await screen.findByRole("dialog", { name: "Is this the better file?" }, { timeout: 3_000 });
  expect(server.count(LOOK)).toBe(2);
});

test("a file that is a photo of its own is asked about first", async () => {
  const { find, twice, server } = await open();
  twice.set(1, 3);
  begin();
  send();
  expect((await compare()).textContent).toContain(
    "This file is another of your photos: “The choir, scanned well”",
  );
  expect(find(3).removed).toBe(false);
  press("Cancel");
  expect(find(1).file_name).toBe("small.jpg");
  begin();
  send();
  await compare();
  // Meanwhile somebody has added the same file to the library.
  twice.set(2, 3);
  press("Use this file");
  await screen.findByText(/This file is another of your photos/);
  expect(find(3).removed).toBe(false);
  await inUse();
  expect(within(theFile()).getByText("4,000 by 3,000 pixels")).toBeTruthy();
  expect(server.bodies[USE]).toEqual({ upload_id: 2, agreed: true });
  expect(find(3).removed).toBe(true);
});

test("one is chosen in the library, but not one that is in the book", async () => {
  const { find } = await open();
  begin();
  press("Choose one of your photos");
  const list = await within(screen.getByRole("dialog")).findByRole("list", { name: /^Photos/ });
  // Not the photo itself.
  expect(within(list).getAllByRole("button")).toHaveLength(2);
  press(/A picnic/, list);
  expect((await screen.findByRole("alert")).textContent).toContain("is in the book itself");
  press("Choose one of your photos");
  press(/scanned well/, await within(screen.getByRole("dialog")).findByRole("list"));
  await compare();
  await inUse();
  expect(within(theFile()).getByText("4,000 by 3,000 pixels")).toBeTruthy();
  expect(find(3).removed).toBe(true);
  // And back, which the page says before.
  const before = await within(theFile()).findByRole("list", { name: "Files it had before" });
  press("Use again: small.jpg", before);
  expect((await compare()).textContent).toContain("is put back as well");
  await inUse();
  expect(within(theFile()).getByText("300 by 200 pixels")).toBeTruthy();
  expect(find(3).removed).toBe(false);
});

test("a file that cannot be sent says why, and nothing is changed", async () => {
  const { find } = await open();
  begin();
  const input = screen.getByRole("dialog").querySelector("input[type=file]");
  fireEvent.change(input as Element, { target: { files: [file("empty.jpg", 0)] } });
  expect((await screen.findByRole("alert")).textContent).toContain("There is nothing in this file");
  expect(find(1).file_name).toBe("small.jpg");
});
