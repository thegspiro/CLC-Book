import { act, fireEvent, render, screen, within } from "@testing-library/react";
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

test("a better file is sent, and the first one can be used again", async () => {
  const { find, server } = await open();
  begin();
  expect(screen.getByRole("dialog").textContent).toContain("wherever it stands in the book");
  send();
  expect(await within(theFile()).findByText("better.jpg")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(server.bodies["POST /photos/1/files"]).toEqual({ upload_id: 1, agreed: false });
  expect(find(1).caption).toEqual([said("The choir")]);
  expect(screen.getByText(/This photo has its new file/)).toBeTruthy();
  const before = await within(theFile()).findByRole("list", { name: "Files it had before" });
  expect(before.textContent).toContain("small.jpg");
  expect(before.textContent).toContain("300 by 200 pixels");
  press("Use again: small.jpg", before);
  expect(await within(theFile()).findByText("300 by 200 pixels")).toBeTruthy();
  expect(server.bodies["POST /photos/1/files"]).toEqual({ file_id: 40, agreed: false });
});

test("a file that is a photo of its own is asked about first", async () => {
  const { find, twice, server } = await open();
  twice.set(1, 3);
  begin();
  send();
  const dialog = await screen.findByRole("dialog", { name: "This file is another of your photos" });
  expect(dialog.textContent).toContain("The choir, scanned well");
  expect(find(3).removed).toBe(false);
  press("Cancel");
  expect(find(1).file_name).toBe("small.jpg");
  begin();
  twice.set(2, 3);
  send();
  await screen.findByRole("dialog", { name: "This file is another of your photos" });
  await act(async () => {
    press("Use its file here");
    await Promise.resolve();
  });
  expect(await within(theFile()).findByText("4,000 by 3,000 pixels")).toBeTruthy();
  expect(server.bodies["POST /photos/1/files"]).toEqual({ upload_id: 2, agreed: true });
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
  press("Use its file here", await screen.findByRole("dialog"));
  expect((await screen.findByRole("alert")).textContent).toContain("is in the book itself");
  press("Cancel");
  begin();
  press("Choose one of your photos");
  press(/scanned well/, await within(screen.getByRole("dialog")).findByRole("list"));
  press("Use its file here");
  expect(await within(theFile()).findByText("4,000 by 3,000 pixels")).toBeTruthy();
  expect(find(3).removed).toBe(true);
  // And back, which the page says before.
  const before = await within(theFile()).findByRole("list", { name: "Files it had before" });
  press("Use again: small.jpg", before);
  expect(await within(theFile()).findByText("300 by 200 pixels")).toBeTruthy();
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
