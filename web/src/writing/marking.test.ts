/** Come back, Re-edit, and I like this: put on, read, written about, and taken away. */

import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, expect, test } from "vitest";
import { toClipboard } from "../testing";
import { toBody, toggleHeading, toggleList } from "./commands";
import { makeEditor } from "./makeEditor";
import {
  canMark,
  isMarked,
  markSection,
  marksOf,
  placeOf,
  removeMark,
  setNote,
  stopHere,
  toggleMark,
} from "./marking";
import { MARK_NOTE_LENGTH } from "./notes";
import { placeAt } from "./reading";
import { block, heading, line, words } from "./sampleText";
import type { PrivateKind } from "./kinds";

const p = (text: string) => line(words(text));
let editor: Editor;
const start = (...content: object[]) => {
  editor = makeEditor({
    element: document.body.appendChild(document.createElement("div")),
    text: block("doc", ...content),
  });
};
afterEach(() => {
  editor.destroy();
  localStorage.clear();
});

function at(text: string, after = false): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    const index = (node.text ?? "").indexOf(text);
    if (index !== -1 && found === -1) found = pos + index + (after ? text.length : 0);
  });
  expect(found, text).not.toBe(-1);
  return found;
}
const select = (from: number, to = from) => {
  const { tr, doc } = editor.state;
  editor.view.dispatch(closeHistory(tr.setSelection(TextSelection.create(doc, from, to))));
};
const over = (text: string) => {
  select(at(text), at(text, true));
};
const type = (text: string) => {
  for (const letter of text) editor.view.dispatch(editor.state.tr.insertText(letter));
};
const press = (key: string) => editor.commands.keyboardShortcut(key);
/** As a real key, which also moves the cursor. */
const key = (name: string, more: KeyboardEventInit = {}) =>
  editor.view.someProp("handleKeyDown", (handle) =>
    handle(editor.view, new KeyboardEvent("keydown", { key: name, ...more })),
  );
/** The marked words, joined over its places, for each kind. */
function marked(kind: PrivateKind): string[] {
  const found = new Map<string, string>();
  editor.state.doc.descendants((node) => {
    for (const mark of node.marks)
      if (mark.type.name === kind) {
        const id = mark.attrs.id as string;
        found.set(id, (found.get(id) ?? "") + (node.text ?? ""));
      }
  });
  return [...found.values()];
}
const here = () => placeAt(editor.state.doc, editor.state.selection).marks;
const stops = () => marksOf(editor.state.doc).filter(({ on }) => on === "place");

test("on what is selected, without the spaces around it, and off again", () => {
  start(p("one two three four"));
  select(at("two") - 1, at("three") + 6);
  expect(toggleMark(editor, "reEdit")).toBe(true);
  expect(marked("reEdit")).toEqual(["two three"]);
  expect(isMarked(editor.state, "reEdit")).toBe(true);
  over("three");
  toggleMark(editor, "reEdit");
  expect(marked("reEdit")).toEqual(["two "]);
  editor.commands.undo();
  expect(marked("reEdit")).toEqual(["two three"]);
  editor.commands.undo();
  expect(marked("reEdit")).toEqual([]);
});

test("with nothing selected it is for the paragraph, and pressed again it goes", () => {
  start(p("one two"), p("three"));
  select(at("two"));
  toggleMark(editor, "like");
  expect(marked("like")).toEqual(["one two"]);
  expect(here()).toEqual(marksOf(editor.state.doc).map(({ id }) => id));
  toggleMark(editor, "like");
  expect(marked("like")).toEqual([]);
});

test("over several paragraphs it is one mark", () => {
  start(p("one two"), block("bulletList", block("listItem", p("three"))), p("four five"));
  select(at("two"), at("four", true));
  toggleMark(editor, "comeBack");
  expect(marked("comeBack")).toEqual(["twothreefour"]);
  expect(marksOf(editor.state.doc)).toMatchObject([
    { kind: "comeBack", excerpt: "two three four", on: "words", heading_id: null },
  ]);
});

test("two kinds may lie over each other, and the same kind joins with both notes", () => {
  start(p("one two three four"));
  select(at("one"), at("two", true));
  toggleMark(editor, "reEdit");
  const [first] = marksOf(editor.state.doc);
  setNote(editor, first?.id ?? "", "first");
  over("four");
  toggleMark(editor, "reEdit");
  setNote(editor, marksOf(editor.state.doc)[1]?.id ?? "", "last");
  select(at("two"), at("three", true));
  toggleMark(editor, "like");
  expect(marked("like")).toEqual(["two three"]);
  expect(marked("reEdit")).toEqual(["one two", "four"]);
  select(at("two"), at("four", true) - 1);
  toggleMark(editor, "reEdit");
  expect(marked("reEdit")).toEqual(["one two three four"]);
  expect(marksOf(editor.state.doc).filter(({ kind }) => kind === "reEdit")).toMatchObject([
    { id: first?.id, note: "first\nlast" },
  ]);
  expect(marked("like")).toEqual(["two three"]);
});

test("notes that are too long together are both kept, each on its own mark", () => {
  start(p("one two three"));
  const long = "n".repeat(MARK_NOTE_LENGTH - 2);
  for (const word of ["one", "three"]) {
    over(word);
    toggleMark(editor, "reEdit");
    setNote(editor, marksOf(editor.state.doc).at(-1)?.id ?? "", long);
  }
  select(at("one"), at("three", true));
  toggleMark(editor, "reEdit");
  expect(marked("reEdit")).toEqual(["one two ", "three"]);
  expect(marksOf(editor.state.doc).map(({ note }) => note)).toEqual([long, long]);
});

test("a whole section, from its title or by its id, and only once of each kind", () => {
  start(heading(1, "Alpha", "alpha"), p("one"), heading(2, "Beta", "beta"));
  select(at("lpha"));
  toggleMark(editor, "reEdit");
  expect(isMarked(editor.state, "reEdit")).toBe(true);
  expect(markSection(editor, "beta00000000", "comeBack")).toBe(true);
  expect(marksOf(editor.state.doc)).toMatchObject([
    { kind: "reEdit", on: "section", excerpt: "Alpha", heading_id: "alpha0000000" },
    { kind: "comeBack", on: "section", excerpt: "Beta", heading_id: "beta00000000" },
  ]);
  toggleMark(editor, "reEdit");
  markSection(editor, "beta00000000", "comeBack");
  expect(marksOf(editor.state.doc)).toEqual([]);
  expect(markSection(editor, "gone00000000", "like")).toBe(false);
});

test("stop here: a place at the cursor, one only, in what is selected and in an empty line", () => {
  start(p("one two"), line());
  select(at("two"));
  const id = stopHere(editor);
  expect(id).toMatch(/^[a-z0-9]{12}$/);
  expect(stops()).toMatchObject([{ id, kind: "comeBack", note: "", excerpt: "one ", on: "place" }]);
  expect(stopHere(editor)).toBe(id);
  expect(here()).toEqual([id]);
  type("and ");
  expect(editor.state.doc.firstChild?.textContent).toBe("one and two");
  expect(here()).toEqual([]);
  select(at("one"), at("one", true));
  stopHere(editor);
  expect(editor.state.doc.firstChild?.textContent).toBe("one and two");
  select(editor.state.doc.content.size - 1);
  // There is nothing in an empty line that could be liked, but it can be come back to.
  expect(canMark(editor.state, "like")).toBe(false);
  expect(toggleMark(editor, "like")).toBe(false);
  expect(toggleMark(editor, "comeBack")).toBe(true);
  expect(stops()).toHaveLength(3);
  expect(isMarked(editor.state, "comeBack")).toBe(true);
});

test("a place beside a scene break, where there is no line", () => {
  start({ type: "sceneBreak" });
  expect(stopHere(editor)).not.toBeNull();
  editor.state.doc.check();
  expect(stops()).toHaveLength(1);
});

test("a note is on all the places of a mark, one step to undo for each visit", () => {
  start(p("one two"), p("three"));
  select(at("two"), at("three", true));
  toggleMark(editor, "reEdit");
  const id = marksOf(editor.state.doc)[0]?.id ?? "";
  for (const note of ["T", "To", "Too"]) setNote(editor, id, note, 901);
  setNote(editor, id, "Too quick", 902);
  expect(marksOf(editor.state.doc)).toMatchObject([{ id, note: "Too quick" }]);
  editor.commands.undo();
  expect(marksOf(editor.state.doc)).toMatchObject([{ id, note: "Too" }]);
  editor.commands.undo();
  expect(marksOf(editor.state.doc)).toMatchObject([{ id, note: "" }]);
  expect(setNote(editor, "gone00000000", "x")).toBe(false);
  removeMark(editor, id);
  expect(marksOf(editor.state.doc)).toEqual([]);
  editor.commands.undo();
  expect(marksOf(editor.state.doc)).toMatchObject([{ id }]);
});

test("the note and the end of a place and of a section", () => {
  start(heading(1, "Alpha", "alpha"), p("one"));
  markSection(editor, "alpha0000000", "like");
  select(at("one"));
  const id = stopHere(editor) ?? "";
  const section = marksOf(editor.state.doc)[0]?.id ?? "";
  setNote(editor, id, "Go on");
  setNote(editor, section, "Good");
  expect(marksOf(editor.state.doc).map(({ note }) => note)).toEqual(["Good", "Go on"]);
  expect(placeOf(editor.state.doc, section)).toBe(1);
  expect(placeOf(editor.state.doc, id)).toBe(at("one"));
  removeMark(editor, id);
  removeMark(editor, section);
  expect(marksOf(editor.state.doc)).toEqual([]);
  expect(placeOf(editor.state.doc, id)).toBeNull();
});

test("marked words that are deleted take the mark with them", () => {
  start(p("one two three"));
  over("two");
  toggleMark(editor, "reEdit");
  editor.commands.deleteSelection();
  expect(marksOf(editor.state.doc)).toEqual([]);
});

test("typing after marked words is not marked, and in a marked paragraph it is", () => {
  start(p("one two"), p("three"));
  over("one");
  toggleMark(editor, "reEdit");
  select(at("one", true));
  type("!!");
  expect(marked("reEdit")).toEqual(["one"]);
  select(at("one") + 1);
  type("x");
  expect(marked("reEdit")).toEqual(["oxne"]);
  select(at("three"));
  toggleMark(editor, "like");
  select(at("three", true));
  type(" four");
  expect(marked("like")).toEqual(["three four"]);
  press("Enter");
  type("five");
  expect(marked("like")).toEqual(["three four"]);
  // Bold that goes on after the words still does.
  start(p("one two"));
  over("one");
  editor.commands.toggleMark("bold");
  toggleMark(editor, "reEdit");
  select(at("one", true));
  type("s");
  expect(marked("reEdit")).toEqual(["one"]);
  expect(editor.getHTML()).toMatch(/<\/span>s<\/strong> two/);
});

test("marked words that are written anew stay marked until the cursor goes elsewhere", () => {
  start(p("one clumsy sentence two"));
  over("clumsy sentence");
  toggleMark(editor, "reEdit");
  const id = marksOf(editor.state.doc)[0]?.id ?? "";
  type("better one");
  expect(marked("reEdit")).toEqual(["better one"]);
  // The first letters, taken back, and what is written in the panel meanwhile.
  over("better one");
  type("ro");
  setNote(editor, id, "Kinder");
  press("Backspace");
  editor.view.dispatch(editor.state.tr.delete(at("r"), at("r", true) + 1));
  type("line");
  expect(marksOf(editor.state.doc)).toMatchObject([{ id, note: "Kinder", excerpt: "line" }]);
  // Only its last word.
  over("line");
  type("a long line");
  over("long line");
  type("short one");
  expect(marked("reEdit")).toEqual(["a short one"]);
  select(at("two"));
  select(at("short one", true));
  type("!");
  expect(marked("reEdit")).toEqual(["a short one"]);
  over("short one");
  type("end");
  press("Enter");
  type("next");
  expect(marked("reEdit")).toEqual(["a end"]);
});

test("a mark that is taken off while its words are written anew stays off", () => {
  start(p("one two three"));
  over("two");
  toggleMark(editor, "like");
  type("2");
  removeMark(editor, marksOf(editor.state.doc)[0]?.id ?? "");
  type("nd");
  expect(marked("like")).toEqual([]);
  expect(editor.state.doc.textContent).toBe("one 2nd three");
});

test("Backspace after a stop, and Delete before one, go past it first", () => {
  start(p("one two"));
  select(at("two"));
  const id = stopHere(editor) ?? "";
  setNote(editor, id, "Go on");
  key("Backspace");
  expect(stops()).toMatchObject([{ id, note: "Go on" }]);
  expect(editor.state.selection.head).toBe(at("one", true) + 1);
  key("Delete");
  expect(stops()).toHaveLength(1);
  expect(editor.state.selection.head).toBe(at("two"));
  key("Backspace", { ctrlKey: true });
  expect(stops()).toHaveLength(1);
});

test("a marked section that becomes text keeps its marks, on its words", () => {
  start(heading(1, "Alpha", "alpha"), p("one"), heading(1, "Beta", "beta"), {
    ...heading(1, "x", "empty"),
    content: [],
  });
  over("lph");
  toggleMark(editor, "reEdit");
  setNote(editor, marksOf(editor.state.doc)[0]?.id ?? "", "the word");
  markSection(editor, "alpha0000000", "reEdit");
  markSection(editor, "alpha0000000", "comeBack");
  const [reEdit, comeBack] = marksOf(editor.state.doc);
  setNote(editor, reEdit?.id ?? "", "all of it");
  setNote(editor, comeBack?.id ?? "", "Ask");
  const before = editor.getJSON();
  select(2);
  toBody(editor);
  editor.state.doc.check();
  expect(marksOf(editor.state.doc)).toMatchObject([
    { id: comeBack?.id, kind: "comeBack", on: "words", note: "Ask", excerpt: "Alpha" },
    { id: reEdit?.id, kind: "reEdit", on: "words", note: "all of it\nthe word", excerpt: "Alpha" },
  ]);
  editor.commands.undo();
  expect(editor.getJSON()).toEqual(before);
  toggleHeading(editor, 1);
  toggleHeading(editor, 1);
  expect(marksOf(editor.state.doc).map(({ note }) => note)).toEqual(["Ask", "all of it\nthe word"]);
  markSection(editor, "beta00000000", "like");
  select(at("Beta"));
  toggleList(editor, "bulletList");
  expect(marked("like")).toEqual(["Beta"]);
  // With no words there is still a place to come back to.
  markSection(editor, "empty0000000", "comeBack");
  select(editor.state.doc.content.size - 1);
  toBody(editor);
  editor.state.doc.check();
  expect(stops()).toHaveLength(1);
});

test("a marked paragraph that is divided stays one mark", () => {
  start(p("one two"));
  select(at("two"));
  toggleMark(editor, "like");
  press("Enter");
  expect(editor.state.doc.childCount).toBe(2);
  expect(marksOf(editor.state.doc)).toHaveLength(1);
});

// --- copying and moving

const taken = (how: "copy" | "cut") => toClipboard(editor.view.dom, how);
const paste = (html: string) => {
  editor.view.dispatch(closeHistory(editor.state.tr));
  editor.view.pasteHTML(html);
  editor.state.doc.check();
};
/** A marked section, with marked words and a stop in it. */
const full = () => {
  start(heading(1, "Alpha", "alpha", { note: "Ask" }), p("one two"), p("last"));
  markSection(editor, "alpha0000000", "reEdit");
  over("two");
  toggleMark(editor, "like");
  setNote(editor, marksOf(editor.state.doc)[1]?.id ?? "", "secret");
  select(at("one"));
  stopHere(editor);
  select(at("Alpha"), at("two", true));
};

test("a copy has no marks, but the section keeps its note", () => {
  full();
  const html = taken("copy");
  expect(html).not.toMatch(/data-mark|data-stop|secret|Ask/);
  const before = marksOf(editor.state.doc);
  expect(before).toHaveLength(3);
  select(at("last", true));
  paste(html);
  expect(marksOf(editor.state.doc)).toEqual(before);
  expect(editor.state.doc.children.filter(({ attrs }) => attrs.note === "Ask")).toHaveLength(2);
});

test("what is cut and pasted keeps its marks and their notes, once", () => {
  full();
  const before = marksOf(editor.state.doc);
  const html = taken("cut");
  expect(marksOf(editor.state.doc)).toEqual([]);
  select(at("last", true));
  paste(html);
  expect(marksOf(editor.state.doc)).toEqual(before);
  select(at("last"));
  paste(html);
  expect(marksOf(editor.state.doc)).toHaveLength(3);
  expect(editor.state.doc.textContent.match(/two/g)).toHaveLength(2);
});

test("marked words cut and pasted within a line, twice", () => {
  start(p("one two three"));
  over("two");
  toggleMark(editor, "comeBack");
  const html = taken("cut");
  select(at("three", true));
  paste(html);
  expect(marked("comeBack")).toEqual(["two"]);
  select(at("one"));
  paste(html);
  expect(marked("comeBack")).toEqual(["two"]);
  expect(editor.state.doc.textContent).toBe("twoone  threetwo");
});

test("a part of marked words, cut and pasted in the same chapter, keeps the mark once", () => {
  start(p("one two three four"), p("last"));
  select(at("two"), at("three", true));
  toggleMark(editor, "reEdit");
  const id = marksOf(editor.state.doc)[0]?.id ?? "";
  setNote(editor, id, "secret");
  over("two ");
  const html = taken("cut");
  expect(html).not.toContain("secret");
  // What is written in the note meanwhile is for all of it.
  setNote(editor, id, "secret 2");
  select(at("last", true));
  paste(html);
  expect(marked("reEdit")).toEqual(["threetwo "]);
  expect(marksOf(editor.state.doc)).toMatchObject([{ id, note: "secret 2" }]);
  paste(html);
  expect(marked("reEdit")).toEqual(["threetwo "]);
  // A paste that is undone was none, and neither was a cut.
  editor.commands.undo();
  editor.commands.undo();
  paste(html);
  expect(marked("reEdit")).toEqual(["threetwo "]);
});

test("a cut that is undone leaves nothing to paste with marks", () => {
  start(p("one two"), p("last"));
  over("two");
  toggleMark(editor, "reEdit");
  const html = taken("cut");
  editor.commands.undo();
  select(at("last", true));
  paste(html);
  expect(marked("reEdit")).toEqual(["two"]);
  expect(editor.state.doc.lastChild?.textContent).toBe("lasttwo");
});

test("cut here and pasted into two other chapters, only the first gets the mark", () => {
  start(heading(1, "Alpha", "alpha", { note: "Ask" }), p("one two"));
  over("two");
  toggleMark(editor, "reEdit");
  setNote(editor, marksOf(editor.state.doc)[0]?.id ?? "", "secret");
  editor.commands.selectAll();
  const html = taken("cut");
  expect(html).not.toMatch(/secret|Ask/);
  for (const times of [1, 0]) {
    editor.destroy();
    start(p("other"));
    select(at("other", true));
    paste(html);
    expect(marksOf(editor.state.doc)).toMatchObject(times === 1 ? [{ note: "secret" }] : []);
    expect(JSON.stringify(editor.getJSON())).toContain("Ask");
  }
});

test("a copy after a cut has none again", () => {
  full();
  taken("cut");
  editor.commands.undo();
  editor.commands.selectAll();
  expect(taken("copy")).not.toMatch(/data-mark|data-stop/);
});

// --- how they look

const labels = () =>
  [...editor.view.dom.querySelectorAll(".mark-label")].map((one) => one.textContent);

test("each kind is said in words before the paragraph, and a stop with its note after it", () => {
  start(p("one two"), p("three"), heading(1, "Alpha", "alpha"));
  over("two");
  toggleMark(editor, "reEdit");
  over("one");
  toggleMark(editor, "reEdit");
  select(at("three"));
  toggleMark(editor, "like");
  toggleMark(editor, "comeBack");
  markSection(editor, "alpha0000000", "comeBack");
  expect(labels()).toEqual([
    "Re-edit, 2 places: “one”, “two”",
    "I like this",
    "Come back",
    "Come back: the whole section",
  ]);
  expect(editor.view.dom.querySelector("p.marked-like.marked-comeBack")?.textContent).toBe("three");
  select(at("three", true));
  const id = stopHere(editor) ?? "";
  setNote(editor, id, "Tell the rest");
  const box = editor.view.dom.querySelector(".stop-box");
  expect(box?.textContent).toBe("Come back here. Tell the rest");
  expect(box?.previousElementSibling?.textContent).toBe("three");
  // The words themselves are as they were.
  expect(editor.state.doc.textContent).toBe("one twothreeAlpha");
});
