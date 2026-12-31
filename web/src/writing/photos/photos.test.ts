import type { Editor } from "@tiptap/core";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { AllSelection, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { afterEach, expect, test, vi } from "vitest";
import { addSceneBreak } from "../commands";
import { makeEditor } from "../makeEditor";
import { canMark, stopHere } from "../marking";
import { insertFootnote } from "../notes/commands";
import { placeAt } from "../reading";
import * as sample from "../sampleText";
import { toClipboard } from "../../testing";
import { captionOf, changePhoto, insertPhoto, movePhoto, removePhoto } from "./commands";
import type { PhotoFacts } from "./facts";
import { isSmall, type PhotoAttrs } from "./shape";

/** Photos in the editor: the keys, moving, the clipboard, and undo. */

let editor: Editor;
afterEach(() => {
  editor.destroy();
  document.body.replaceChildren();
});

const { words } = sample;
const p = (text = "") => sample.line(...(text === "" ? [] : [words(text)]));
const photo = sample.photo;
function open(...content: object[]) {
  editor = makeEditor({ element: document.body, text: { type: "doc", content } });
  return editor;
}
const shape = () => editor.state.doc.toString().replaceAll(/^doc\(|\)$/g, "");
const photos = () =>
  editor.state.doc.children
    .filter(({ type }) => type.name === "photo")
    .map(({ attrs }) => attrs as PhotoAttrs);
const ids = () => photos().map(({ id }) => id.replace(/0+$/, ""));
/** Of the photo that is selected, or null. */
const chosen = () => {
  const { selection } = editor.state;
  if (!(selection instanceof NodeSelection)) return null;
  return (selection.node.attrs as PhotoAttrs).id.replace(/0+$/, "");
};
const placeOf = (id: string) => {
  let found = -1;
  editor.state.doc.forEach((node, pos) => {
    if (node.attrs.id === id.padEnd(12, "0")) found = pos;
  });
  return found;
};
const choose = (id: string) => {
  const { tr, doc } = editor.state;
  editor.view.dispatch(tr.setSelection(NodeSelection.create(doc, placeOf(id))));
};
const cursor = (pos: number) => {
  const { tr, doc } = editor.state;
  editor.view.dispatch(tr.setSelection(TextSelection.create(doc, pos)));
};
/** As a key does it: what it is, and then the letter that comes of it. */
const press = (key: string, more: KeyboardEventInit = {}) => {
  const init = { key, bubbles: true, cancelable: true, ...more };
  const down = new KeyboardEvent("keydown", init);
  editor.view.dom.dispatchEvent(down);
  if (down.defaultPrevented || key.length !== 1 || more.ctrlKey === true) return;
  // The editor reads the letter from this, as browsers have it.
  const letter = { charCode: key.charCodeAt(0) };
  editor.view.dom.dispatchEvent(new KeyboardEvent("keypress", { ...init, ...letter }));
};
const before = (inputType: string, data: string | null = null) => {
  const init = { inputType, data, bubbles: true, cancelable: true };
  const event = new InputEvent("beforeinput", init);
  Object.assign(event, { getTargetRanges: () => [] });
  editor.view.dom.dispatchEvent(event);
  return event.defaultPrevented;
};

// --- typing

test("a letter with a photo selected begins a paragraph below it, and the photo stays", () => {
  open(p("a"), photo(1, "one"), p("b"));
  choose("one");
  press("x");
  press("y"); // the second is typed in the text, as in every other paragraph
  expect(shape()).toBe('paragraph("a"), photo, paragraph("x"), paragraph("b")');
  expect(editor.state.selection).toBeInstanceOf(TextSelection);
  expect(editor.state.selection.head).toBe(placeOf("one") + 3);
  editor.commands.undo();
  expect(shape()).toBe('paragraph("a"), photo, paragraph("b")');
  expect(chosen()).toBe("one");
});

test("the keys that only do something with Ctrl leave a selected photo alone", () => {
  open(photo(1, "one"), p("b"));
  choose("one");
  const was = editor.state.doc;
  for (const key of ["b", "i"]) press(key, { ctrlKey: true });
  for (const key of ["p", "t", "7"]) press(key, { ctrlKey: true, altKey: true });
  press("Shift", { shiftKey: true });
  expect(editor.state.doc.eq(was)).toBe(true);
  expect(chosen()).toBe("one");
});

test.each([{}, { shiftKey: true }])("Enter makes a paragraph below a photo %o", (more) => {
  open(photo(1, "one"), p("b"));
  choose("one");
  press("Enter", more);
  expect(shape()).toBe('photo, paragraph, paragraph("b")');
  expect(editor.state.selection.head).toBe(2);
});

test("a keyboard that names no key writes below the photo too, and its Backspace takes it out", () => {
  open(p("a"), photo(1, "one"), p("b"));
  choose("one");
  press("Unidentified");
  expect(shape()).toBe('paragraph("a"), photo, paragraph, paragraph("b")');
  expect(before("deleteContentBackward")).toBe(true);
  expect(shape()).toBe('paragraph("a"), paragraph("b")');
  editor.commands.undo();
  expect(shape()).toContain("photo");
  // With no key at all, as from a voice.
  open(p("a"), photo(1, "one"), p("b"));
  choose("one");
  expect(before("insertText", "said")).toBe(true);
  expect(shape()).toBe('paragraph("a"), photo, paragraph("said"), paragraph("b")');
  choose("one");
  expect(before("insertText", "two\nlines")).toBe(true);
  expect(shape()).toBe(
    'paragraph("a"), photo, paragraph("two"), paragraph("lines"), paragraph("said"), paragraph("b")',
  );
  choose("one");
  expect(before("insertParagraph")).toBe(true);
  expect(shape()).toContain("photo, paragraph, paragraph");
});

test("a composed word begins a paragraph below", () => {
  open(photo(1, "one"));
  choose("one");
  editor.view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  expect(shape()).toBe("photo, paragraph");
  expect(editor.state.selection.head).toBe(2);
});

test("what cannot be written in is not changed by any key", () => {
  open(p("a"), photo(1, "one"));
  choose("one");
  editor.setEditable(false);
  for (const key of ["Unidentified", "Enter", "Backspace", "x"]) press(key);
  before("insertText", "x");
  expect(shape()).toBe('paragraph("a"), photo');
});

// --- taking out

test.each([
  ["the paragraph after it", p("b")],
  ["an empty one", p()],
  ["a heading", sample.heading(1, "b", "head")],
])("Backspace at the start of %s selects the photo, and a second takes it out", (_, after) => {
  open(p("a"), photo(1, "one"), after);
  cursor(placeOf("one") + 2);
  press("Backspace");
  expect(chosen()).toBe("one");
  press("Backspace");
  expect(photos()).toEqual([]);
  expect(editor.state.doc.childCount).toBe(2);
  editor.commands.undo();
  expect(ids()).toEqual(["one"]);
  expect(chosen()).toBe("one");
});

test("so does a whole word or line, and Delete before a photo", () => {
  open(p("a"), photo(1, "one"), p("b"));
  for (const more of [{ ctrlKey: true }, { altKey: true }, { shiftKey: true }]) {
    cursor(5);
    press("Backspace", more);
    expect(chosen()).toBe("one");
  }
  cursor(5);
  expect(before("deleteSoftLineBackward")).toBe(true);
  expect(chosen()).toBe("one");
  cursor(2);
  press("Delete");
  expect(chosen()).toBe("one");
  press("Delete");
  expect(shape()).toBe('paragraph("a"), paragraph("b")');
});

test("in a list or quote it first ends that, and in the middle of words it is a Backspace", () => {
  open(photo(1, "one"), {
    ...{ type: "bulletList", content: [{ type: "listItem", content: [p("b")] }] },
  });
  cursor(4);
  press("Backspace");
  expect(shape()).toBe('photo, paragraph("b")');
  press("Backspace");
  expect(chosen()).toBe("one");
  cursor(3);
  press("Backspace");
  expect(chosen()).toBeNull();
});

test("a chapter of only a photo is an empty one without it", () => {
  open(photo(1, "one"));
  choose("one");
  press("Backspace");
  expect(shape()).toBe("paragraph");
  editor.commands.undo();
  expect(ids()).toEqual(["one"]);
});

// --- before the first and behind the last

test("the cursor gets before a photo at the start and behind one at the end, and back", () => {
  open(photo(1, "one"), photo(2, "two"));
  choose("one");
  press("ArrowUp");
  expect(editor.state.selection).toBeInstanceOf(GapCursor);
  press("Enter");
  expect(shape()).toBe("paragraph, photo, photo");
  choose("two");
  press("ArrowDown");
  expect(editor.state.selection).toBeInstanceOf(GapCursor);
  press("x");
  expect(shape()).toBe('paragraph, photo, photo, paragraph("x")');
  editor.commands.undo();
  editor.view.dispatch(
    editor.state.tr.setSelection(new GapCursor(editor.state.doc.resolve(placeOf("two") + 1))),
  );
  press("Backspace");
  expect(chosen()).toBe("two");
});

test("Ctrl+Home and Ctrl+End go before a photo at the start, and behind one at the end", () => {
  open(photo(1, "one"), p("a"), photo(2, "two"));
  cursor(3);
  press("Home", { ctrlKey: true });
  expect(editor.state.selection).toBeInstanceOf(GapCursor);
  expect(editor.state.selection.head).toBe(0);
  press("x");
  expect(shape()).toBe('paragraph("x"), photo, paragraph("a"), photo');
  press("End", { ctrlKey: true });
  expect(editor.state.selection).toBeInstanceOf(GapCursor);
  press("y");
  expect(shape()).toBe('paragraph("x"), photo, paragraph("a"), photo, paragraph("y")');
  // Words are left to the browser, and so is a selection up to there.
  const was = editor.state.selection;
  press("Home", { ctrlKey: true });
  press("Home", { ctrlKey: true, shiftKey: true });
  expect(editor.state.selection.eq(was)).toBe(true);
});

test("a photo is still selected when the focus comes back other than by the mouse", async () => {
  open(p("a"), photo(1, "one"), p("b"));
  const button = document.body.appendChild(document.createElement("button"));
  editor.view.dom.focus();
  choose("one");
  button.focus();
  editor.view.dom.focus();
  await new Promise((done) => setTimeout(done, 30));
  expect(chosen()).toBe("one");
  press("x");
  expect(shape()).toBe('paragraph("a"), photo, paragraph("x"), paragraph("b")');
});

test("a key of a word that is put together makes its line first, whatever it is called", () => {
  for (const key of ["Process", "Dead", "h"]) {
    open(photo(1, "one"), photo(2, "two"));
    choose("one");
    editor.view.dom.dispatchEvent(
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- browsers tell it by this
      new KeyboardEvent("keydown", { key, keyCode: 229, bubbles: true, cancelable: true }),
    );
    expect(shape()).toBe("photo, paragraph, photo");
    editor.destroy();
  }
  open(p());
});

// --- putting one in

test("a photo is put below the paragraph of the cursor, and is selected", () => {
  open(p("abc"), p("d"));
  cursor(2);
  const id = insertPhoto(editor, 7);
  expect(shape()).toBe('paragraph("abc"), photo, paragraph("d")');
  expect(photos()).toEqual([{ id, photo_id: 7, size: "text", caption: null }]);
  expect(chosen()).toBe(id.replace(/0+$/, ""));
  // The next one is below it, and each is a step of its own to undo.
  insertPhoto(editor, 8);
  expect(photos().map(({ photo_id }) => photo_id)).toEqual([7, 8]);
  editor.commands.undo();
  editor.commands.undo();
  expect(shape()).toBe('paragraph("abc"), paragraph("d")');
});

test("in the place of an empty line, and below a whole list", () => {
  open(p("a"), p(), p("b"));
  cursor(4);
  insertPhoto(editor, 7);
  expect(shape()).toBe('paragraph("a"), photo, paragraph("b")');
  open({ type: "blockquote", content: [p("a"), p()] }, p("b"));
  cursor(5);
  insertPhoto(editor, 7);
  expect(shape()).toBe('blockquote(paragraph("a"), paragraph), photo, paragraph("b")');
  open(photo(1, "one"));
  editor.view.dispatch(editor.state.tr.setSelection(new GapCursor(editor.state.doc.resolve(0))));
  insertPhoto(editor, 7);
  expect(photos().map(({ photo_id }) => photo_id)).toEqual([7, 1]);
  open(p("a"), p("b"));
  editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)));
  insertPhoto(editor, 7);
  expect(shape()).toBe('paragraph("a"), paragraph("b"), photo');
});

// --- moving

test("up and down, one block at a time, as far as the ends, and undone", () => {
  open(p("a"), { type: "blockquote", content: [p("b")] }, photo(1, "one", { size: "half" }));
  const [was] = photos();
  choose("one");
  expect(movePhoto(editor, "one".padEnd(12, "0"), 1)).toBe(false);
  expect(movePhoto(editor, "one".padEnd(12, "0"), -1)).toBe(true);
  expect(shape()).toBe('paragraph("a"), photo, blockquote(paragraph("b"))');
  expect(chosen()).toBe("one");
  movePhoto(editor, "one".padEnd(12, "0"), -1);
  expect(shape()).toBe('photo, paragraph("a"), blockquote(paragraph("b"))');
  expect(movePhoto(editor, "one".padEnd(12, "0"), -1)).toBe(false);
  movePhoto(editor, "one".padEnd(12, "0"), 1);
  expect(shape()).toBe('paragraph("a"), photo, blockquote(paragraph("b"))');
  expect(photos()).toEqual([was]);
  editor.commands.undo();
  editor.commands.undo();
  editor.commands.undo();
  expect(shape()).toBe('paragraph("a"), blockquote(paragraph("b")), photo');
});

test("moved past a heading, that keeps all it has", () => {
  open(sample.heading(1, "First", "first", { note: "Mine", status: "ready" }), photo(1, "one"));
  const heading = editor.state.doc.child(0).toJSON() as unknown;
  choose("one");
  movePhoto(editor, "one".padEnd(12, "0"), -1);
  expect(editor.state.doc.child(1).toJSON()).toEqual(heading);
});

// --- the clipboard

test("what is pasted while a photo is selected comes below it", () => {
  open(p("a"), photo(1, "one"), p("b"));
  choose("one");
  editor.view.pasteText("c");
  expect(shape()).toBe('paragraph("a"), photo, paragraph("c"), paragraph("b")');
  choose("one");
  editor.view.pasteHTML("<p>d</p><p>e</p>");
  expect(shape()).toBe(
    'paragraph("a"), photo, paragraph("d"), paragraph("e"), paragraph("c"), paragraph("b")',
  );
  open(photo(1, "one"), p("b"));
  choose("one");
  editor.view.pasteHTML('<h2 data-level="1">Head</h2><p>f</p>');
  expect(shape()).toBe('photo, heading("Head"), paragraph("f"), paragraph("b")');
});

test("one that is cut goes below the one that is selected, into another chapter too", () => {
  open(photo(1, "one"), p("a"), photo(2, "two", { size: "page", caption: [words("Own")] }));
  const [, two] = photos();
  choose("two");
  const html = toClipboard(editor.view.dom, "cut");
  expect(ids()).toEqual(["one"]);
  choose("one");
  editor.view.pasteHTML(html);
  expect(ids()).toEqual(["one", "two"]);
  expect(shape()).toBe('photo, photo, paragraph("a")');
  editor.commands.undo();
  expect(ids()).toEqual(["one"]);
  editor.destroy();
  open(p("elsewhere"));
  cursor(4);
  editor.view.pasteHTML(html);
  expect(photos()).toEqual([two]);
});

test.each([
  ['<p>Words</p><img src="https://example.org/a.jpg">', true],
  ['<img src="https://example.org/a.jpg" width="600">', true],
  ['<p>Words <img src="https://example.org/smile.png" width="16" height="16"></p>', false],
  ["<p>Words</p>", false],
])("the pictures of a page outside are left out, and it is said: %s", (html, isSaid) => {
  open(p("a"));
  const told = vi.fn();
  editor.view.dom.addEventListener("notesmissing", (event) => {
    told((event as CustomEvent).detail);
  });
  cursor(2);
  editor.view.pasteHTML(html);
  expect(photos()).toEqual([]);
  expect(told.mock.calls).toEqual(isSaid ? [["pictures"]] : []);
});

test("so it is for a picture that is on the clipboard by itself", () => {
  open(p("a"));
  const told = vi.fn();
  editor.view.dom.addEventListener("notesmissing", told);
  const paste = (files: File[]) => {
    const clipboardData = { files, types: ["Files"], getData: () => "" };
    const event = new Event("paste", { bubbles: true, cancelable: true });
    editor.view.dom.dispatchEvent(Object.assign(event, { clipboardData }));
  };
  paste([new File(["x"], "image.png", { type: "image/png" })]);
  expect(told).toHaveBeenCalledTimes(1);
  paste([new File(["x"], "a.txt", { type: "text/plain" })]);
  expect(told).toHaveBeenCalledTimes(1);
  expect(shape()).toBe('paragraph("a")');
});

// --- what the panel changes

test("the size and the caption, and a visit to the caption is one step to undo", () => {
  open(p("a"), photo(1, "one"));
  choose("one");
  const id = "one".padEnd(12, "0");
  expect(changePhoto(editor, id, { size: "half" })).toBe(true);
  expect(chosen()).toBe("one"); // and its panel stays
  for (const said of ["T", "Th", "The"]) changePhoto(editor, id, { caption: [said].map(run) }, 5);
  expect(photos()).toEqual([{ id, photo_id: 1, size: "half", caption: [words("The")] }]);
  editor.commands.undo();
  expect(photos()[0]).toMatchObject({ size: "half", caption: null });
  editor.commands.undo();
  expect(photos()[0]).toMatchObject({ size: "text" });
  expect(changePhoto(editor, "none".padEnd(12, "0"), { size: "half" })).toBe(false);
  expect(removePhoto(editor, id)).toBe(true);
  expect(photos()).toEqual([]);
});
const run = (text: string) => ({ type: "text" as const, text });

test("a caption has no more than it may, and no halves of characters", () => {
  const half = "\ud83d";
  expect(captionOf([run(`a${half}b\0`), run("c")])).toEqual([run("abc")]);
  expect(captionOf([run(half)])).toEqual([]);
  expect(captionOf([{ ...run("a"), marks: [{ type: "bold" }] }, run("b")])).toEqual([
    { ...run("a"), marks: [{ type: "bold" }] },
    run("b"),
  ]);
  expect(captionOf([run("🙂".repeat(2_000))])).toHaveLength(1);
  expect(captionOf([run("🙂".repeat(2_001))])).toBeNull();
});

test("how large a photo has to be to print well, as the exports ask for it", () => {
  // 5.5 inches of 300 pixels, or two thirds of 9 inches high.
  expect(isSmall("text", 1650, 1200)).toBe(false);
  expect(isSmall("text", 1649, 1200)).toBe(true);
  expect(isSmall("half", 825, 600)).toBe(false);
  expect(isSmall("half", 824, 600)).toBe(true);
  expect(isSmall("text", 900, 1800)).toBe(false);
  expect(isSmall("text", 899, 1700)).toBe(true);
  expect(isSmall("page", 900, 1800)).toBe(true);
  expect(isSmall("page", null, null)).toBe(false);
});

// --- beside the rest

test("no private mark stands on a photo, and other things go below it", () => {
  open(photo(1, "one"), p("b"));
  choose("one");
  expect(canMark(editor.state, "reEdit")).toBe(false);
  expect(canMark(editor.state, "like")).toBe(false);
  stopHere(editor);
  expect(shape()).toBe('photo, paragraph(stop), paragraph("b")');
  choose("one");
  insertFootnote(editor, [{ type: "words", content: [run("x")] }]);
  expect(shape()).toMatch(/^photo, paragraph\(footnote\)/);
  choose("one");
  addSceneBreak(editor);
  expect(shape()).toMatch(/^photo, sceneBreak/);
  editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)));
  for (const node of photos()) expect(Object.keys(node)).toHaveLength(4);
});

test("the place says which photo is selected", () => {
  open(sample.heading(1, "Head", "head"), photo(1, "one"), p("b"));
  choose("one");
  const at = () => placeAt(editor.state.doc, editor.state.selection);
  expect(at()).toMatchObject({ photo: "one000000000", heading_id: "head00000000" });
  cursor(placeOf("one") + 2);
  expect(at().photo).toBeNull();
});

// --- the look

/** What the library knows of each, as the tests say it. */
function factsOf(known: Record<number, ReturnType<PhotoFacts["of"]>>) {
  const watchers = new Set<() => void>();
  const facts: PhotoFacts = {
    of: (id) => known[id] ?? null,
    want: vi.fn(),
    again: vi.fn(),
    put: vi.fn(),
    watch: (tell) => {
      watchers.add(tell);
      return () => watchers.delete(tell);
    },
  };
  return {
    facts,
    now: (id: number, is: ReturnType<PhotoFacts["of"]>) => {
      known[id] = is;
      for (const tell of watchers) tell();
    },
  };
}
const hall = {
  ...{ caption: [run("The hall")], credit: "Photo: Ann Lee", width: 1200, height: 800 },
  ...{ state: "ready" as const, removed: false, file: "a1a1a1a1a1a1" },
};
const figures = () => [...editor.view.dom.querySelectorAll("figure")];
function show(facts: PhotoFacts, ...content: object[]) {
  editor = makeEditor({ element: document.body, text: { type: "doc", content }, photos: facts });
}

test("a photo has its room before the picture is there, its caption, and its credit", () => {
  const { facts } = factsOf({ 1: hall, 2: { ...hall, credit: "" } });
  show(
    facts,
    photo(1, "one"),
    photo(1, "two", { size: "half", caption: [words("Own", "italic")] }),
    photo(2, "three", { size: "page", caption: [] }),
  );
  const [one, two, three] = figures();
  const room = one?.querySelector("canvas");
  // Wide enough for any page. The style makes it as small as it has to be, in the same shape.
  expect((room?.width ?? 0) / (room?.height ?? 1)).toBeCloseTo(1.5, 2);
  expect(room?.width).toBeGreaterThan(2_000);
  const image = one?.querySelector("img");
  expect(image?.getAttribute("src")).toBe("/api/photos/1/file/large?file=a1a1a1a1a1a1");
  expect(image?.getAttribute("loading")).toBe("lazy");
  expect(one?.querySelector("figcaption")?.textContent).toBe("The hall Photo: Ann Lee");
  expect(one?.getAttribute("aria-label")).toBe("Photo: The hall");
  expect(two?.className).toContain("text-photo-half");
  expect(two?.querySelector("figcaption")?.innerHTML).toContain("<em>Own</em>");
  expect(three?.textContent).toBe("On a page of its own");
  expect(three?.querySelector("figcaption")?.hidden).toBe(true);
  for (const one of figures()) expect(one.querySelectorAll("[style]")).toHaveLength(0);
});

test("a photo that was given a better file is loaded anew, though it has the same shape", () => {
  const { facts, now } = factsOf({ 1: hall });
  show(facts, photo(1, "one"));
  const image = () => figures()[0]?.querySelector("img");
  const first = image();
  now(1, { ...hall, credit: "Somebody" });
  expect(image()).toBe(first);
  now(1, { ...hall, file: "b2b2b2b2b2b2" });
  expect(image()?.getAttribute("src")).toBe("/api/photos/1/file/large?file=b2b2b2b2b2b2");
});

test("one that is prepared says so, asks again, and comes by itself", () => {
  const waits = { ...hall, state: "waits" as const, width: null, height: null };
  const { facts, now } = factsOf({ 1: waits });
  show(facts, photo(1, "one"));
  const [figure] = figures();
  expect(figure?.textContent).toContain("This photo is being prepared");
  expect(figure?.querySelector("img")).toBeNull();
  expect(facts.again).toHaveBeenCalledWith(1);
  now(1, hall);
  expect(figures()[0]).toBe(figure);
  expect(figure?.textContent).not.toContain("prepared");
  expect(figure?.querySelector("img")).not.toBeNull();
});

test("a picture that does not come is asked about, and tried again after the answer", () => {
  const { facts, now } = factsOf({ 1: hall });
  show(facts, photo(1, "one"));
  const [figure] = figures();
  const image = () => figure?.querySelector("img");
  const first = image();
  first?.dispatchEvent(new Event("error"));
  expect(facts.again).toHaveBeenCalledWith(1);
  expect(image()).toBeNull();
  expect(figure?.textContent).toContain("This photo is not here yet");
  now(1, { ...hall });
  expect(image()).not.toBeNull();
  expect(image()).not.toBe(first);
});

test("one that was removed, is not there, or cannot be shown says so, and can be taken out", () => {
  const { facts } = factsOf({
    1: { ...hall, removed: true },
    2: "none",
    3: { ...hall, state: "faulty" },
  });
  show(facts, photo(1, "one"), photo(2, "two"), photo(3, "three"));
  const [one, two, three] = figures();
  expect(one?.textContent).toContain("This photo was removed from your photos.");
  expect(one?.textContent).toContain("The hall");
  expect(two?.textContent).toContain("This photo is not among your photos.");
  expect(three?.textContent).toContain("This photo cannot be shown.");
  expect(editor.view.dom.querySelector("img")).toBeNull();
  choose("one");
  expect(one?.classList.contains("ProseMirror-selectednode")).toBe(true);
  press("Backspace");
  expect(ids()).toEqual(["two", "three"]);
});

test("a photo not read yet is asked for, and none is watched any more once it is gone", () => {
  const { facts, now } = factsOf({});
  const watch = vi.spyOn(facts, "watch");
  show(facts, photo(5, "one"), p("b"));
  expect(facts.want).toHaveBeenCalledWith(5);
  expect(watch).toHaveBeenCalledTimes(1);
  removePhoto(editor, "one".padEnd(12, "0"));
  now(5, hall);
  expect(figures()).toEqual([]);
});
