import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { App } from "../App";
import { gone, rivers, some, source, sourcesModel } from "../sources/sample";
import type { Content, Source } from "../sources/types";
import type { FoundItem, NewSource } from "../sources/zotero";
import { fakeServer, me } from "../testing";

const site = { public_origin: "https://book.example.org" };
const heading = (name: string | RegExp) => screen.findByRole("heading", { level: 1, name });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => {
  fireEvent.click(button(name));
};
const box = (name: string | RegExp) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const choose = (file: File) => {
  const input = document.querySelector("input[type=file]");
  if (input === null) throw new Error("no field for a file");
  fireEvent.change(input, { target: { files: [file] } });
};
const library = (items: unknown[], name = "My Library.json") =>
  new File([JSON.stringify(items)], name);
const book = (title: string, more: object = {}) => ({ type: "book", title, ...more });
const three = [book("Mud"), book("Clay"), book("A History of Rivers")];

const keyOf = (title: string) =>
  title.toLowerCase().replace(/\W/g, "").padStart(12, "0").slice(-12);

/** With what the server says about each item. `left` is what it leaves out, by title. */
async function open(start: Source[] = some, who: object = me, left: Record<string, string[]> = {}) {
  history.replaceState(null, "", "/sources/zotero");
  const model = sourcesModel(start);
  const { now } = model;
  const looks = (body: unknown) => ({
    found: (body as { items: { title: string; type: string }[] }).items.map(
      ({ title, type }): FoundItem => {
        const content: Content = {
          ...{ kind: "book", fields: { title }, note: "", always_listed: false },
        };
        const known = now.sources.find(({ fields }) => fields.title === title)?.id;
        const isNothing = type === "note";
        return {
          ...{ key: isNothing ? null : keyOf(title), content: isNothing ? null : content, title },
          ...{ left_out: left[title] ?? [], there: now.keys.get(keyOf(title)) ?? known ?? null },
        };
      },
    ),
  });
  const makes = (body: unknown) => ({
    sources: (body as { sources: NewSource[] }).sources.map(({ key, ...content }) => {
      const before = now.sources.find(({ id }) => id === now.keys.get(key));
      if (before !== undefined) return before;
      const made = source(content.kind, content.fields, content);
      now.sources.push(made);
      now.keys.set(key, made.id);
      return made;
    }),
  });
  const server = fakeServer({
    "GET /me": who,
    ...model.routes,
    "POST /sources/zotero": looks,
    "POST /sources/many": makes,
  });
  render(<App origin={site.public_origin} site={site} />);
  await heading("Bring in sources from Zotero");
  return { ...model, server, looks, makes };
}
const list = () => heading("Choose what comes in");

test("it says how to make the file, chooses it, shows the list, and brings in what is ticked", async () => {
  const { now, server } = await open();
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  expect(screen.getByText(/CSL JSON/)).toBeTruthy();
  choose(library(three));
  expect((await list()) === document.activeElement).toBe(true);
  expect([box(/^Clay/), box(/^Mud/), box(/Rivers/)].map(({ checked }) => checked)).toEqual([
    ...[true, true, false],
  ]);
  expect(screen.getByRole("status").textContent).toBe("2 of 3 ticked");
  fireEvent.click(box(/^Mud/));
  expect(screen.getByRole("status").textContent).toBe("1 of 3 ticked");
  press("Bring in 1 source");
  expect((await heading("1 source came in")) === document.activeElement).toBe(true);
  expect(now.sources.map(({ fields }) => fields.title)).toContain("Clay");
  expect(now.sources.map(({ fields }) => fields.title)).not.toContain("Mud");
  expect(server.names["POST /sources/many"]).toBe("a");
  // The list has them without being asked for again.
  fireEvent.click(screen.getByRole("link", { name: "See your sources" }));
  expect(await screen.findByRole("link", { name: "Clay" })).toBeTruthy();
});

test("what is there already has a link to it, and coming back finds the list as it was", async () => {
  await open();
  choose(library(three));
  await list();
  const row = box(/Rivers/).closest("li");
  if (row === null) throw new Error("no row");
  expect(row.textContent).toContain("Already in your sources.");
  fireEvent.click(box(/^Mud/));
  fireEvent.click(within(row).getByRole("link", { name: "Look at it: A History of Rivers" }));
  await heading("A History of Rivers");
  act(() => {
    history.back();
  });
  await list();
  expect(box(/^Mud/).checked).toBe(false);
  expect(document.activeElement?.textContent).toContain("Look at it");
});

test("one that was removed says so, and is not brought back by a tick", async () => {
  const removed = { ...rivers, removed: true };
  const { now } = await open([removed, gone]);
  now.keys.set(keyOf("A History of Rivers"), rivers.id);
  choose(library(three));
  await list();
  expect(screen.getByText(/This was in your sources, and was removed/)).toBeTruthy();
  fireEvent.click(box(/Rivers/));
  press("Bring in 3 sources");
  await heading("2 sources came in");
  const again = screen.getByRole("region", { name: "Removed before" });
  expect(within(again).getByRole("link", { name: "A History of Rivers" })).toBeTruthy();
});

test("what could not be kept is named in words, in the list and at the end", async () => {
  await open(some, me, { Mud: ["issued", "URL", "note"] });
  choose(library([book("Mud"), book("Clay"), { type: "note", title: "" }]));
  await list();
  const words = "Not kept, or not all of it: Year, Web address, Notes to yourself.";
  expect(screen.getByText(words)).toBeTruthy();
  expect(box(/^Mud/).getAttribute("aria-describedby")).toBeTruthy();
  expect(screen.getByRole("region", { name: "These cannot come in" }).textContent).toContain(
    "An entry without a title",
  );
  press("Bring in 2 sources");
  await heading("2 sources came in");
  const look = screen.getByRole("region", { name: "Something is missing in these" });
  expect(within(look).getByRole("link").textContent).toBe("Mud");
  expect(look.textContent).toContain(words);
});

test("an entry that is too large is named, and the others come in", async () => {
  await open();
  choose(library([book("Mud"), book("Huge", { note: "x".repeat(1_000_000) })]));
  await list();
  expect(screen.getByRole("region", { name: "These cannot come in" }).textContent).toContain(
    "Huge",
  );
  expect(button("Bring in 1 source")).toBeTruthy();
});

test.each([
  ["Library.rdf", "<rdf:RDF></rdf:RDF>", /under Format choose CSL JSON/],
  ["Library.bib", "@book{doe}", /under Format choose CSL JSON/],
  ["Library.ris", "TY  - BOOK", /under Format choose CSL JSON/],
  ["Book.docx", "PK\u0003\u0004", /under Format choose CSL JSON/],
  ["Library.json", "[]", /There is nothing in this file/],
])("%s is refused with what to do in Zotero", async (name, text, words) => {
  const { server } = await open();
  choose(new File([text], name));
  expect((await screen.findByRole("alert")).textContent).toMatch(words);
  expect(server.count("POST /sources/zotero")).toBe(0);
  choose(library(three)); // and the next one is taken
  await list();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("Tick all and Tick none, and with none there is nothing to press", async () => {
  await open();
  choose(library(three));
  await list();
  press("Tick none");
  expect(screen.queryByRole("button", { name: /^Bring in/ })).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("None of 3 ticked");
  press("Tick all");
  expect(button("Bring in 3 sources")).toBeTruthy();
});

test("a failure half way says how far it is, and Try again goes on without a double", async () => {
  const { now, server, makes } = await open([]);
  choose(library(Array.from({ length: 450 }, (_, at) => book(`Book ${at}`))));
  await list();
  let times = 0;
  server.routes["POST /sources/many"] = (body) => {
    const answer = makes(body);
    return ++times === 2 ? { status: 503, error: "busy" } : answer; // made, but not heard of
  };
  press("Bring in 450 sources");
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("The server is busy");
  expect(screen.getByText("200 of 450 are in.")).toBeTruthy();
  press("Try again");
  await heading("450 sources came in");
  expect(now.sources).toHaveLength(450);
});

test("choosing another file starts anew", async () => {
  await open();
  choose(library(three));
  await list();
  press("Tick none");
  choose(library([book("Sand")], "Other.json"));
  await waitFor(() => {
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
  });
  expect(box(/^Sand/).checked).toBe(true);
  expect(screen.getByText(/“Other.json”/)).toBeTruthy();
});

test("the session ends in between, and all goes on once the person is back", async () => {
  const { server, now } = await open([]);
  choose(library(three));
  await list();
  fireEvent.click(box(/^Mud/));
  const real = server.routes["POST /sources/many"] ?? null;
  server.routes["POST /sources/many"] = { status: 401, error: "not_signed_in" };
  press("Bring in 2 sources");
  await screen.findByRole("dialog", { name: "Sign in to go on" }, { timeout: 4000 });
  expect(screen.queryByText("That is no longer there")).toBeNull();
  server.routes["POST /sources/many"] = real;
  // They signed in in another window.
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  await heading("2 sources came in");
  expect(now.sources).toHaveLength(2);
});

test("a window that would lose what is ticked by hand asks first", async () => {
  await open();
  const asks = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  choose(library(three));
  await list();
  expect(asks()).toBe(false);
  fireEvent.click(box(/^Mud/));
  expect(asks()).toBe(true);
  press("Bring in 1 source");
  await heading("1 source came in");
  expect(asks()).toBe(false);
});

test("1,500 are ticked without a wait", async () => {
  await open([]);
  choose(library(Array.from({ length: 1500 }, (_, at) => book(`Book ${at}`))));
  await waitFor(list, { timeout: 15_000 });
  // By its own name, as looking for a role among so many is slow by itself.
  const boxes = document.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
  expect(boxes).toHaveLength(1500);
  const began = performance.now();
  for (const one of [...boxes].slice(0, 10)) fireEvent.click(one);
  expect((performance.now() - began) / 10).toBeLessThan(100);
  expect(document.querySelector("[role=status]")?.textContent).toBe("1,490 of 1,500 ticked");
}, 30_000);

test("a contributor has it, and a reviewer has not", async () => {
  await open(some, { ...me, role: "contributor" });
  expect(button("Choose the file")).toBeTruthy();
});

test("a reviewer finds no such page", async () => {
  history.replaceState(null, "", "/sources/zotero");
  fakeServer({ "GET /me": { ...me, role: "reviewer" }, ...sourcesModel().routes });
  render(<App origin={site.public_origin} site={site} />);
  await heading("There is no page here");
});
