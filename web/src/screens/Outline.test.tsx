import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { App } from "../App";
import { emptyOutline, fakeServer, me, setDeviceFinger } from "../testing";
import { unsaved } from "../writing/unsaved";
import { outline, piece, sample, section, topic, trashedPiece } from "../writing/sample";
import { changed, moved, trashed } from "../writing/tree";
import type { Heading, Item, OutlineData, Target } from "../writing/types";

const site = { public_origin: "https://book.example.org" };

afterEach(() => {
  unsaved.clear();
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
/** A title leads to its page. That of a part, which has none, is changed when it is pressed. */
const titleOf = (name: string) => screen.queryByRole("link", { name }) ?? button(name);
const rowOf = (title: string) => {
  const row = titleOf(title).closest("[role=row]");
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
  const word = screen.getByRole("link", { name: "Bring in a Word file" });
  expect(word.getAttribute("href")).toBe("/import");
});

test("the focus goes to the chapter that was added, not to one that someone else added", async () => {
  const server = await open();
  server.routes["POST /outline/pieces"] = () => {
    const now = sample();
    now.front.push(piece(50, "Another"));
    now.body.push(piece(31, "Mine", [], { kind: "chapter", number: 9 }));
    return { ...now, made: { piece_id: 31, heading_id: null }, can_undo: { id: 9, code: "add" } };
  };
  click("Add chapter");
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Title"), { target: { value: "Mine" } });
  fireEvent.click(dialog.getByRole("button", { name: "Add chapter" }));
  await waitFor(() => {
    expect(document.activeElement).toBe(titleOf("Mine"));
  });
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
    expect(document.activeElement).toBe(titleOf("A rented hall"));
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
  fireEvent.click(screen.getByRole("button", { name: /^Add.something else/ }));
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
  choose("Finding a home", "Rename");
  let input = screen.getByLabelText<HTMLInputElement>("Title of Finding a home");
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "Not this" } });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(document.activeElement).toBe(titleOf("Finding a home"));
  choose("Finding a home", "Rename");
  input = screen.getByLabelText("Title of Finding a home");
  fireEvent.change(input, { target: { value: "A home at last" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(document.activeElement).toBe(titleOf("A home at last"));
  await settle();
  expect(server.count("PATCH /outline/items")).toBe(1);
  expect(server.bodies["PATCH /outline/items"]).toEqual({
    item: { piece_id: 11, heading_id: "findingahome" },
    title: "A home at last",
  });
});

test("a title that is too long stays open to be shortened", async () => {
  const server = await open();
  choose("Preface", "Rename");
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

test("after someone else signed in elsewhere, nothing is changed in their name", async () => {
  const server = await open();
  server.session.is = "b";
  server.routes["GET /me"] = { ...me, user_key: "b", display_name: "Second Person" };
  choose("Finding a home", "Move up");
  await screen.findByText("Second Person");
  expect(server.names["POST /outline/move"]).toBe("a");
  // That it was not done is for its owner to read, when they are back.
  expect(unsaved.get("a")?.lost).toContain("Finding a home");
  expect(screen.queryByText(/was not moved/)).toBeNull();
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

test("a piece leads to its earlier versions, and a section has none of its own", async () => {
  await open();
  click("More for The first gathering");
  expect(screen.queryByRole("menuitem", { name: "Earlier versions" })).toBeNull();
  click("More for The first gathering");
  choose("A rented hall", "Earlier versions");
  expect(location.pathname).toMatch(/^\/write\/\d+\/versions$/);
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
  expect(document.activeElement).toBe(titleOf("Part one: Beginnings"));
  server.routes["POST /outline/undo"] = sample();
  click("Undo delete");
  await settle();
  expect(server.bodies["POST /outline/undo"]).toEqual({ step_id: 5 });
  expect(order()[0]).toBe("Preface");
  expect(document.activeElement).not.toBe(document.body);
});

test("tags that were changed since stay when they are undone, and that is said", async () => {
  const server = await open({ ...sample(), can_undo: { id: 5, code: "tag" } });
  server.routes["POST /outline/undo"] = { ...sample(), tags_left: 1 };
  click("Undo tags");
  await screen.findByText("1 tag stays, because it was changed since. Any others are off again.");
  expect(said()).toBe("");
});

test("photos of a Word file that were changed since stay when they are undone", async () => {
  const server = await open({ ...sample(), can_undo: { id: 5, code: "photos" } });
  server.routes["POST /outline/undo"] = { ...sample(), photos_left: 1 };
  click("Undo putting in photos");
  await screen.findByText(
    "1 photo stays, because it was changed since. Any others are out of the text again.",
  );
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
  expect(document.activeElement).toBe(titleOf("The old sign"));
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

test.each([
  [0, 1, /^It goes with its photo and all its earlier versions\. This cannot be undone\./],
  [0, 2, /^It goes with its 2 photos and all its earlier versions/],
  [40, 2, /^Its 40 words and 2 photos will be gone, with all its earlier versions/],
  [40, 0, /^Its 40 words will be gone, with all its earlier versions\. This cannot be undone\.$/],
])("deleting %i words and %i photos for good says so", async (words, photos, said) => {
  await open({ ...sample(), trash: [trashedPiece(50, "The old sign", { words, photos })] });
  fireEvent.click(button(/^Trash/));
  click("Delete for good The old sign");
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(said)).toBeTruthy();
  expect(dialog.queryByText(/stay in your photos|stays in your photos/) !== null).toBe(photos > 0);
});

test("there is nothing to drag by with a finger", async () => {
  setDeviceFinger(true);
  await open();
  expect(document.querySelector("[draggable=true]")).toBeNull();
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
  expect(await screen.findByRole("link", { name: "Preface" })).toBeTruthy();
});

/** Holds back the answers of a route until they are let go, one by one. */
function hold(server: Awaited<ReturnType<typeof open>>, route: string, answer?: object) {
  const real = server.routes[route];
  const waiting: (() => void)[] = [];
  server.routes[route] = async (body) => {
    await new Promise<void>((resolve) => waiting.push(resolve));
    if (answer !== undefined) return answer;
    return typeof real === "function" ? ((await real(body)) as unknown) : (real ?? null);
  };
  return async () => {
    await waitFor(() => {
      expect(waiting.length).toBeGreaterThan(0);
    });
    await act(async () => {
      waiting.shift()?.();
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  };
}
const startRename = (title: string) => {
  titleOf(title).focus();
  choose(title, "Rename");
  return screen.getByLabelText<HTMLInputElement>(`Title of ${title}`);
};
const outlineWith = (heading: string | null, key: number): OutlineData => ({
  ...sample(),
  body: sample().body.map((entry) =>
    entry.kind === "part"
      ? {
          ...entry,
          chapters: entry.chapters.map((one) => ({
            ...one,
            sections: one.sections.filter((section) => section.id !== heading),
          })),
        }
      : entry,
  ),
  loose: [...sample().loose, piece(key, "Finding a home")],
});

test("a late answer never takes the focus from someone who went on", async () => {
  const server = await open();
  const letGo = hold(server, "POST /outline/move");
  choose("Finding a home", "Move up");
  const input = startRename("Finding a home");
  fireEvent.change(input, { target: { value: "A home at" } });
  await letGo();
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("A home at");
  fireEvent.keyDown(input, { key: "Escape" });
  // Nor when it fails.
  const fail = hold(server, "POST /outline/trash", { error: "busy", status: 503 });
  choose("Preface", "Delete");
  const other = startRename("Breaking ground");
  await fail();
  expect(document.activeElement).toBe(other);
});

test("a title being typed stays when a failed move takes its row back to another chapter", async () => {
  const server = await open();
  const fail = hold(server, "POST /outline/move", { error: "not_possible", status: 409 });
  fireEvent.click(rowOf("Finding a home").getByRole("button", { name: /^Move to/ }));
  fireEvent.click(screen.getByRole("radio", { name: "In 2. Breaking ground" }));
  click("Move");
  fireEvent.change(startRename("Finding a home"), { target: { value: "A home at last" } });
  await fail();
  const input = screen.getByLabelText<HTMLInputElement>("Title of Finding a home");
  expect(input.value).toBe("A home at last");
  expect(document.activeElement).toBe(input);
});

test("a saved note stays open for what was typed after it was sent", async () => {
  const server = await open();
  const letGo = hold(server, "PATCH /outline/items");
  choose("Preface", "Note");
  const area = screen.getByLabelText<HTMLTextAreaElement>("Planning note for Preface");
  fireEvent.change(area, { target: { value: "One" } });
  click("Save note");
  area.focus();
  fireEvent.change(area, { target: { value: "One and two" } });
  await letGo();
  expect(document.activeElement).toBe(area);
  expect(area.value).toBe("One and two");
});

test("an unsaved note goes along when its section becomes a piece, and back with undo", async () => {
  const server = await open();
  choose("Finding a home", "Note");
  const area = () => screen.getByLabelText<HTMLTextAreaElement>("Planning note for Finding a home");
  fireEvent.change(area(), { target: { value: "Ask" } });
  const after = { ...outlineWith("findingahome", 77), can_undo: { id: 8, code: "split" as const } };
  server.routes["POST /outline/reshape"] = after;
  const letGo = hold(server, "POST /outline/reshape");
  choose("Finding a home", "Split here");
  area().focus();
  fireEvent.change(area(), { target: { value: "Ask about it" } });
  area().setSelectionRange(3, 3);
  await letGo();
  expect(document.querySelector('[data-key="77"]')).not.toBeNull();
  expect(area().value).toBe("Ask about it");
  expect(document.activeElement).toBe(area());
  expect(area().selectionStart).toBe(3);
  server.routes["POST /outline/undo"] = sample();
  click("Undo split");
  await settle();
  expect(area().value).toBe("Ask about it");
});

test("an unsaved note of a topic that is combined joins the note above it, and hides none", async () => {
  const withTopics = (...topics: Heading[]) =>
    outline({ body: [piece(11, "A rented hall", [section("The first gathering", 0, topics)])] });
  const above = { ...topic("The borrowed piano"), note: "Saved above" };
  const server = await open(withTopics(above, topic("The first winter")));
  choose("The first winter", "Note");
  fireEvent.change(screen.getByLabelText("Planning note for The first winter"), {
    target: { value: "Ask" },
  });
  server.routes["POST /outline/reshape"] = withTopics(above);
  choose("The first winter", "Combine with the one before");
  await settle();
  const area = screen.getByLabelText<HTMLTextAreaElement>("Planning note for The borrowed piano");
  expect(area.value).toBe("Saved above\nAsk");
});

test("a note that is joined while someone is in it keeps their place", async () => {
  const withTopics = (...topics: Heading[]) =>
    outline({ body: [piece(11, "A rented hall", [section("The first gathering", 0, topics)])] });
  const [above, below] = [topic("The borrowed piano"), topic("The first winter")];
  const server = await open(withTopics(above, { ...below, note: "Below" }));
  server.routes["POST /outline/reshape"] = withTopics({ ...above, note: "Below" });
  const letGo = hold(server, "POST /outline/reshape");
  choose("The borrowed piano", "Note");
  const area = screen.getByLabelText<HTMLTextAreaElement>("Planning note for The borrowed piano");
  choose("The first winter", "Combine with the one before");
  area.focus();
  fireEvent.change(area, { target: { value: "Above" } });
  area.setSelectionRange(2, 2);
  fireEvent.select(area);
  await letGo();
  expect(area.value).toBe("Above\nBelow");
  expect(document.activeElement).toBe(area);
  expect(area.selectionStart).toBe(2);
});

test("looking again hands the focus to the row, and keeps it while there is no answer", async () => {
  const server = await open();
  const lost = { error: "unavailable", status: 504 };
  server.routes["PATCH /outline/items"] = lost;
  server.routes["GET /outline"] = lost;
  const input = startRename("Preface");
  fireEvent.change(input, { target: { value: "Foreword" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await settle();
  button("Look again").focus();
  click("Look again");
  await settle();
  expect(document.activeElement).toBe(button("Look again"));
  server.routes["GET /outline"] = sample();
  click("Look again");
  await settle();
  expect(screen.queryByRole("button", { name: "Look again" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("link", { name: "Preface" }));
});

test("what was not saved of a piece that is deleted for good does not hold the page", async () => {
  const start = outline({
    front: [piece(1, "Preface")],
    loose: [piece(30, "Missions", [section("Abroad")])],
  });
  const server = await open(start);
  const holds = () => {
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    return leaving.defaultPrevented;
  };
  for (const name of ["Missions", "Abroad"]) {
    choose(name, "Note");
    fireEvent.change(screen.getByLabelText(`Planning note for ${name}`), {
      target: { value: "Ask" },
    });
  }
  choose("Missions", "Delete");
  await settle();
  expect(holds()).toBe(true);
  server.routes["DELETE /outline/trash/30"] = { ...start, loose: [] };
  click(/^Trash/);
  click("Delete for good Missions");
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Delete for good" }),
  );
  await settle();
  expect(screen.queryByText("Missions")).toBeNull();
  expect(holds()).toBe(false);
});

test("while it waits for the server, a row says so and its controls are off", async () => {
  const server = await open();
  server.routes["POST /outline/reshape"] = outlineWith("findingahome", 77);
  const letGo = hold(server, "POST /outline/reshape");
  more("Finding a home").focus();
  choose("Finding a home", "Make it a chapter");
  expect(rowOf("Finding a home").getByText("Changing…")).toBeTruthy();
  expect(said()).toBe("Changing Finding a home");
  expect(more("Finding a home").getAttribute("aria-disabled")).toBe("true");
  click("More for Finding a home");
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.click(titleOf("Finding a home"));
  expect(location.pathname).toBe("/outline");
  expect(screen.queryByLabelText("Title of Finding a home")).toBeNull();
  expect(rowOf("Finding a home").getByRole<HTMLSelectElement>("combobox").disabled).toBe(true);
  await letGo();
  expect(screen.queryByText("Changing…")).toBeNull();
  expect(document.activeElement).toBe(more("Finding a home"));
});
const more = (title: string) => button(`More for ${title}`);

test("after deleting for good the focus goes to the next piece in the trash", async () => {
  const two = [trashedPiece(50, "The old sign"), trashedPiece(51, "The gate")];
  const server = await open({ ...sample(), trash: two });
  server.routes["DELETE /outline/trash/50"] = { ...sample(), trash: two.slice(1) };
  server.routes["DELETE /outline/trash/51"] = sample();
  fireEvent.click(button(/^Trash/));
  for (const [name, next] of [
    ["The old sign", "Put back The gate"],
    ["The gate", /^Trash/],
  ] as const) {
    button(`Delete for good ${name}`).focus();
    click(`Delete for good ${name}`);
    click("Delete for good");
    await settle();
    expect(document.activeElement).toBe(button(next));
  }
});

test("an answer to a closed Add dialog leaves the one opened since alone", async () => {
  const server = await open();
  server.routes["POST /outline/pieces"] = sample();
  const letGo = hold(server, "POST /outline/pieces");
  const inDialog = () => within(screen.getByRole("dialog"));
  const start = (title: string) => {
    click("Add chapter");
    fireEvent.change(inDialog().getByLabelText("Title"), { target: { value: title } });
  };
  start("First");
  fireEvent.click(inDialog().getByRole("button", { name: "Add chapter" }));
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  start("Second");
  await letGo();
  expect(inDialog().getByLabelText<HTMLInputElement>("Title").value).toBe("Second");
});

test("typing on while a chapter is being added does not press anything", async () => {
  const server = await open();
  server.routes["POST /outline/pieces"] = {
    ...sample(),
    front: [...sample().front, piece(99, "New one")],
  };
  const letGo = hold(server, "POST /outline/pieces");
  click("Add chapter");
  const input = screen.getByLabelText("Title");
  fireEvent.change(input, { target: { value: "New one" } });
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Add chapter" }));
  fireEvent.keyDown(input, { key: "a" });
  await letGo();
  expect(document.activeElement).toBe(document.querySelector('[data-key="99"]'));
});

test("a row that was deleted elsewhere hands the focus to its neighbor", async () => {
  const server = await open();
  const gone = { error: "not_found", status: 404 };
  server.routes["PATCH /outline/items"] = gone;
  server.routes["GET /outline"] = { ...sample(), front: [] };
  const input = startRename("Preface");
  fireEvent.change(input, { target: { value: "Foreword" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await settle();
  expect(document.activeElement).toBe(titleOf("Part one: Beginnings"));
  expect(screen.getByRole("alert").textContent).toContain("“Foreword” was not saved");
});

test("going through the statuses with the arrows sends only where it ends", async () => {
  const server = await open();
  const status = rowOf("Breaking ground").getByRole<HTMLSelectElement>("combobox");
  status.focus();
  for (const value of ["drafting", "ready", "done"]) {
    fireEvent.keyDown(status, { key: "ArrowDown" });
    fireEvent.change(status, { target: { value } });
    expect(status.value).toBe(value);
  }
  await settle();
  expect(server.count("PATCH /outline/items")).toBe(0);
  titleOf("Preface").focus();
  await settle();
  expect(server.count("PATCH /outline/items")).toBe(1);
  expect(server.bodies["PATCH /outline/items"]).toMatchObject({ status: "done" });
  // Or after a moment, without leaving.
  status.focus();
  fireEvent.keyDown(status, { key: "ArrowUp" });
  fireEvent.change(status, { target: { value: "ready" } });
  await waitFor(() => {
    expect(server.count("PATCH /outline/items")).toBe(2);
  });
});

test("a title in another script finds its own direction", async () => {
  await open(outline({ body: [piece(1, "שלום", [], { kind: "chapter", number: 1 })] }));
  expect(document.querySelector(".row-title")?.getAttribute("dir")).toBe("auto");
  expect(startRename("שלום").getAttribute("dir")).toBe("auto");
});
