/** Footnotes, and sources that are still needed, on the writing screen. */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../App";
import "../screens/Write"; // or it would be loaded while the clock of the tests stands still
import { gone, news, rivers, sourcesModel } from "../sources/sample";
import { fakeServer, me, setDeviceFinger, setWidth, toClipboard } from "../testing";
import { allNotes, noteAt } from "../writing/notes/numbers";
import type { FootnoteAttrs, Part } from "../writing/notes/shape";
import { sample } from "../writing/sample";
import { block, cited, footnote, heading, line, needed, said, words } from "../writing/sampleText";
import type { PieceText } from "../writing/types";
import { unsaved } from "../writing/unsaved";

vi.mock("@simplewebauthn/browser", () => ({ browserSupportsWebAuthn: () => true }));

/** A formatter that cannot be loaded, or one that counts how often it is asked. */
const formatter = vi.hoisted(() => ({ fails: false, asked: 0 }));
vi.mock("../sources/formatter", async (original) => {
  const real = await original<typeof import("../sources/formatter")>();
  const { useMemo } = await import("react");
  return {
    ...real,
    useFormatter: (edition: "18" | "17" | null) => {
      const found = real.useFormatter(edition);
      const own = useMemo(() => {
        const { formatter: one } = found;
        if (one === null || one === "failed") return one;
        const chapter: typeof one.chapter = (...all) => {
          formatter.asked += 1;
          return one.chapter(...all);
        };
        return { ...one, chapter };
      }, [found.formatter]);
      return { ...found, formatter: formatter.fails ? ("failed" as const) : own };
    },
  };
});

beforeEach(() => {
  Object.assign(formatter, { fails: false, asked: 0 });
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
    line(words("Before anything else.")),
    heading(1, "The first gathering", "gathering"),
    line(words("They met on a Sunday."), footnote("sunday", cited(rivers.id, "12"))),
    line(
      words("Nobody expected it to last. "),
      words("It lasted the winter."),
      needed("winter", "Ask Ruth"),
      words(" It was cold."),
      footnote("cold", said(words("A "), words("very", "italic"), words(" cold one."))),
    ),
  ),
};

const withText = (...content: object[]) => ({
  "POST /pieces/11/editing": { token: "t", piece: { ...hall, text: block("doc", ...content) } },
});
type Routes = Record<string, object | null | (() => object)>;
function open(path = "/write/11", more: Routes = {}, who: object = me) {
  history.replaceState(null, "", path);
  let revision = hall.revision;
  const server = fakeServer({
    "GET /me": who,
    "GET /outline": sample(),
    "POST /pieces/11/editing": { token: "t", piece: hall },
    "POST /pieces/11/editing/leave": null,
    "PUT /pieces/11/text": () => ({ revision: ++revision, words: 1, saved_at: hall.updated_at }),
    ...sourcesModel().routes,
    ...more,
  });
  const site = { public_origin: "https://book.example.org" };
  render(<App origin={site.public_origin} site={site} />);
  return server;
}
const text = () => screen.findByRole("textbox", { name: /^Text of/ });
const editor = async () => {
  const { editor } = (await text()) as HTMLElement & { editor: Editor };
  return editor;
};
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

test.each([
  ["a footnote", "cold00000000"],
  ["a source that is needed", "winter000000"],
])("a link to %s leads to it", async (_, id) => {
  open(`/write/11#${id}`);
  const { state } = await editor();
  expect(noteAt(state)?.attrs.id).toBe(id);
  await settle();
  // So that opening it again later leads to where it was left.
  expect(location.hash).toBe("");
});

const details = () => within(screen.getByRole("region", { name: "Details" }));
const list = () => screen.getByRole("region", { name: "Footnotes" });
/** The notes under the text, as they read. */
const lines = () =>
  within(list())
    .queryAllByRole("listitem")
    .map((one) => one.textContent);
const printed = (...all: string[]) =>
  waitFor(() => {
    expect(lines()).toEqual(all);
  });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => {
  fireEvent.click(button(name));
};
/** The cursor right after a note. */
async function goTo(id: string) {
  const { state, view } = await editor();
  const found = allNotes(state.doc).find(({ node }) => node.attrs.id === id);
  if (found === undefined) throw new Error(`no ${id}`);
  act(() => {
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, found.pos + 1)));
  });
  await settle(200);
}
const partsOf = async (id: string) => {
  const { state } = await editor();
  const found = allNotes(state.doc).find(({ node }) => node.attrs.id === id);
  return (found?.node.attrs as FootnoteAttrs | undefined)?.parts;
};
/** As a person does it, letter by letter. */
function typeIn(field: HTMLElement, value: string) {
  field.focus();
  for (let at = 1; at <= value.length; at++)
    fireEvent.change(field, { target: { value: value.slice(0, at) } });
}
/** Into the words of a footnote, which look as they print. */
function writeIn(field: HTMLElement, write: (editor: Editor) => void) {
  const { editor } = field as HTMLElement & { editor: Editor };
  act(() => {
    field.focus();
    write(editor);
  });
}
const RIVERS = "Ann Doe and Bo Roe, A History of Rivers (Example Press, 1987)";

test("the notes stand under the text as the book prints them", async () => {
  open();
  await printed(`1. ${RIVERS}, 12.`, "2. A very cold one.");
  const shown = list();
  expect([...shown.querySelectorAll("i")].map((one) => one.textContent)).toEqual([
    ...["A History of Rivers", "very"],
  ]);
  // Never edited there, and not part of the text.
  expect((await text()).contains(shown)).toBe(false);
});

test("a chapter without notes has no list, and asks for no sources", async () => {
  const server = open("/write/11", withText(line(words("Nothing here."))));
  await text();
  await settle(1_000);
  expect(screen.queryByRole("region", { name: "Footnotes" })).toBeNull();
  expect(server.count("GET /sources")).toBe(0);
});

test("the notes are formatted once typing rests, and only if one of them changed", async () => {
  open();
  await printed(`1. ${RIVERS}, 12.`, "2. A very cold one.");
  const before = formatter.asked;
  const { view } = await editor();
  const type = (words: string, at = 1) => {
    act(() => {
      view.dispatch(view.state.tr.insertText(words, at));
    });
  };
  for (const letter of "Some more words") {
    type(letter);
    await settle(50);
  }
  await settle(1_000);
  expect(formatter.asked).toBe(before);
  const [first] = allNotes(view.state.doc);
  const pos = first?.pos ?? 0;
  act(() => {
    view.dispatch(view.state.tr.delete(pos, pos + 1));
  });
  for (let key = 0; key < 10; key++) {
    type("a");
    await settle(300);
  }
  expect(formatter.asked).toBe(before);
  await settle(400);
  expect(formatter.asked).toBe(before + 1);
  await printed("1. A very cold one.");
});

test("the first time, which takes the longest, waits until nobody types", async () => {
  open();
  fireEvent.keyDown(window, { key: "Tab" });
  const made = await editor();
  for (let key = 0; key < 30; key++) {
    fireEvent.keyDown(made.view.dom, { key: "a" });
    await settle(200);
  }
  expect(formatter.asked).toBe(0);
  await settle(1_500);
  await printed(`1. ${RIVERS}, 12.`, "2. A very cold one.");
});

test("a number in the list leads to its place, and the details say what it is", async () => {
  open();
  await printed(`1. ${RIVERS}, 12.`, "2. A very cold one.");
  press("Footnote 1, go to it in the text");
  await settle(200);
  expect(noteAt((await editor()).state)?.attrs.id).toBe("sunday000000");
  expect(document.activeElement).toBe(await text());
  expect(details().getByRole("heading", { level: 2, name: "Footnote 1" })).toBeTruthy();
  expect(details().getByRole("heading", { name: "A History of Rivers" })).toBeTruthy();
  expect(details().getByText("Doe, Ann, and Bo Roe. Book, 1987")).toBeTruthy();
  expect(details().getByRole<HTMLInputElement>("textbox", { name: "Page" }).value).toBe("12");
  expect(details().getByText("How it will print").nextElementSibling?.textContent).toBe(
    `1. ${RIVERS}, 12.`,
  );
  expect(details().getByRole("link", { name: "Open source" }).getAttribute("href")).toBe(
    `/sources/${rivers.id}`,
  );
});

test("the list is one stop for the Tab key, and the arrows go along it", async () => {
  open();
  await printed(`1. ${RIVERS}, 12.`, "2. A very cold one.");
  const numbers = within(list()).getAllByRole("button");
  expect(numbers.map((one) => one.tabIndex)).toEqual([0, -1]);
  numbers[0]?.focus();
  fireEvent.keyDown(numbers[0] as Element, { key: "ArrowDown" });
  expect(document.activeElement).toBe(numbers[1]);
  expect(numbers.map((one) => one.tabIndex)).toEqual([-1, 0]);
});

test("a page is put in at every key, and is one step to undo", async () => {
  open("/write/11#sunday000000");
  await printed(`1. ${RIVERS}, 12.`, "2. A very cold one.");
  const field = details().getByRole<HTMLInputElement>("textbox", { name: "Page" });
  typeIn(field, "45-47");
  expect(await partsOf("sunday000000")).toMatchObject([{ locator: { value: "45-47" } }]);
  await settle(400);
  await printed(`1. ${RIVERS}, 45–47.`, "2. A very cold one.");
  act(() => {
    field.blur();
  });
  const made = await editor();
  act(() => {
    made.commands.undo();
  });
  await settle(200);
  expect(field.value).toBe("12");
  // Without a page it is still a footnote.
  field.focus();
  fireEvent.change(field, { target: { value: "" } });
  expect(await partsOf("sunday000000")).toMatchObject([{ locator: null }]);
});

test("what was typed a moment ago is undone in the field too", async () => {
  open("/write/11#sunday000000");
  await printed(`1. ${RIVERS}, 12.`, "2. A very cold one.");
  const field = details().getByRole<HTMLInputElement>("textbox", { name: "Page" });
  typeIn(field, "45");
  field.focus();
  fireEvent.keyDown(field, { key: "Escape" });
  expect(document.activeElement).toBe(await text());
  const made = await editor();
  act(() => {
    made.commands.undo();
  });
  await settle(200);
  expect(field.value).toBe("12");
});

test("a place can be a time or a chapter too, also before it is typed", async () => {
  open("/write/11", withText(line(words("They met."), footnote("a", cited(rivers.id)))));
  await goTo("a00000000000");
  const kind = details().getByRole<HTMLSelectElement>("combobox", { name: "Kind of place" });
  expect([...kind.options].map((one) => one.text)).toEqual([
    ...["Page", "Time", "Chapter", "Section", "Number", "Volume"],
  ]);
  fireEvent.change(kind, { target: { value: "time" } });
  expect(await partsOf("a00000000000")).toMatchObject([{ locator: null }]);
  typeIn(details().getByRole("textbox", { name: "Time" }), "12:34");
  await settle(600);
  await printed(`1. ${RIVERS}, at 12:34.`);
  fireEvent.change(kind, { target: { value: "chapter" } });
  await settle(600);
  expect(kind.value).toBe("chapter");
  expect(await partsOf("a00000000000")).toMatchObject([
    { locator: { type: "chapter", value: "12:34" } },
  ]);
});

test("words are written with bold and italic", async () => {
  open("/write/11#cold00000000");
  await printed(`1. ${RIVERS}, 12.`, "2. A very cold one.");
  const field = details().getByRole("textbox", { name: "Words of the footnote" });
  expect(field.textContent).toBe("A very cold one.");
  writeIn(field, (own) => own.chain().focus("end").insertContent(" So cold.").run());
  writeIn(field, (own) => own.chain().selectAll().run());
  const bold = details().getByRole("button", { name: "Bold" });
  fireEvent.click(bold);
  expect(bold.getAttribute("aria-pressed")).toBe("true");
  expect(await partsOf("cold00000000")).toEqual([
    said(
      words("A ", "bold"),
      words("very", "bold", "italic"),
      words(" cold one. So cold.", "bold"),
    ),
  ]);
  await settle(600);
  await printed(`1. ${RIVERS}, 12.`, "2. A very cold one. So cold.");
  const made = await editor();
  act(() => {
    field.blur();
    made.commands.undo();
  });
  await settle(200);
  // All of it was one visit.
  expect(field.textContent).toBe("A very cold one.");
});

test("a note emptied of all words keeps those it had, and says so", async () => {
  open("/write/11#cold00000000");
  await text();
  const before = await partsOf("cold00000000");
  const field = details().getByRole("textbox", { name: "Words of the footnote" });
  writeIn(field, (own) =>
    own.chain().setTextSelection({ from: 2, to: 17 }).deleteSelection().run(),
  );
  expect(await partsOf("cold00000000")).toEqual([said(words("A"))]);
  writeIn(field, (own) => own.chain().clearContent(true).run());
  expect(await partsOf("cold00000000")).toEqual(before);
  expect(details().getByRole("alert").textContent).toBe(
    "A footnote cannot be empty. Until you write something here, it stays “A very cold one.”",
  );
  await settle(1_000);
  expect(field.textContent).toBe("");
  act(() => {
    field.blur();
  });
  expect(field.textContent).toBe("A very cold one.");
  expect(details().queryByRole("alert")).toBeNull();
});

test("a source that was removed still prints, and one that is not there says so", async () => {
  open(
    "/write/11",
    withText(
      line(words("One."), footnote("a", cited(gone.id))),
      line(words("Two."), footnote("b", cited(99, "7"))),
    ),
  );
  await printed("1. Ann Doe, letter to Poe, n.d., Example Library.", "2. [source missing], 7.");
  await goTo("a00000000000");
  expect(details().getByText(/^This source was removed from your sources\./)).toBeTruthy();
  expect(details().getByRole("link", { name: "Open source" })).toBeTruthy();
  await goTo("b00000000000");
  expect(details().getByText(/^This source is not among your sources\./)).toBeTruthy();
  expect(details().queryByRole("link", { name: "Open source" })).toBeNull();
  expect(button("Change source")).toBeTruthy();
});

test("a source that was added in another window is asked for once", async () => {
  const model = sourcesModel([rivers]);
  const server = open("/write/11", {
    ...model.routes,
    ...withText(line(words("One."), footnote("a", cited(rivers.id)))),
  });
  await printed(`1. ${RIVERS}.`);
  const asked = server.count("GET /sources");
  model.now.sources.push(news);
  const { view } = await editor();
  act(() => {
    const note = view.state.schema.nodeFromJSON(footnote("b", cited(news.id)));
    view.dispatch(view.state.tr.insert(1, note));
  });
  await printed("1. River News, September 1977.", `2. ${RIVERS}.`);
  expect(server.count("GET /sources")).toBe(asked + 1);
});

test("without the formatter the notes are there in plain words, and it can be tried again", async () => {
  formatter.fails = true;
  open("/write/11#sunday000000");
  await printed("1. Doe, Ann, and Bo Roe, A History of Rivers, p. 12", "2. A very cold one.");
  expect(within(list()).getByText(/^These are not yet as the book prints them/)).toBeTruthy();
  // Everything can be changed all the same.
  typeIn(details().getByRole("textbox", { name: "Page" }), "9");
  expect(await partsOf("sunday000000")).toMatchObject([{ locator: { value: "9" } }]);
  formatter.fails = false;
  fireEvent.click(within(list()).getByRole("button", { name: "Try again" }));
  await printed(`1. ${RIVERS}, 9.`, "2. A very cold one.");
});

test("sources that cannot be read leave the notes with what is known", async () => {
  open("/write/11", { "GET /sources": { error: "server_error", status: 500 } });
  await printed("1. a source, p. 12", "2. A very cold one.");
  expect(await within(list()).findByRole("button", { name: "Try again" })).toBeTruthy();
});

test("a page that is printed before the footnotes are ready has them in plain words", async () => {
  open("/write/11", { "GET /sources": () => new Promise(() => undefined) });
  await text();
  const notes = await screen.findByRole("region", { name: "Footnotes" });
  expect(notes.textContent).toContain("Getting the footnotes ready");
  expect(notes.querySelector(".note-list-plain")?.textContent).toContain("2. A very cold one.");
});

test("another source takes the place of the one there, by the keyboard alone", async () => {
  open("/write/11#sunday000000");
  await printed(`1. ${RIVERS}, 12.`, "2. A very cold one.");
  press("Change source");
  const dialog = within(screen.getByRole("dialog", { name: "Change source" }));
  const search = dialog.getByRole("combobox", { name: "Find a source" });
  expect(document.activeElement).toBe(search);
  // What was removed cannot be chosen.
  expect(dialog.queryByRole("option", { name: /Poe/ })).toBeNull();
  fireEvent.change(search, { target: { value: "chapel courier" } });
  const [option] = dialog.getAllByRole("option");
  expect(option?.getAttribute("aria-selected")).toBe("true");
  expect(search.getAttribute("aria-activedescendant")).toBe(option?.id);
  fireEvent.keyDown(search, { key: "Enter" });
  const page = dialog.getByRole<HTMLInputElement>("textbox", { name: "Page" });
  await settle();
  expect(document.activeElement).toBe(page);
  expect(page.value).toBe("12");
  fireEvent.change(page, { target: { value: "3" } });
  fireEvent.submit(page);
  await settle(600);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(details().getByRole("heading", { name: "The café that was a chapel" })).toBeTruthy();
  expect(lines()[0]).toBe(
    "1. Zoë Šimek, “The Café That Was a Chapel,” Springfield Courier, May 2, 1951, 3.",
  );
  // The one that was used last comes first the next time.
  press("Change source");
  expect(within(screen.getByRole("dialog")).getAllByRole("option")[0]?.textContent).toContain(
    "The café that was a chapel",
  );
});

test("nothing found is said, and Escape changes nothing", async () => {
  open("/write/11#sunday000000");
  await text();
  const before = await partsOf("sunday000000");
  await waitFor(() => button("Change source"));
  press("Change source");
  const dialog = screen.getByRole("dialog");
  const search = await within(dialog).findByRole("combobox");
  fireEvent.change(search, { target: { value: "zebra" } });
  expect(within(dialog).getByRole("status").textContent).toBe("No source has these words.");
  fireEvent.keyDown(search, { key: "Enter" });
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(await partsOf("sunday000000")).toEqual(before);
});

test("a note of several parts lists them, and they can be added, moved, and taken out", async () => {
  open("/write/11#sunday000000");
  await printed(`1. ${RIVERS}, 12.`, "2. A very cold one.");
  press("Add words");
  await settle();
  const field = details().getByRole("textbox", { name: "Words of the footnote, part 2" });
  expect(document.activeElement).toBe(field);
  // Nothing is in it until something is written, and nothing is left when it is empty again.
  expect(await partsOf("sunday000000")).toHaveLength(1);
  writeIn(field, (own) => own.commands.insertContent("Not so."));
  expect(await partsOf("sunday000000")).toHaveLength(2);
  await settle(200);
  expect(document.activeElement).toBe(field);
  writeIn(field, (own) => own.commands.clearContent(true));
  expect(await partsOf("sunday000000")).toHaveLength(1);
  await settle(200);
  expect(document.activeElement).toBe(field);
  writeIn(field, (own) => own.commands.insertContent("But see"));
  await settle(200);
  press("Move part 2 up");
  await settle(600);
  // It cannot go further up, so the way back is at hand.
  expect(document.activeElement).toBe(button("Move part 1 down"));
  expect(await partsOf("sunday000000")).toMatchObject([{ type: "words" }, { type: "source" }]);
  expect(lines()[0]).toBe(`1. But see ${RIVERS}, 12.`);
  press("Take out part 1");
  await settle(600);
  expect(await partsOf("sunday000000")).toMatchObject([{ type: "source" }]);
  expect(screen.queryByRole("button", { name: /^Take out/ })).toBeNull();
  // Each of them was a step.
  const made = await editor();
  act(() => {
    made.commands.undo();
  });
  expect(await partsOf("sunday000000")).toHaveLength(2);
});

test("what stands before and after a source is shown where there is some", async () => {
  open(
    "/write/11",
    withText(
      line(words("One."), footnote("a", cited(rivers.id, null, { prefix: "See" }))),
      line(words("Two."), footnote("b", cited(rivers.id))),
    ),
  );
  await goTo("a00000000000");
  const before = () =>
    details().getByRole<HTMLTextAreaElement>("textbox", { name: "Words before it" });
  expect(before().value).toBe("See");
  await goTo("b00000000000");
  expect(details().queryByRole("textbox", { name: "Words before it" })).toBeNull();
  press("Words before or after it");
  typeIn(before(), "See");
  await settle(600);
  expect(lines()[1]).toBe("2. See Doe and Roe, A History of Rivers.");
});

test("a source that is needed has the claim and a private note, and becomes a footnote", async () => {
  open("/write/11#winter000000");
  await printed(`1. ${RIVERS}, 12.`, "2. A very cold one.");
  expect(details().getByRole("heading", { level: 2, name: "Source needed" })).toBeTruthy();
  expect(details().getByRole("heading", { name: "It lasted the winter." })).toBeTruthy();
  expect(details().getByText("Not cited yet")).toBeTruthy();
  const note = details().getByRole<HTMLTextAreaElement>("textbox", {
    name: "What you suspect, and where to look",
  });
  expect(note.value).toBe("Ask Ruth");
  typeIn(note, "Ask Ellen");
  press("Choose source");
  const dialog = within(screen.getByRole("dialog", { name: "Choose source" }));
  expect(dialog.getByText(/Ask Ellen/)).toBeTruthy();
  fireEvent.click(dialog.getByRole("option", { name: /Rivers/ }));
  fireEvent.change(dialog.getByRole("textbox", { name: "Page" }), { target: { value: "3" } });
  fireEvent.click(dialog.getByRole("button", { name: "Put it in the footnote" }));
  await settle(600);
  expect(details().getByRole("heading", { level: 2, name: "Footnote 2" })).toBeTruthy();
  expect(lines()[1]).toBe("2. Doe and Roe, A History of Rivers, 3.");
  const made = await editor();
  const { state } = made;
  expect(noteAt(state)?.attrs.id).toBe("winter000000");
  act(() => {
    made.commands.undo();
  });
  const back = noteAt((await editor()).state);
  expect(back).toMatchObject({ kind: "sourceNeeded", attrs: { note: "Ask Ellen" } });
});

test("a mark and a footnote are taken out from their details, and the cursor stays there", async () => {
  open("/write/11#winter000000");
  await printed(`1. ${RIVERS}, 12.`, "2. A very cold one.");
  press("Remove mark");
  await settle(200);
  expect(document.activeElement).toBe(await text());
  await goTo("cold00000000");
  press("Remove footnote");
  await settle(600);
  expect(allNotes((await editor()).state.doc)).toHaveLength(1);
  await printed(`1. ${RIVERS}, 12.`);
});

/** Without the mark buttons, which have names like those of what they make. */
const shows = (name: string | RegExp) => screen.queryByRole("heading", { name, level: 2 }) !== null;

test("right after a footnote, a mark that is made is what the details show, until the cursor moves", async () => {
  open();
  await goTo("cold00000000");
  expect(shows("Footnote 2")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Editing" }));
  for (const [name, field] of [
    ["Come back", "What is left to do"],
    ["Re-edit", "Note to yourself"],
    ["I like this", "Note to yourself"],
  ] as const) {
    fireEvent.click(within(screen.getByRole("toolbar")).getByRole("button", { name }));
    await settle(400);
    expect(shows(name)).toBe(true);
    expect(details().queryByRole("button", { name: "Add words" })).toBeNull();
    // Its note is written, and that moves no cursor.
    typeIn(details().getByRole("textbox", { name: field }), "Ask");
    await settle(400);
    expect(shows(name)).toBe(true);
    // A press on the number shows the footnote again, where the cursor is already.
    fireEvent.click((await text()).querySelector('[data-note-id="cold00000000"]') as Element);
    await settle();
    expect(shows("Footnote 2")).toBe(true);
    // And one on the mark shows the mark.
    const kind = { "Come back": "comeBack", "Re-edit": "reEdit", "I like this": "like" }[name];
    fireEvent.click((await text()).querySelector(`.mark-label-${kind}`) as Element);
    await settle();
    expect(shows(name)).toBe(true);
    await goTo("sunday000000");
    expect(shows("Footnote 1")).toBe(true);
    await goTo("cold00000000");
    expect(shows("Footnote 2")).toBe(true);
    fireEvent.click(within(screen.getByRole("toolbar")).getByRole("button", { name }));
    await settle(400);
    expect(shows("Footnote 2")).toBe(true); // it is taken off again
  }
});

test("Stop here right after a footnote shows its note, also where the place was one already", async () => {
  open();
  await goTo("cold00000000");
  const field = () => details().queryByRole("textbox", { name: "What is left to do" });
  press("Stop here");
  expect(shows("Come back here")).toBe(true);
  expect(document.activeElement).toBe(field());
  const { state, view } = await editor();
  const at = state.selection.from;
  // Between the two the cursor is at both.
  act(() => {
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, at - 1)));
  });
  await settle(400);
  expect(shows("Footnote 2")).toBe(true);
  press("Stop here");
  expect(shows("Come back here")).toBe(true);
  expect(document.activeElement).toBe(field());
});

test.each([24, 51])("the same in the sheet with the details, at %d rem", async (rem) => {
  setWidth(rem);
  setDeviceFinger(true);
  open();
  await goTo("cold00000000");
  fireEvent.click(screen.getByRole("button", { name: "Editing" }));
  await settle();
  fireEvent.click(within(screen.getByRole("toolbar")).getByRole("button", { name: "Come back" }));
  await settle(400);
  press(/details$/i);
  const sheet = within(screen.getByRole("dialog", { name: "Come back" }));
  expect(sheet.getByRole("textbox", { name: "What is left to do" })).toBeTruthy();
  expect(sheet.queryByRole("button", { name: "Add words" })).toBeNull();
});

test("one that is not checked says so, and only This is right changes that", async () => {
  const unsure = footnote("a", cited(rivers.id, "12"));
  unsure.attrs.unsure = true;
  open("/write/11", withText(line(words("One."), unsure)));
  await printed(`1. ${RIVERS}, 12. Not checked yet`);
  await goTo("a00000000000");
  typeIn(details().getByRole("textbox", { name: "Page" }), "13");
  await settle(600);
  await printed(`1. ${RIVERS}, 13. Not checked yet`);
  press("This is right");
  await settle(600);
  await printed(`1. ${RIVERS}, 13.`);
  expect(screen.queryByRole("button", { name: "This is right" })).toBeNull();
});

test("a chapter that is open elsewhere shows its notes, and lets nothing be changed", async () => {
  const editing = { device: "Tablet", name: "Test Admin", mine: true, since: hall.updated_at };
  open("/write/11", {
    "POST /pieces/11/editing": { error: "open_elsewhere", status: 409, editing },
    "GET /pieces/11": { ...hall, editing },
  });
  await printed(`1. ${RIVERS}, 12.`, "2. A very cold one.");
  press("Footnote 1, go to it in the text");
  await settle(200);
  expect(details().getByRole<HTMLInputElement>("textbox", { name: "Page" }).readOnly).toBe(true);
  expect(details().getByRole("link", { name: "Open source" })).toBeTruthy();
  for (const name of ["Change source", "Remove footnote", "Add words", "Add another source"])
    expect(screen.queryByRole("button", { name })).toBeNull();
  await goTo("cold00000000");
  expect(
    details().getByRole("textbox", { name: "Words of the footnote" }).getAttribute("aria-readonly"),
  ).toBe("true");
  expect(details().queryByRole("button", { name: "Bold" })).toBeNull();
});

test("words there is no room for are said not to be in the footnote", async () => {
  open("/write/11#cold00000000");
  await text();
  const before = "word ".repeat(1_990).trim();
  const field = details().getByRole("textbox", { name: "Words of the footnote" });
  writeIn(field, (own) => own.commands.setContent(before, { emitUpdate: true }));
  expect(details().queryByRole("alert")).toBeNull();
  writeIn(field, (own) => own.commands.insertContent("x".repeat(100)));
  expect(details().getByRole("alert").textContent).toMatch(/^There is no room for all of this/);
  expect(((await partsOf("cold00000000")) as Part[])[0]).toEqual(said(words(before)));
});

test("on a phone a press on a number opens its details over the page", async () => {
  setWidth(24);
  setDeviceFinger(true);
  open();
  await printed(`1. ${RIVERS}, 12.`, "2. A very cold one.");
  fireEvent.click((await text()).querySelector('[data-note-id="cold00000000"]') as Element);
  await settle(200);
  const sheet = within(screen.getByRole("dialog", { name: "Footnote 2" }));
  expect(sheet.getByRole("textbox", { name: "Words of the footnote" })).toBeTruthy();
  fireEvent.click(sheet.getByRole("button", { name: "Remove footnote" }));
  await settle(200);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("in Focus the details open over the page too", async () => {
  open();
  await printed(`1. ${RIVERS}, 12.`, "2. A very cold one.");
  fireEvent.click(within(screen.getByRole("group", { name: "View" })).getByText("Focus"));
  fireEvent.click((await text()).querySelector('[data-note-id="sunday000000"]') as Element);
  await settle(200);
  expect(screen.getByRole("dialog", { name: "Footnote 1" })).toBeTruthy();
});

test("a screen reader hears what a footnote says when the cursor comes to it", async () => {
  open();
  await printed(`1. ${RIVERS}, 12.`, "2. A very cold one.");
  await goTo("cold00000000");
  expect(screen.getByText("Footnote 2. A very cold one.")).toBeTruthy();
});

test("what is copied has the notes as they are printed", async () => {
  open();
  await printed(`1. ${RIVERS}, 12.`, "2. A very cold one.");
  const made = await editor();
  act(() => {
    made.commands.selectAll();
  });
  const page = document.createElement("div");
  page.innerHTML = toClipboard(await text(), "copy");
  expect([...page.querySelectorAll("[data-note-line]")].map((one) => one.innerHTML)).toEqual([
    `[1] Ann Doe and Bo Roe, <em>A History of Rivers</em> (Example Press, 1987), 12.`,
    `[2] A <em>very</em> cold one.`,
  ]);
});
