import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { App } from "../App";
import { cafe, gone, news, rivers, some, sourcesModel } from "../sources/sample";
import type { Source } from "../sources/types";
import { forgetHere } from "../sources/drafts";
import { fakeServer, me } from "../testing";

const site = { public_origin: "https://book.example.org" };

async function open(start: Source[] = some, who: object = me) {
  history.replaceState(null, "", "/sources");
  const model = sourcesModel(start);
  const server = fakeServer({ "GET /me": who, ...model.routes });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { name: "Sources" });
  return { ...model, server };
}

const titles = () => {
  const table = screen.queryByRole("table", { name: "Sources" });
  if (table === null) return [];
  return within(table)
    .getAllByRole("link")
    .map((link) => link.textContent);
};
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const search = (words: string) => {
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: words } });
};
const chapel = "The café that was a chapel";

test("an empty list says what it is for, with one main button", async () => {
  await open([]);
  expect(screen.getByText(/This is the list of the books/)).toBeTruthy();
  expect(document.querySelectorAll(".button-main")).toHaveLength(1);
  expect(screen.queryByRole("searchbox")).toBeNull();
});

test("the list has the author, title, kind, and year of each, and a count", async () => {
  await open();
  expect(titles()).toEqual(["A History of Rivers", "Interview by Ann Doe", chapel, "River News"]);
  const row = screen.getByRole("row", { name: /History/ });
  const cells = within(row).getAllByRole("cell");
  expect(cells.map((cell) => cell.textContent)).toEqual([
    ...["Doe, Ann, and Bo Roe", "A History of Rivers", "Book", "1987"],
  ]);
  expect(screen.getByText("4 sources")).toBeTruthy();
});

test("typing narrows it at once, as does the kind, and all come back", async () => {
  await open();
  search("cafe");
  expect(titles()).toEqual([chapel]);
  expect(screen.getByText("1 source of 4")).toBeTruthy();
  search("nothing like it");
  expect(screen.getByText("No source has all of these words.")).toBeTruthy();
  click("Show all sources");
  expect(titles()).toHaveLength(4);
  fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "magazine" } });
  expect(titles()).toEqual(["River News"]);
  search("cafe");
  expect(screen.getByText("No source of this kind has all of these words.")).toBeTruthy();
});

test("the search is still there after looking at a source", async () => {
  await open();
  search("river");
  fireEvent.click(screen.getByRole("link", { name: "River News" }));
  await screen.findByRole("heading", { name: "River News" });
  fireEvent.click(screen.getByRole("link", { name: "All sources" }));
  expect(screen.getByRole("searchbox")).toHaveProperty("value", "river");
});

test("a removed source can be put back from the fold", async () => {
  const { now } = await open();
  click("Removed");
  click("Put back Letter to Poe");
  await waitFor(() => {
    expect(document.activeElement?.textContent).toBe("Letter to Poe");
  });
  expect(titles()).toContain("Letter to Poe");
  expect(screen.queryByRole("button", { name: "Removed" })).toBeNull();
  expect(now.sources.find(({ id }) => id === gone.id)?.removed).toBe(false);
});

test("only an admin sees what was removed, and the edition", async () => {
  await open(some, { ...me, role: "contributor" });
  expect(screen.queryByRole("button", { name: "Removed" })).toBeNull();
  expect(screen.queryByRole("radio")).toBeNull();
  expect(screen.getByRole("link", { name: "Add a source" })).toBeTruthy();
});

test("a reviewer has the list and nothing to change", async () => {
  await open(some, { ...me, role: "reviewer" });
  expect(titles()).toHaveLength(4);
  expect(screen.queryByRole("link", { name: "Add a source" })).toBeNull();
  expect(screen.queryByRole("radio")).toBeNull();
});

test("the edition is changed at once, and stays as it was if that fails", async () => {
  const { now, server } = await open();
  const radio = (name: RegExp) => screen.getByRole<HTMLInputElement>("radio", { name });
  expect(radio(/18th/).checked).toBe(true);
  fireEvent.click(radio(/17th/));
  expect(radio(/17th/).checked).toBe(true);
  await waitFor(() => {
    expect(now.edition).toBe("17");
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  server.routes["PUT /sources/edition"] = { status: 503, error: "busy" };
  fireEvent.click(radio(/18th/));
  expect((await screen.findByRole("alert")).textContent).toContain("was not changed");
  expect(radio(/17th/).checked).toBe(true);
});

test("without a connection it says so, and tries again", async () => {
  history.replaceState(null, "", "/sources");
  const { routes } = sourcesModel([rivers, news, cafe]);
  const server = fakeServer({ "GET /me": me, "GET /sources": { status: 503, error: "busy" } });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("alert");
  Object.assign(server.routes, routes);
  click("Try again");
  await waitFor(() => {
    expect(titles()).toHaveLength(3);
  });
});

test("each unsaved source is offered, also two new ones, and those that were removed", async () => {
  history.replaceState(null, "", "/sources/new");
  const model = sourcesModel(some);
  fakeServer({ "GET /me": me, ...model.routes });
  const visit = async (path: string, label: string, words: string) => {
    history.replaceState(null, "", path);
    const view = render(<App origin={site.public_origin} site={site} />);
    fireEvent.change(await screen.findByLabelText(label), { target: { value: words } });
    view.unmount();
  };
  await visit("/sources/new", "Title of the book", "Mud");
  await visit("/sources/new", "Title of the book", "Clay");
  await visit(`/sources/${rivers.id}`, "Title of the book", "Streams");
  (model.routes[`POST /sources/${rivers.id}/remove`] as (body: unknown) => object)(null);
  history.replaceState(null, "", "/sources");
  render(<App origin={site.public_origin} site={site} />);
  const begun = within(await screen.findByRole("region", { name: "Not saved yet" }));
  expect(begun.getAllByRole("link").map((link) => link.textContent)).toEqual(
    expect.arrayContaining(["Mud", "Clay", "Streams"]),
  );
  click("Removed");
  expect(screen.getByText("Changes not saved yet").closest("li")?.textContent).toContain(
    "A History of Rivers",
  );
  fireEvent.click(begun.getByRole("link", { name: "Mud" }));
  await waitFor(() => {
    expect(screen.getByLabelText("Title of the book")).toHaveProperty("value", "Mud");
  });
});

test("the list does not say that words are kept which the browser cannot keep", async () => {
  history.replaceState(null, "", "/sources/new");
  fakeServer({ "GET /me": me, ...sourcesModel(some).routes });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  render(<App origin={site.public_origin} site={site} />);
  const field = await screen.findByLabelText("Title of the book");
  fireEvent.change(field, { target: { value: "Mud" } });
  fireEvent.click(screen.getByRole("link", { name: "All sources" }));
  const begun = await screen.findByRole("region", { name: "Not saved yet" });
  expect(begun.textContent).toContain("This browser cannot keep it");
  vi.restoreAllMocks();
  forgetHere();
});

test("the sources do not wait long for what still needs one", async () => {
  history.replaceState(null, "", "/sources");
  const { routes } = sourcesModel();
  fakeServer({ "GET /me": me, ...routes, "GET /notes": () => new Promise(() => undefined) });
  render(<App origin={site.public_origin} site={site} />);
  expect(await screen.findByRole("table", { name: "Sources" }, { timeout: 3_000 })).toBeTruthy();
});

test("the ways to and from Zotero are there for whoever may add a source", async () => {
  await open();
  const bring = screen.getByRole("link", { name: "Bring in sources from Zotero" });
  expect(bring.getAttribute("href")).toBe("/sources/zotero");
  const download = screen.getByRole("link", { name: "Download them for Zotero" });
  expect(download.getAttribute("href")).toBe("/api/sources/zotero");
});

test("an empty list can be filled from Zotero, and has nothing to download", async () => {
  await open([]);
  expect(screen.getByRole("link", { name: "Bring in sources from Zotero" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Download them for Zotero" })).toBeNull();
});

test("a reviewer has no way to or from Zotero", async () => {
  await open(some, { ...me, role: "reviewer" });
  expect(screen.queryByRole("link", { name: /Zotero/ })).toBeNull();
});

test("it is said why the file for Zotero was not downloaded", async () => {
  const { server } = await open();
  server.routes["GET /sources/zotero"] = { status: 503, error: "busy" };
  const link = screen.getByRole("link", { name: "Download them for Zotero" });
  link.addEventListener("click", (event) => {
    event.preventDefault(); // jsdom cannot follow it
  });
  fireEvent.click(link);
  expect((await screen.findByRole("alert")).textContent).toContain("The server is busy");
});
