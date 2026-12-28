import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { App } from "../App";
import { emptyOutline, fakeServer, me, setDeviceFinger } from "../testing";
import { unsavedNotes } from "../writing/outline";
import { outline, piece, sample, trashedPiece } from "../writing/sample";
import { changed, moved, trashed } from "../writing/tree";
import type { Item, OutlineData, Target } from "../writing/types";

const site = { public_origin: "https://book.example.org" };

afterEach(() => {
  unsavedNotes.clear();
});

/** The outline screen, before a server that does what it is told. */
async function open(start: OutlineData = sample(), who: object = me) {
  let now = start;
  const answer = (next: OutlineData | null) => (now = next ?? now);
  const server = fakeServer({
    "GET /me": who,
    "GET /outline": () => now,
    "POST /outline/move": (body) => {
      const { item, to } = body as { item: Item; to: Target };
      return answer(moved(now, item, to));
    },
    "PATCH /outline/items": (body) => {
      const { item, ...change } = body as { item: Item };
      return answer(changed(now, item, change));
    },
    "POST /outline/trash": (body) =>
      answer({
        ...trashed(now, (body as { item: Item }).item, new Date()),
        can_undo: { id: 5, code: "trash" },
      }),
  });
  render(<App origin={site.public_origin} site={site} />);
  await waitFor(() => {
    if (document.querySelector("[data-key], .first-chapter") === null) throw new Error("waiting");
  });
  return server;
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const choose = (row: string, what: string) => {
  click(`More for ${row}`);
  fireEvent.click(screen.getByRole("menuitem", { name: what }));
};
const rowOf = (title: string) => {
  const row = button(title).closest("[role=row]");
  if (row === null) throw new Error("no row");
  return within(row as HTMLElement);
};
const order = () =>
  [...document.querySelectorAll("[data-key] .row-title")].map((title) => title.textContent);
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const said = () => document.querySelector("[aria-live=polite]")?.textContent;

test("an empty book says what to do, with one main button", async () => {
  await open(emptyOutline);
  expect(screen.getByText(/Your book begins here/)).toBeTruthy();
  expect(document.querySelectorAll(".button-main")).toHaveLength(1);
  expect(document.querySelector(".button-main")?.textContent).toBe("Add chapter");
  for (const name of ["Loose pieces", "Set aside", "Trash"])
    expect(screen.queryByRole("heading", { name })).toBeNull();
});

test("adding a chapter asks for its title and goes to it", async () => {
  const server = await open(emptyOutline);
  server.routes["POST /outline/pieces"] = outline({
    body: [piece(1, "A rented hall", [], { kind: "chapter", number: 1 })],
  });
  click("Add chapter");
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Title"), { target: { value: " A rented hall " } });
  fireEvent.click(dialog.getByRole("button", { name: "Add chapter" }));
  await waitFor(() => {
    expect(document.activeElement).toBe(button("A rented hall"));
  });
  expect(server.bodies["POST /outline/pieces"]).toEqual({
    ...{ kind: "chapter", place: "body", title: "A rented hall" },
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a chapter is added at the end of the last part; without a title it is not sent", async () => {
  const server = await open();
  server.routes["POST /outline/pieces"] = { error: "busy", status: 503 };
  click("Add chapter");
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Add chapter" }));
  expect(dialog.getByRole("alert").textContent).toBe("Give it a title first.");
  expect(server.count("POST /outline/pieces")).toBe(0);
  fireEvent.change(dialog.getByLabelText("Title"), { target: { value: "Later" } });
  fireEvent.click(dialog.getByRole("button", { name: "Add chapter" }));
  await dialog.findByText(/busy/); // the words stay, to be sent again
  expect(dialog.getByLabelText<HTMLInputElement>("Title").value).toBe("Later");
  expect(server.bodies["POST /outline/pieces"]).toEqual({
    ...{ kind: "chapter", part_id: 20, place: "body", title: "Later" },
  });
});

test("a section can be added to any chapter, from the button or the row", async () => {
  const server = await open();
  server.routes["POST /outline/sections"] = sample();
  click("Add something else");
  fireEvent.click(screen.getByRole("menuitem", { name: "Section" }));
  let dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("In"), { target: { value: "12" } });
  fireEvent.change(dialog.getByLabelText("Title"), { target: { value: "Digging" } });
  fireEvent.click(dialog.getByRole("button", { name: "Add section" }));
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  expect(server.bodies["POST /outline/sections"]).toEqual({
    ...{ piece_id: 12, level: 1, title: "Digging" },
  });
  choose("The first gathering", "Add topic in it");
  dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Title"), { target: { value: "Songs" } });
  fireEvent.click(dialog.getByRole("button", { name: "Add topic" }));
  await waitFor(() => {
    expect(server.bodies["POST /outline/sections"]).toEqual({
      ...{ piece_id: 11, level: 2, title: "Songs", before: "findingahome" },
    });
  });
});

test("renames in place: Enter saves, Escape leaves", async () => {
  const server = await open();
  click("Finding a home");
  let input = screen.getByLabelText<HTMLInputElement>("Title of Finding a home");
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "Not this" } });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(document.activeElement).toBe(button("Finding a home"));
  click("Finding a home");
  input = screen.getByLabelText("Title of Finding a home");
  fireEvent.change(input, { target: { value: "A home at last" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(document.activeElement).toBe(button("A home at last"));
  await settle();
  expect(server.count("PATCH /outline/items")).toBe(1);
  expect(server.bodies["PATCH /outline/items"]).toEqual({
    item: { piece_id: 11, heading_id: "findingahome" },
    title: "A home at last",
  });
});

test("a title that is too long stays open to be shortened", async () => {
  const server = await open();
  click("Preface");
  const input = screen.getByLabelText("Title of Preface");
  fireEvent.change(input, { target: { value: "x".repeat(301) } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(rowOfInput(input).getByRole("alert").textContent).toContain("300 characters");
  expect(server.count("PATCH /outline/items")).toBe(0);
});
const rowOfInput = (input: HTMLElement) => within(input.closest("[role=row]") as HTMLElement);

test("the status is a choice in words, for chapters and sections", async () => {
  const server = await open();
  const status = rowOf("Breaking ground").getByRole<HTMLSelectElement>("combobox");
  expect([...status.options].map((option) => option.text)).toEqual([
    ...["Not started", "Drafting", "Ready for review", "Done"],
  ]);
  fireEvent.change(status, { target: { value: "ready" } });
  await settle();
  expect(status.value).toBe("ready");
  expect(server.bodies["PATCH /outline/items"]).toEqual({
    item: { piece_id: 12 },
    status: "ready",
  });
  expect(rowOf("The first winter").queryByRole("combobox")).toBeNull();
  expect(rowOf("Part one: Beginnings").queryByRole("combobox")).toBeNull();
});

test("a note opens under its row, and is sent only by its button", async () => {
  const server = await open();
  choose("Finding a home", "Note");
  const note = screen.getByLabelText<HTMLTextAreaElement>("Planning note for Finding a home");
  expect(document.activeElement).toBe(note);
  fireEvent.change(note, { target: { value: "Ask about the lease" } });
  expect(server.count("PATCH /outline/items")).toBe(0);
  // It stays with its section when that moves.
  choose("Finding a home", "Move up");
  await settle();
  expect(screen.getByLabelText<HTMLTextAreaElement>("Planning note for Finding a home").value).toBe(
    "Ask about the lease",
  );
  click("Save note");
  await waitFor(() => {
    expect(screen.queryByLabelText("Planning note for Finding a home")).toBeNull();
  });
  expect(server.bodies["PATCH /outline/items"]).toEqual({
    item: { piece_id: 11, heading_id: "findingahome" },
    note: "Ask about the lease",
  });
  expect(button("Note for Finding a home")).toBeTruthy();
});

test("a note that could not be saved stays open", async () => {
  const server = await open();
  choose("Preface", "Note");
  server.routes["PATCH /outline/items"] = { error: "offline", status: 503 };
  fireEvent.change(screen.getByLabelText("Planning note for Preface"), { target: { value: "x" } });
  click("Save note");
  expect((await screen.findByRole("alert")).textContent).toContain("was not saved");
  expect(screen.getByLabelText<HTMLTextAreaElement>("Planning note for Preface").value).toBe("x");
});

test("Move to lists the places, marks the present one, and moves", async () => {
  const server = await open();
  const opener = rowOf("Finding a home").getByRole("button", { name: /^Move to/ });
  opener.focus();
  fireEvent.click(opener);
  const dialog = within(screen.getByRole("dialog", { name: "Move “Finding a home”" }));
  const here = dialog.getByRole<HTMLInputElement>("radio", { name: /After The first gathering/ });
  expect(here.checked).toBe(true);
  expect(document.activeElement).toBe(here);
  expect(here.closest("label")?.textContent).toContain("It is here now");
  expect(dialog.queryByRole("searchbox")).toBeNull();
  fireEvent.click(dialog.getByRole("radio", { name: "In 2. Breaking ground" }));
  fireEvent.click(dialog.getByRole("button", { name: "Move" }));
  await settle();
  expect(server.bodies["POST /outline/move"]).toEqual({
    item: { piece_id: 11, heading_id: "findingahome" },
    to: { piece_id: 12 },
  });
  expect(said()).toBe("Moved Finding a home to chapter 2");
  // The focus is where it was, at the row that moved.
  const move = rowOf("Finding a home").getByRole("button", { name: /^Move to/ });
  expect(document.activeElement).toBe(move);
});

test("a long list of places can be searched, also by the chapter they are in", async () => {
  const chapters = Array.from({ length: 25 }, (_, n) =>
    piece(n + 1, `Story ${n + 1}`, [], { kind: "chapter", number: n + 1 }),
  );
  await open(outline({ body: chapters }));
  fireEvent.click(rowOf("Story 3").getByRole("button", { name: /^Move to/ }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByRole("searchbox"), { target: { value: "story 21" } });
  expect(dialog.getAllByRole("radio")).toHaveLength(1);
  fireEvent.click(dialog.getByRole("button", { name: "Move" }));
  expect(dialog.getByRole("alert").textContent).toBe("Choose a place first.");
  fireEvent.change(dialog.getByRole("searchbox"), { target: { value: "nowhere" } });
  expect(dialog.getByText("No place has that name.")).toBeTruthy();
});

test("Move up and Move down keep the focus on the row", async () => {
  await open();
  click("More for Finding a home");
  expect(screen.queryByRole("menuitem", { name: "Move down" })).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "Move up" }));
  await settle();
  expect(document.activeElement).toBe(button("More for Finding a home"));
  expect(order().slice(3, 5)).toEqual(["Finding a home", "The first gathering"]);
  expect(said()).toBe("Moved Finding a home to the start of chapter 1");
});

test("undo names what it undoes, and is not there when there is nothing", async () => {
  const server = await open();
  expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull();
  choose("Preface", "Delete");
  await settle();
  expect(order()[0]).toBe("Part one: Beginnings");
  // The next row has the focus.
  expect(document.activeElement).toBe(button("Part one: Beginnings"));
  server.routes["POST /outline/undo"] = sample();
  click("Undo delete");
  await settle();
  expect(server.bodies["POST /outline/undo"]).toEqual({ step_id: 5 });
  expect(order()[0]).toBe("Preface");
  expect(document.activeElement).not.toBe(document.body);
});

test("a change that fails goes back, and says so once", async () => {
  const server = await open();
  server.routes["POST /outline/move"] = { error: "not_possible", status: 409 };
  choose("Finding a home", "Move up");
  expect(order()[3]).toBe("Finding a home");
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("“Finding a home” was not moved.");
  await waitFor(() => {
    expect(order()[3]).toBe("The first gathering");
  });
  click("Close");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("splitting, combining, and turning one kind into another", async () => {
  const server = await open();
  server.routes["POST /outline/reshape"] = sample();
  const sent = async (row: string, what: string) => {
    choose(row, what);
    await settle();
    return server.bodies["POST /outline/reshape"];
  };
  const home = { piece_id: 11, heading_id: "findingahome" };
  const winter = { piece_id: 11, heading_id: "thefirstwint" };
  expect(await sent("Finding a home", "Split here")).toEqual({
    item: { piece_id: 11 },
    split_before: "findingahome",
  });
  expect(await sent("Finding a home", "Make it a topic")).toEqual({ item: home, into: "topic" });
  expect(await sent("Finding a home", "Make it a chapter")).toEqual({
    item: home,
    into: "chapter",
  });
  expect(await sent("The first winter", "Make it a section")).toEqual({
    item: winter,
    into: "section",
  });
  expect(await sent("Breaking ground", "Combine with the one before")).toEqual({
    item: { piece_id: 12 },
    combine_with_previous: true,
  });
});

test("folding hides the sections, and this device remembers it", async () => {
  await open();
  const fold = button("Sections in A rented hall");
  expect(fold.getAttribute("aria-expanded")).toBe("true");
  fold.focus();
  fireEvent.click(fold);
  expect(order()).not.toContain("Finding a home");
  expect(document.activeElement?.textContent).toContain("2 sections");
  expect(JSON.stringify(localStorage)).toContain("[11]");
  click("Fold all");
  expect(order()).not.toContain("The roof");
  click("Open all");
  expect(order()).toContain("The roof");
});

test("loose pieces, what is set aside, and the trash are below, each with what it is for", async () => {
  const start = { ...sample(), trash: [trashedPiece(50, "The old sign")] };
  const server = await open(start);
  const region = (name: string) => within(screen.getByRole("region", { name }));
  expect(region("Loose pieces").getByText("1 piece")).toBeTruthy();
  expect(region("Loose pieces").getByText(/do not know yet/)).toBeTruthy();
  expect(region("Set aside").getByText(/never printed/)).toBeTruthy();
  const trash = region("Trash");
  expect(trash.queryByText("The old sign")).toBeNull();
  fireEvent.click(trash.getByRole("button", { name: /Trash/ }));
  expect(trash.getByText("The old sign", { selector: "b" })).toBeTruthy();
  expect(trash.getByText("30 days left")).toBeTruthy();

  // Back, but not where it was.
  const back = piece(50, "The old sign");
  server.routes["POST /outline/put-back"] = {
    ...sample(),
    loose: [...sample().loose, back],
    put_back_in: "loose",
  };
  fireEvent.click(trash.getByRole("button", { name: "Put back The old sign" }));
  expect(await screen.findByText(/is now in Loose pieces, because/)).toBeTruthy();
  expect(document.activeElement).toBe(button("The old sign"));
});

test("deleting for good asks first, and names the piece", async () => {
  const start = { ...sample(), trash: [trashedPiece(50, "The old sign")] };
  const server = await open(start);
  server.routes["DELETE /outline/trash/50"] = sample();
  fireEvent.click(button(/^Trash/));
  click("Delete for good The old sign");
  const dialog = within(screen.getByRole("dialog", { name: "Delete “The old sign” for good?" }));
  fireEvent.click(dialog.getByRole("button", { name: "Keep it" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(server.count("DELETE /outline/trash/50")).toBe(0);
  click("Delete for good The old sign");
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Delete for good" }),
  );
  await waitFor(() => {
    expect(screen.queryByText("The old sign")).toBeNull();
  });
  expect(server.count("DELETE /outline/trash/50")).toBe(1);
  expect(document.activeElement).not.toBe(document.body);
});

test("there is nothing to drag by with a finger", async () => {
  setDeviceFinger(true);
  await open();
  expect(document.querySelector("[draggable]")).toBeNull();
});

test("a contributor sees no way to rearrange the book", async () => {
  await open(sample(), { ...me, role: "contributor" });
  expect(screen.queryByRole("button", { name: "Add chapter" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Part one/ })).toBeNull();
  expect(rowOf("Breaking ground").queryByRole("button", { name: /^Move to/ })).toBeNull();
  expect(rowOf("Finding a home").getByRole("button", { name: /^Move to/ })).toBeTruthy();
});

test("an outline that cannot be read is explained, and can be tried again", async () => {
  const server = fakeServer({ "GET /me": me, "GET /outline": { error: "busy", status: 503 } });
  render(<App origin={site.public_origin} site={site} />);
  expect((await screen.findByRole("alert")).textContent).toContain("busy");
  server.routes["GET /outline"] = sample();
  click("Try again");
  expect(await screen.findByRole("button", { name: "Preface" })).toBeTruthy();
});
