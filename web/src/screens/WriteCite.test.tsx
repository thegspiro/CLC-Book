/** Cite: a source that is found or made, the place of one that is needed, and a note in words. */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../App";
import "../screens/Write"; // or it would be loaded while the clock of the tests stands still
import { rivers, sourcesModel } from "../sources/sample";
import { fakeServer, me, setWidth } from "../testing";
import { changeNote, removeNote } from "../writing/notes/commands";
import { allNotes } from "../writing/notes/numbers";
import type { FootnoteAttrs } from "../writing/notes/shape";
import { sample } from "../writing/sample";
import { block, cited, footnote, line, needed, words } from "../writing/sampleText";
import type { PieceText } from "../writing/types";
import { unsaved } from "../writing/unsaved";

vi.mock("@simplewebauthn/browser", () => ({ browserSupportsWebAuthn: () => true }));

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.stubGlobal("jest", { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) });
  // The clock begins anew, so the last key of the test before would be still to come.
  fireEvent.keyDown(window);
  vi.advanceTimersByTime(2_000);
});
afterEach(() => {
  vi.useRealTimers();
  unsaved.clear();
});

const hall: PieceText = {
  ...{ id: 11, kind: "chapter", place: "body", number: 1, title: "A rented hall" },
  ...{ status: "drafting", note: "", words: 20, revision: 4, updated_at: "2026-03-01T09:00:00Z" },
  editing: null,
  text: block(
    "doc",
    line(words("They met on a Sunday."), footnote("sunday", cited(rivers.id, "12"))),
    line(words("Nobody expected it to last. It lasted the winter.")),
  ),
};

type Dom = HTMLElement & { editor: Editor };
type Routes = Record<string, object | null | ((body: unknown) => object | Promise<object>)>;
async function open(more: Routes = {}) {
  history.replaceState(null, "", "/write/11");
  let revision = hall.revision;
  const model = sourcesModel();
  const server = fakeServer({
    "GET /me": me,
    "GET /outline": sample(),
    "GET /outline/marks": { pieces: [] },
    "POST /pieces/11/editing": { token: "t", piece: hall },
    "POST /pieces/11/editing/leave": null,
    "PUT /pieces/11/text": () => ({ revision: ++revision, words: 1, saved_at: hall.updated_at }),
    ...model.routes,
    ...more,
  });
  const site = { public_origin: "https://book.example.org" };
  render(<App origin={site.public_origin} site={site} />);
  const dom = await screen.findByRole<Dom>("textbox", { name: /^Text of/ });
  await settle();
  return { server, model, dom, editor: dom.editor };
}
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
/** The cursor right after these words, with the keys in the text. */
const goAfter = (editor: Editor, words: string, from = 0) => {
  act(() => {
    editor.view.focus();
    let end = 0;
    editor.state.doc.descendants((node, pos) => {
      const index = (node.text ?? "").indexOf(words);
      if (index !== -1) end = pos + index + words.length;
    });
    const { tr, doc } = editor.state;
    editor.view.dispatch(tr.setSelection(TextSelection.create(doc, end - from, end)));
  });
  return settle(200);
};
const reads = ({ state: { doc } }: Editor) =>
  doc.textBetween(0, doc.content.size, " / ", ({ type }) =>
    type.name === "footnote" ? "[*]" : type.name === "sourceNeeded" ? "[?]" : "",
  );
const START = "They met on a Sunday.[*] / Nobody expected it to last. It lasted the winter.";
const CITED = "They met on a Sunday.[*] / Nobody expected it to last.[*] It lasted the winter.";
const last = ({ state: { doc } }: Editor) => allNotes(doc).at(-1)?.node.attrs;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const choose = (name: string) => {
  fireEvent.click(button("Cite"));
  fireEvent.click(screen.getByRole("menuitem", { name: (all) => all.startsWith(name) }));
};
const byKey = () =>
  fireEvent.keyDown(document.activeElement ?? window, {
    ...{ key: "f", code: "KeyF", ctrlKey: true, altKey: true },
  });
const dialog = () => within(screen.getByRole("dialog"));
const search = () => dialog().getByRole("combobox", { name: "Find a source" });
const escape = () => {
  const box = screen.getByRole("dialog");
  // As a browser does it: the key first, and the dialog only if nobody has taken that.
  const focus = document.activeElement ?? box;
  if (fireEvent.keyDown(focus, { key: "Escape" }))
    fireEvent(box, new Event("cancel", { cancelable: true }));
};
const typeIn = (field: HTMLElement, value: string) => {
  field.focus();
  fireEvent.change(field, { target: { value } });
};

test("Cite offers three things, and says what each is for", async () => {
  const { editor } = await open();
  await goAfter(editor, "winter.");
  const bar = within(screen.getByRole("toolbar", { name: "Text" }));
  expect(bar.getAllByRole("button").map((one) => one.textContent)).toEqual([
    ...["B", "I", "Body", "Cite", "Tag", "Photo", "Stop here"],
  ]);
  fireEvent.click(button("Cite"));
  const all = screen.getAllByRole("menuitem");
  expect(all.map((one) => one.textContent)).toEqual([
    expect.stringMatching(/^2Cite a source.*A numbered footnote from your source list/),
    "?Source needed Hold the place until you find one",
    "2Explanatory note A numbered footnote in your own words",
  ]);
  // The letters lead to the names, not to the signs.
  fireEvent.keyDown(all[0] ?? window, { key: "e" });
  expect(document.activeElement).toBe(all[2]);
  fireEvent.keyDown(all[2] ?? window, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(reads(editor)).toBe(START);
});

test("it is there in Editing too, and in Focus only its keys are", async () => {
  const { editor } = await open();
  fireEvent.click(button("Editing"));
  expect(within(screen.getByRole("toolbar", { name: "Marks" })).getByText("Cite")).toBeTruthy();
  await goAfter(editor, "last");
  fireEvent.click(button("Focus"));
  await settle();
  expect(screen.queryByRole("button", { name: "Cite" })).toBeNull();
  act(() => {
    editor.view.focus();
  });
  byKey();
  await settle();
  expect(document.activeElement).toBe(search());
  escape();
  // It closed only the dialog.
  expect(button("Leave focus")).toBeTruthy();
});

test("a source is cited by the keys alone, after the full stop, as one step to undo", async () => {
  const { editor, dom } = await open();
  await goAfter(editor, "to last");
  byKey();
  await settle();
  expect(document.activeElement).toBe(search());
  typeIn(search(), "rivers roe");
  fireEvent.keyDown(search(), { key: "Enter" });
  await settle();
  const place = dialog().getByRole("textbox", { name: "Page" });
  expect(document.activeElement).toBe(place);
  typeIn(place, "45");
  fireEvent.submit(place);
  await settle(200);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(reads(editor)).toBe(CITED);
  expect(last(editor)).toMatchObject({
    parts: [{ source_id: rivers.id, locator: { type: "page", value: "45" } }],
  });
  expect(document.activeElement).toBe(dom);
  expect(screen.getByRole("heading", { name: "Footnote 2" })).toBeTruthy();
  act(() => {
    editor.view.dispatch(editor.state.tr.insertText("x"));
  });
  expect(reads(editor)).toContain("last.[*]x It");
  act(() => {
    editor.commands.undo();
    editor.commands.undo();
  });
  expect(reads(editor)).toBe(START);
});

test("words that are selected stay, and it goes after them", async () => {
  const { editor } = await open();
  await goAfter(editor, "expected", "expected".length);
  choose("Cite a source");
  fireEvent.click(dialog().getByRole("option", { name: /Rivers/ }));
  fireEvent.click(dialog().getByRole("button", { name: "Put the footnote in" }));
  expect(reads(editor)).toContain("Nobody expected[*] it");
});

const find = async (words: string, page = "") => {
  typeIn(search(), words);
  fireEvent.keyDown(search(), { key: "Enter" });
  await settle();
  if (page !== "") typeIn(dialog().getByRole("textbox", { name: "Page" }), page);
};
const sources = (editor: Editor) =>
  (last(editor) as FootnoteAttrs).parts.map((part) =>
    part.type === "source" ? part.locator?.value : null,
  );

test("more than one source goes into one footnote, as one step to undo", async () => {
  const { editor } = await open();
  await goAfter(editor, "last");
  choose("Cite a source");
  await settle();
  expect(dialog().queryByRole("button", { name: "Put the footnote in" })).toBeNull();
  await find("rivers", "3");
  fireEvent.click(dialog().getByRole("button", { name: "Also cite another source" }));
  await settle();
  expect(document.activeElement).toBe(search());
  expect(search()).toHaveProperty("value", "");
  // Nothing is in the text before all of it is.
  expect(reads(editor)).toBe(START);
  await find("rivers", "8");
  fireEvent.click(dialog().getByRole("button", { name: "Also cite another source" }));
  await settle();
  const chosen = () => dialog().queryAllByRole("listitem");
  expect(chosen().map((one) => one.textContent)).toEqual([
    expect.stringMatching(/, page 3Take out$/),
    expect.stringMatching(/, page 8Take out$/),
  ]);
  fireEvent.click(dialog().getByRole("button", { name: /^Take out .*page 3$/ }));
  expect(chosen()).toHaveLength(1);
  expect(document.activeElement).toBe(search());
  await find("rivers", "9");
  fireEvent.click(dialog().getByRole("button", { name: "Put the footnote in" }));
  await settle(200);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(reads(editor)).toBe(CITED);
  expect(sources(editor)).toEqual(["8", "9"]);
  act(() => {
    editor.commands.undo();
  });
  expect(reads(editor)).toBe(START);
});

test("those that were chosen can go in without one more, and Cancel puts none in", async () => {
  const { editor } = await open();
  await goAfter(editor, "last");
  const one = async () => {
    choose("Cite a source");
    await settle();
    await find("rivers", "3");
    fireEvent.click(dialog().getByRole("button", { name: "Also cite another source" }));
    await settle();
  };
  await one();
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  expect(reads(editor)).toBe(START);
  await one();
  fireEvent.click(dialog().getByRole("button", { name: "Put the footnote in" }));
  expect(reads(editor)).toBe(CITED);
  expect(sources(editor)).toEqual(["3"]);
});

test("each that was chosen is among those used last, and is kept if the text goes", async () => {
  const { editor, model } = await open();
  await goAfter(editor, "last");
  const title = model.now.sources
    .filter(({ id, removed }) => id !== rivers.id && !removed)
    .map(({ fields }) => (fields as { title?: string }).title ?? "")
    .find((title) => title !== "");
  if (title === undefined) throw new Error("no other source with a title");
  choose("Cite a source");
  await settle();
  await find("rivers", "3");
  fireEvent.click(dialog().getByRole("button", { name: "Also cite another source" }));
  await settle();
  // Also while a new source is made the keys stay in the dialog.
  fireEvent.click(dialog().getByRole("button", { name: "Add a new source" }));
  await settle();
  fireEvent.click(dialog().getByRole("button", { name: /^Take out / }));
  expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
  expect(document.activeElement).not.toBe(screen.getByRole("dialog"));
  fireEvent.click(dialog().getByRole("button", { name: "Back to your sources" }));
  await settle();
  await find("rivers", "3");
  fireEvent.click(dialog().getByRole("button", { name: "Also cite another source" }));
  await settle();
  await find(title);
  fireEvent.click(dialog().getByRole("button", { name: "Also cite another source" }));
  await settle();
  act(() => {
    editor.setEditable(false);
  });
  fireEvent.click(dialog().getByRole("button", { name: "Put the footnote in" }));
  expect(dialog().getByRole("alert").textContent).toContain("so the footnote was not put in");
  expect(dialog().getAllByRole("listitem")).toHaveLength(2);
  act(() => {
    editor.setEditable(true);
  });
  escape();
  choose("Cite a source");
  await settle();
  const all = dialog().getAllByRole("option");
  expect(all[0]?.textContent).toContain(title);
  expect(all[1]?.textContent).toContain("Rivers");
});

test("a footnote takes 20 sources, and no more are offered", async () => {
  const { editor } = await open();
  const id = last(editor)?.id as string;
  const part = (last(editor) as FootnoteAttrs).parts[0];
  if (part === undefined) throw new Error("no part");
  const have = (count: number) => {
    act(() => {
      changeNote(editor, id, { parts: Array.from({ length: count }, () => part) });
    });
  };
  const more = "Also cite another source";
  have(18);
  await goAfter(editor, "Sunday.");
  choose("Add a source to footnote 1");
  await settle();
  await find("rivers", "45");
  fireEvent.click(dialog().getByRole("button", { name: more }));
  await settle();
  await find("rivers", "46");
  expect(dialog().queryByRole("button", { name: more })).toBeNull();
  fireEvent.click(dialog().getByRole("button", { name: "Put it in the footnote" }));
  await settle(200);
  expect(sources(editor)).toHaveLength(20);
  fireEvent.click(button("Cite"));
  expect(screen.queryByRole("menuitem", { name: /^1?Add a source to/ })).toBeNull();
});

test("a footnote that has gone meanwhile gets nothing, and it is said", async () => {
  const { editor } = await open();
  await goAfter(editor, "Sunday.");
  choose("Add a source to footnote 1");
  await settle();
  await find("rivers", "45");
  act(() => {
    removeNote(editor, last(editor)?.id as string);
  });
  fireEvent.click(dialog().getByRole("button", { name: "Put it in the footnote" }));
  expect(dialog().getByRole("alert").textContent).toContain("nothing was added");
});

test("beside a footnote Cite offers to add to it, and elsewhere it does not", async () => {
  const { editor } = await open();
  const offers = () => {
    fireEvent.click(button("Cite"));
    const all = screen.getAllByRole("menuitem").map((one) => one.textContent);
    fireEvent.keyDown(screen.getAllByRole("menuitem")[0] ?? window, { key: "Escape" });
    return all.filter((one) => one.includes("Add a source to"));
  };
  await goAfter(editor, "winter.");
  expect(offers()).toEqual([]);
  await goAfter(editor, "Sunday.");
  expect(offers()).toEqual([expect.stringMatching(/^1Add a source to footnote 1/)]);
  choose("Add a source to footnote 1");
  await settle();
  expect(screen.getByRole("dialog", { name: "Add to footnote 1" })).toBeTruthy();
  await find("rivers", "45");
  fireEvent.click(dialog().getByRole("button", { name: "Put it in the footnote" }));
  await settle(200);
  expect(reads(editor)).toBe(START);
  expect(sources(editor)).toEqual(["12", "45"]);
});

test("Escape at every step leaves the text as it was, and the keys in it", async () => {
  const { editor, dom, server } = await open();
  await goAfter(editor, "last");
  const { selection } = editor.state;
  const isAsBefore = () => {
    expect(reads(editor)).toBe(START);
    expect(editor.state.selection.eq(selection)).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(dom);
  };
  choose("Cite a source");
  await settle();
  escape();
  isAsBefore();
  choose("Cite a source");
  await settle();
  typeIn(search(), "rivers");
  fireEvent.keyDown(search(), { key: "Enter" });
  await settle();
  typeIn(dialog().getByRole("textbox", { name: "Page" }), "3");
  escape();
  isAsBefore();
  // Out of the form of a new source it goes back to the others first.
  choose("Cite a source");
  await settle();
  fireEvent.click(dialog().getByRole("button", { name: "Add a new source" }));
  await settle();
  expect(dialog().getByRole("heading", { name: "New source" })).toBe(document.activeElement);
  escape();
  await settle();
  expect(document.activeElement).toBe(search());
  escape();
  isAsBefore();
  expect(server.count("PUT /pieces/11/text")).toBe(0);
});

test("the line drops while a new source is made: all stays, and there is one source", async () => {
  let drops: "before" | "after" | null = "before";
  const { editor, model, server } = await open();
  const make = model.routes["POST /sources"] as (body: unknown) => object;
  server.routes["POST /sources"] = (body: unknown) => {
    if (drops === "before") throw new TypeError("Failed to fetch");
    const made = make(body);
    if (drops === "after") throw new TypeError("Failed to fetch");
    return made;
  };
  const before = model.now.sources.length;
  await goAfter(editor, "to last");
  choose("Cite a source");
  await settle();
  typeIn(search(), "Lamp oil");
  expect(dialog().getByText("No source has these words.")).toBeTruthy();
  fireEvent.click(dialog().getByRole("button", { name: "Add “Lamp oil” as a new source" }));
  await settle();
  const title = () =>
    dialog().getByRole<HTMLInputElement>("textbox", { name: "Title of the book" });
  expect(title().value).toBe("Lamp oil");
  typeIn(title(), "Lamp oil and bread");
  const save = async () => {
    fireEvent.click(dialog().getByRole("button", { name: "Save" }));
    await settle();
  };
  await save();
  expect(dialog().getByRole("alert").textContent).toMatch(/server|connection/i);
  expect(title().value).toBe("Lamp oil and bread");
  // It got there this time, and only the answer did not.
  drops = "after";
  await save();
  expect(model.now.sources).toHaveLength(before + 1);
  // Also after a step back it is the same one that is gone on with.
  escape();
  await settle();
  fireEvent.click(dialog().getByRole("button", { name: "Go on with “Lamp oil and bread”" }));
  await settle(400);
  expect(title().value).toBe("Lamp oil and bread");
  drops = null;
  await save();
  expect(model.now.sources).toHaveLength(before + 1);
  expect(dialog().getByText("Lamp oil and bread")).toBeTruthy();
  const place = dialog().getByRole("textbox", { name: "Page" });
  await settle();
  expect(document.activeElement).toBe(place);
  fireEvent.submit(place);
  expect(reads(editor)).toBe(CITED);
  expect(last(editor)).toMatchObject({ parts: [{ source_id: model.now.sources.at(-1)?.id }] });
  // And nothing is left over that would make another.
  expect(Object.keys(localStorage).filter((name) => name.includes("source-draft"))).toEqual([]);
});

test("words that only were looked for leave nothing unsaved behind", async () => {
  const { editor } = await open();
  await goAfter(editor, "to last");
  choose("Cite a source");
  await settle();
  typeIn(search(), "Lamp oil");
  fireEvent.click(dialog().getByRole("button", { name: /^Add “Lamp oil”/ }));
  await settle();
  fireEvent.click(dialog().getByRole("button", { name: "Back to your sources" }));
  await settle();
  expect(dialog().queryByRole("button", { name: /^Go on with/ })).toBeNull();
  expect(Object.keys(localStorage).filter((name) => name.includes("source-draft"))).toEqual([]);
});

test("the text was taken over meanwhile: it is said, and nothing is put in", async () => {
  const { editor, server } = await open();
  await goAfter(editor, "to last");
  act(() => {
    editor.view.dispatch(editor.state.tr.insertText("x"));
  });
  server.routes["PUT /pieces/11/text"] = { error: "moved_elsewhere", status: 409 };
  choose("Cite a source");
  await settle(5_000);
  const now = reads(editor);
  fireEvent.click(dialog().getByRole("option", { name: /Rivers/ }));
  fireEvent.click(dialog().getByRole("button", { name: "Put the footnote in" }));
  expect(dialog().getByRole("alert").textContent).toMatch(/was not put in/);
  expect(reads(editor)).toBe(now);
});

test("what changes in the text while the dialog is open moves the place with it", async () => {
  const { editor } = await open();
  await goAfter(editor, "to last");
  choose("Cite a source");
  await settle();
  act(() => {
    editor.view.dispatch(editor.state.tr.insertText("Long ago. ", 1));
  });
  fireEvent.click(dialog().getByRole("option", { name: /Rivers/ }));
  fireEvent.click(dialog().getByRole("button", { name: "Put the footnote in" }));
  expect(reads(editor)).toBe(`Long ago. ${CITED}`);
});

const note = () => screen.getByRole("textbox", { name: "Words of the footnote" });
const writeNote = (write: (editor: Editor) => void) => {
  act(() => {
    write((note() as Dom).editor);
  });
  return settle(200);
};

test.each([80, 24])("a note in one's own words is written at once, %i rem wide", async (width) => {
  setWidth(width);
  const { editor, dom } = await open();
  await goAfter(editor, "to last");
  choose("Explanatory note");
  await settle();
  expect(document.activeElement).toBe(note());
  expect(screen.getByRole("heading", { name: "Explanatory note" })).toBeTruthy();
  expect(reads(editor)).toBe(START);
  await writeNote((words) => words.commands.insertContent("S"));
  await writeNote((words) => words.commands.insertContent("ome said two."));
  expect(reads(editor)).toBe(CITED);
  expect(screen.getByRole("heading", { name: "Footnote 2" })).toBeTruthy();
  expect(document.activeElement).toBe(note());
  // Emptied, it is taken out, and written again it is there again.
  await writeNote((words) => words.commands.clearContent(true));
  expect(reads(editor)).toBe(START);
  await writeNote((words) => words.commands.insertContent("Some said three."));
  expect(reads(editor)).toBe(CITED);
  if (width === 24) escape();
  else fireEvent.keyDown(note(), { key: "Escape" });
  await settle();
  expect(document.activeElement).toBe(dom);
  expect(last(editor)).toMatchObject({
    parts: [{ type: "words", content: [{ text: "Some said three." }] }],
  });
  act(() => {
    editor.commands.undo();
  });
  expect(reads(editor)).toBe(START);
});

test("a note that is left empty is not there", async () => {
  const { editor, dom, server } = await open();
  await goAfter(editor, "to last");
  choose("Explanatory note");
  await settle();
  await writeNote((words) => words.commands.insertContent("  "));
  fireEvent.keyDown(note(), { key: "Escape" });
  await settle(5_000);
  expect(reads(editor)).toBe(START);
  expect(document.activeElement).toBe(dom);
  expect(screen.queryByRole("heading", { name: "Explanatory note" })).toBeNull();
  // Nor is it waited for once the person goes on in the text.
  choose("Explanatory note");
  await settle();
  act(() => {
    editor.view.focus();
  });
  await settle();
  expect(screen.queryByRole("heading", { name: "Explanatory note" })).toBeNull();
  expect(server.count("PUT /pieces/11/text")).toBe(0);
});

test("a note whose text was taken over says that it is not in it", async () => {
  const { editor, server } = await open();
  await goAfter(editor, "to last");
  act(() => {
    editor.view.dispatch(editor.state.tr.insertText("x"));
  });
  server.routes["PUT /pieces/11/text"] = { error: "moved_elsewhere", status: 409 };
  choose("Explanatory note");
  await settle(5_000);
  await writeNote((words) => words.commands.insertContent("Some said two."));
  expect(screen.getByText(/What you typed here last is not in it/)).toBeTruthy();
  expect(note().textContent).toBe("Some said two.");
});

test("Source needed holds the place, and the cursor goes on after it", async () => {
  const { editor, dom } = await open();
  fireEvent.click(button("Editing"));
  await goAfter(editor, "to last");
  choose("Source needed");
  await settle(200);
  expect(reads(editor)).toContain("to last.[?] It");
  expect(document.activeElement).toBe(dom);
  expect(screen.getByRole("textbox", { name: "What you suspect, and where to look" })).toBeTruthy();
  // In the list of those it is the one that the cursor is at.
  fireEvent.click(button(/^Source needed1/));
  const place = await waitFor(() => screen.getByRole("link", { name: /Nobody expected it/ }));
  expect(place.getAttribute("aria-current")).toBe("location");
});

test("a claim gets a new source from its details too", async () => {
  const text = block("doc", line(words("It was cold."), needed("cold", "Ask Ruth")));
  const { editor } = await open({
    "POST /pieces/11/editing": { token: "t", piece: { ...hall, text } },
  });
  await goAfter(editor, "cold.");
  act(() => {
    editor.commands.setTextSelection(editor.state.selection.to + 1);
  });
  await settle(200);
  fireEvent.click(button("Choose source"));
  fireEvent.click(dialog().getByRole("button", { name: "Add a new source" }));
  await settle();
  typeIn(dialog().getByRole("textbox", { name: "Title of the book" }), "Cold winters");
  fireEvent.click(dialog().getByRole("button", { name: "Save" }));
  await settle();
  fireEvent.click(dialog().getByRole("button", { name: "Put it in the footnote" }));
  expect(reads(editor)).toBe("It was cold.[*]");
});
