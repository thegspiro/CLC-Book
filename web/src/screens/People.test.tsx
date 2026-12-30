import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { App } from "../App";
import { forgetHere } from "../subjects/drafts";
import { gone, hill, some, subjectsModel, thomas, tommy, zoe } from "../subjects/sample";
import type { Subject } from "../subjects/types";
import { fakeServer, me } from "../testing";

const site = { public_origin: "https://book.example.org" };
const area = "People and places";

beforeEach(forgetHere);

async function open(start: Subject[] = some, who: object = me) {
  history.replaceState(null, "", "/people");
  const model = subjectsModel(start);
  const server = fakeServer({ "GET /me": who, ...model.routes });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { level: 1 });
  return { ...model, server };
}

const names = () => {
  const table = screen.queryByRole("table", { name: area });
  if (table === null) return [];
  return within(table)
    .getAllByRole("link")
    .map((link) => link.textContent);
};
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const search = (words: string) => {
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: words } });
};
const all = ["Avery, Thomas", "Hill Street Hall", "Šimek, Zoë", "The Lantern"];

test("an empty list says what it is for, with one main button", async () => {
  await open([]);
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(area);
  expect(screen.getByText(/Add each one once/)).toBeTruthy();
  const add = screen.getAllByRole("link", { name: "Add a person, place, or thing" });
  expect(add.map((one) => one.getAttribute("href"))).toEqual(["/people/new"]);
  expect(screen.queryByRole("searchbox")).toBeNull();
});

test("the list has the name, the other names, and the kind of each, without those that are gone", async () => {
  await open();
  expect(names()).toEqual(all);
  const row = screen.getByRole("link", { name: "Avery, Thomas" }).closest("tr");
  expect([...(row?.cells ?? [])].map((cell) => cell.textContent)).toEqual([
    ...["Avery, Thomas", "Tom; Brother Avery", "Person"],
  ]);
  expect(screen.getByText("4 in the list")).toBeTruthy();
  expect(screen.getByRole("cell", { name: "Publication" })).toBeTruthy();
});

test("typing narrows it at once, over names and notes, as does the kind, and all come back", async () => {
  await open();
  search("simek zoe");
  expect(names()).toEqual(["Šimek, Zoë"]);
  expect(screen.getByText("1 of 4 in the list")).toBeTruthy();
  search("Thomas Avery");
  expect(names()).toEqual(["Avery, Thomas"]);
  search("library");
  expect(names()).toEqual(["Avery, Thomas"]);
  search("");
  fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "place" } });
  expect(names()).toEqual(["Hill Street Hall"]);
  search("tom");
  expect(screen.getByText("No place in the list has all of these words.")).toBeTruthy();
  click("Show all");
  expect(names()).toEqual(all);
  expect(document.activeElement).toBe(screen.getByRole("searchbox"));
});

test("the search is still there after looking at one", async () => {
  await open();
  search("hill");
  fireEvent.click(screen.getByRole("link", { name: "Hill Street Hall" }));
  await screen.findByRole("heading", { name: "Hill Street Hall" });
  fireEvent.click(screen.getByRole("link", { name: "All people and places" }));
  expect(screen.getByRole("searchbox")).toHaveProperty("value", "hill");
});

test("one that was removed can be put back from the fold, and has the focus then", async () => {
  const { find } = await open();
  click("Removed");
  click("Put back Poe, Cy");
  await waitFor(() => {
    expect(document.activeElement?.textContent).toBe("Poe, Cy");
  });
  expect(names()).toContain("Poe, Cy");
  expect(screen.queryByRole("button", { name: "Removed" })).toBeNull();
  expect(find(gone.id).removed).toBe(false);
});

test("a contributor may add, and does not see what was removed", async () => {
  await open(some, { ...me, role: "contributor" });
  expect(screen.queryByRole("button", { name: "Removed" })).toBeNull();
  expect(screen.getByRole("link", { name: "Add a person, place, or thing" })).toBeTruthy();
});

test("a reviewer has no such page and no link to it, and nothing is asked for", async () => {
  const { server } = await open(some, { ...me, role: "reviewer" });
  expect(screen.getByRole("heading", { level: 1 }).textContent).not.toBe(area);
  expect(screen.queryByRole("link", { name: area })).toBeNull();
  expect(server.calls).not.toContain("GET /subjects");
});

test("without a connection it says so, and tries again", async () => {
  history.replaceState(null, "", "/people");
  const { routes } = subjectsModel([thomas, zoe]);
  const server = fakeServer({ "GET /me": me, "GET /subjects": { status: 503, error: "busy" } });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("alert");
  Object.assign(server.routes, routes);
  click("Try again");
  await waitFor(() => {
    expect(names()).toHaveLength(2);
  });
});

test("whatever is not saved is offered, also of one that was merged or removed meanwhile", async () => {
  const model = subjectsModel(some);
  fakeServer({ "GET /me": me, ...model.routes });
  const visit = async (path: string, words: string) => {
    history.replaceState(null, "", path);
    const view = render(<App origin={site.public_origin} site={site} />);
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: words } });
    view.unmount();
  };
  await visit("/people/new", "Mud");
  await visit(`/people/${hill.id}`, "Hill Hall");
  await visit(`/people/${zoe.id}`, "Šimek, Z.");
  model.put(hill.id, { removed: true });
  model.put(zoe.id, { merged_into: thomas.id });
  history.replaceState(null, "", "/people");
  render(<App origin={site.public_origin} site={site} />);
  const begun = within(await screen.findByRole("region", { name: "Not saved yet" }));
  const said = begun.getAllByRole("listitem").map((one) => one.textContent);
  expect(said.toSorted()).toEqual([
    "Hill HallChanges to one that was removed · Place",
    "MudNew · Person",
    "Šimek, Z.Changes to one that was merged into another · Person",
  ]);
  fireEvent.click(begun.getByRole("link", { name: "Mud" }));
  await waitFor(() => {
    expect(screen.getByLabelText("Name")).toHaveProperty("value", "Mud");
  });
});

test("the list says when the browser cannot keep what was typed", async () => {
  history.replaceState(null, "", "/people/new");
  fakeServer({ "GET /me": me, ...subjectsModel().routes });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  render(<App origin={site.public_origin} site={site} />);
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Mud" } });
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
  fireEvent.click(screen.getByRole("link", { name: "All people and places" }));
  const begun = await screen.findByRole("region", { name: "Not saved yet" });
  expect(begun.textContent).toContain("This browser cannot keep it");
  vi.restoreAllMocks();
});

test("one that was merged is found through the one that has its name now", async () => {
  await open([{ ...thomas, others: [{ name: "Avery, Tommy", points: false }] }, tommy]);
  search("tommy");
  expect(names()).toEqual(["Avery, Thomas"]);
});

test("the marks of a Word file are offered to whoever brought one in", async () => {
  const name = "Index marks from Word";
  const imports = [{ id: 7, file_name: "My book.docx" }];
  const { server } = await open([]);
  expect(screen.queryByRole("link", { name })).toBeNull();
  server.routes["GET /imports/in-the-book"] = { imports };
  cleanup();
  // Also as the first thing to do, before there is anybody in the list.
  history.replaceState(null, "", "/people");
  render(<App origin={site.public_origin} site={site} />);
  const link = await screen.findByRole("link", { name });
  expect(link.getAttribute("href")).toBe("/people/index-marks");
});

test("a contributor is not asked about Word files", async () => {
  const { server } = await open(some, { ...me, role: "contributor" });
  expect(server.count("GET /imports/in-the-book")).toBe(0);
});
