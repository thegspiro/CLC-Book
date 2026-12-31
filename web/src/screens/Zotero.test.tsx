import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  // The heading has the focus first, as on every screen, and the link a moment after it.
  await waitFor(() => {
    expect(document.activeElement?.textContent).toContain("Look at it");
  });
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
  expect(again.textContent).toContain("Open it and press Put back");
  expect(screen.queryByText(/came in from Zotero before/)).toBeNull();
});

test("with nothing but removed ones it says so first, and a contributor asks an admin", async () => {
  const { now } = await open([{ ...rivers, removed: true }], { ...me, role: "contributor" });
  now.keys.set(keyOf("A History of Rivers"), rivers.id);
  choose(library([book("A History of Rivers")]));
  await list();
  expect(screen.queryByText(/here already/)).toBeNull();
  expect(screen.getByText(/1 was removed before/)).toBeTruthy();
  fireEvent.click(box(/Rivers/));
  press("Bring in 1 source");
  await heading("Nothing new came in");
  expect(screen.getByText(/What you ticked in “My Library.json” was removed before/)).toBeTruthy();
  const again = screen.getByRole("region", { name: "Removed before" });
  expect(again.textContent).toContain("Ask an admin to put it back.");
});

test("one that turns out to be removed is never said to have come in", async () => {
  const { server } = await open([]);
  choose(library([book("Mud")]));
  await list();
  server.routes["POST /sources/many"] = {
    sources: [source("book", { title: "Mud" }, { removed: true })],
  };
  press("Bring in 1 source");
  await heading("Nothing new came in");
  expect(screen.getByRole("region", { name: "Removed before" })).toBeTruthy();
});

test("what came in before may have been changed since, and that is not hidden", async () => {
  const { now } = await open([rivers]);
  now.keys.set(keyOf("A History of Rivers"), rivers.id);
  choose(library([book("A History of Rivers"), book("Mud")]));
  await list();
  press("Tick all");
  press("Bring in 2 sources");
  await heading("1 source came in");
  expect(screen.getByText(/^It is from “My Library.json”/)).toBeTruthy();
  expect(
    screen.getByText(
      "1 source that you ticked came in from Zotero before, so nothing was added or changed for it.",
    ),
  ).toBeTruthy();
});

test("a source is not called removed or there while the list is not known", async () => {
  const { server } = await open();
  server.routes["GET /sources"] = { status: 503, error: "busy" };
  cleanup();
  render(<App origin={site.public_origin} site={site} />);
  await heading("Bring in sources from Zotero");
  choose(library(three));
  await list();
  expect(screen.queryByText(/Already in your sources/)).toBeNull();
  expect(screen.getByText("This was in your sources before.")).toBeTruthy();
});

test("a file of which nothing can come in says that first", async () => {
  await open();
  choose(library([{ type: "note", title: "Only a note" }]));
  await heading("Nothing in this file can come in");
  expect(screen.queryByRole("button", { name: /^Tick/ })).toBeNull();
  expect(screen.queryByText(/There are 0/)).toBeNull();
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
  const { server, makes } = await open([]);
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
  server.routes["POST /sources/many"] = () => new Promise<object>(() => undefined);
  button("Try again").focus();
  press("Try again");
  await waitFor(() => {
    expect(document.activeElement?.tagName).toBe("H1");
  });
  expect(screen.queryByRole("alert")).toBeNull();
});

test("and what was made without being heard of is there once", async () => {
  const { now, server, makes } = await open([]);
  choose(library(Array.from({ length: 450 }, (_, at) => book(`Book ${at}`))));
  await list();
  let times = 0;
  server.routes["POST /sources/many"] = (body) => {
    const answer = makes(body);
    return ++times === 2 ? { status: 503, error: "busy" } : answer;
  };
  press("Bring in 450 sources");
  await screen.findByRole("alert");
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

/** The session is over at the first portion, and the person puts off signing in. */
async function putOff() {
  const opened = await open([]);
  choose(library(three));
  await list();
  fireEvent.click(box(/^Mud/));
  opened.server.routes["POST /sources/many"] = { status: 401, error: "not_signed_in" };
  press("Bring in 2 sources");
  await screen.findByRole("dialog", { name: "Sign in to go on" }, { timeout: 4000 });
  press("Not now");
  opened.server.routes["POST /sources/many"] = opened.makes;
  return opened;
}
const comeBack = () => {
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
};

test("whoever puts off signing in is told that it stopped, and can sign in from there", async () => {
  const { now } = await putOff();
  expect(screen.getByText(/You are signed out, so this has stopped/)).toBeTruthy();
  expect(screen.queryByText(/until all of them are in/)).toBeNull();
  press("Sign in");
  await screen.findByRole("dialog", { name: "Sign in to go on" }, { timeout: 4000 });
  comeBack();
  await heading("2 sources came in");
  expect(now.sources).toHaveLength(2);
});

test("it goes on from another page too, and the sources say how far it is", async () => {
  const { now } = await putOff();
  fireEvent.click(screen.getByRole("link", { name: "Sources" }));
  // Signed out, the sources wait a second for the claims before they are shown.
  const line = await screen.findByText(
    /0 of 2 sources from Zotero are in. It has stopped./,
    {},
    { timeout: 4000 },
  );
  expect(line.querySelector("a")?.getAttribute("href")).toBe("/sources/zotero");
  comeBack();
  await waitFor(() => {
    expect(now.sources).toHaveLength(2);
  });
  await waitFor(() => {
    expect(screen.queryByText(/from Zotero are in/)).toBeNull();
  });
  expect(screen.getByRole("link", { name: "Clay" })).toBeTruthy();
});

test("Sign out asks first if ticks were changed, or while sources come in", async () => {
  const { server } = await open();
  choose(library(three));
  await list();
  fireEvent.click(box(/^Mud/));
  press("Sign out");
  const dialog = screen.getByRole("dialog", { name: "Nothing has come in yet" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Stay here" }));
  server.routes["POST /sources/many"] = () => new Promise<object>(() => undefined);
  press("Bring in 1 source");
  await heading("Bringing in your sources");
  press("Sign out");
  expect(screen.getByRole("dialog", { name: "Not all of them are in yet" })).toBeTruthy();
  expect(server.count("POST /auth/sign-out")).toBe(0);
});

test("the button to bring them in comes before the many rows", async () => {
  await open();
  choose(library(three));
  await list();
  const order = button("Bring in 2 sources").compareDocumentPosition(box(/^Clay/));
  expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
