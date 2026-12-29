/** Come back, Re-edit, and I like this: put on, read, written about, and taken away. */

import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, expect, test } from "vitest";
import { toClipboard } from "../testing";
import { setHeading, toBody, toggleHeading, toggleList } from "./commands";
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
import { takeFor } from "./taken";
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
  takeFor("");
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
  for (const more of [{ shiftKey: true }, { ctrlKey: true, shiftKey: true }]) {
    select(at("two"));
    key("Backspace", more);
    expect(editor.state.selection.head).toBe(at("one", true) + 1);
    key("Delete", more);
    expect(editor.state.selection.head).toBe(at("two"));
  }
  expect(stops()).toMatchObject([{ id, note: "Go on" }]);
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

test.each(["comeBack", "reEdit", "like"] as const)(
  "two notes too long for one mark both stay when a section becomes text: %s",
  (kind) => {
    start(heading(1, "Alpha beta", "alpha"), p("one"));
    const long = (letter: string) => letter.repeat(MARK_NOTE_LENGTH / 2);
    over("Alpha beta");
    toggleMark(editor, kind);
    setNote(editor, marksOf(editor.state.doc)[0]?.id ?? "", long("w"));
    for (const each of ["comeBack", "reEdit", "like"] as const) {
      markSection(editor, "alpha0000000", each);
      const made = marksOf(editor.state.doc).find((one) => one.on === "section" && one.note === "");
      setNote(editor, made?.id ?? "", each === kind ? long("s") : each);
    }
    const before = editor.getJSON();
    select(2);
    toBody(editor);
    editor.state.doc.check();
    const after = marksOf(editor.state.doc);
    const others = ["comeBack", "reEdit", "like"].filter((one) => one !== kind);
    expect(after.map(({ note }) => note).sort()).toEqual([long("s"), long("w"), ...others].sort());
    expect(new Set(after.map(({ id }) => id)).size).toBe(4);
    expect(marked(kind)).toEqual(["Alpha beta"]);
    expect(stops()).toHaveLength(1);
    editor.commands.undo();
    expect(editor.getJSON()).toEqual(before);
  },
);

test("a note for a section without words stays when it becomes text", () => {
  start({ ...heading(1, "x", "empty"), content: [] }, p("one"));
  markSection(editor, "empty0000000", "reEdit");
  setNote(editor, marksOf(editor.state.doc)[0]?.id ?? "", "Find a title");
  markSection(editor, "empty0000000", "like");
  select(1);
  toBody(editor);
  editor.state.doc.check();
  expect(marksOf(editor.state.doc).map(({ note }) => note)).toEqual(["Find a title"]);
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
    history.replaceState(null, "", `/write/${times}`);
    start(p("other"));
    select(at("other", true));
    paste(html);
    expect(marksOf(editor.state.doc)).toMatchObject(times === 1 ? [{ note: "secret" }] : []);
    expect(JSON.stringify(editor.getJSON())).toContain("Ask");
  }
});

/** Another browser: nothing is kept here of what was cut. */
const elsewhere = () => {
  localStorage.clear();
  takeFor("another");
};
const isMissing = () => {
  let is = false;
  const hear = () => (is = true);
  editor.view.dom.addEventListener("notesmissing", hear, { once: true });
  return () => is;
};

test("pasted in the wrong place and deleted by hand, it is pasted again with all it had", () => {
  full();
  const before = marksOf(editor.state.doc);
  const html = taken("cut");
  for (const how of ["all at once", "letter by letter", "pasted over"]) {
    // An emptied title may be left, and has its own mark still.
    const start = at("last") - 1;
    const { tr, doc } = editor.state;
    editor.view.dispatch(tr.delete(start + 6, doc.content.size).delete(0, start));
    select(at("last", true));
    const from = editor.state.selection.from;
    paste(html);
    expect(marksOf(editor.state.doc), how).toEqual(before);
    const to = editor.state.doc.content.size;
    if (how === "all at once") editor.view.dispatch(editor.state.tr.delete(from, to));
    else if (how === "letter by letter")
      while (editor.state.doc.textContent !== "last") {
        const { size } = editor.state.doc.content;
        editor.view.dispatch(editor.state.tr.delete(Math.max(from, size - 2), size));
      }
    else {
      // The first paste goes with the second.
      select(from, to - 1);
      paste(html);
      expect(marksOf(editor.state.doc), how).toEqual(before);
    }
  }
});

test("where only the emptied title of a paste is left, the other marks can be pasted again", () => {
  full();
  const html = taken("cut");
  select(at("last", true));
  paste(html);
  // Block by block, all that is in the two that were pasted.
  editor.state.doc.children.toReversed().forEach((block, index, all) => {
    const from = all.slice(index + 1).reduce((sum, one) => sum + one.nodeSize, 1);
    if (/Alpha|two/.test(block.textContent))
      editor.view.dispatch(editor.state.tr.delete(from, from + block.content.size));
  });
  expect(marksOf(editor.state.doc).map(({ kind }) => kind)).toEqual(["reEdit"]);
  select(at("last", true));
  paste(html);
  expect(marksOf(editor.state.doc).map(({ kind, note }) => [kind, note])).toEqual(
    expect.arrayContaining([
      ["comeBack", ""],
      ["like", "secret"],
    ]),
  );
});

test("what was written in the note after the paste comes along to the next one", () => {
  start(p("one two"), p("last"));
  over("two");
  toggleMark(editor, "reEdit");
  const id = marksOf(editor.state.doc)[0]?.id ?? "";
  setNote(editor, id, "first");
  const html = taken("cut");
  select(at("last"));
  paste(html);
  setNote(editor, id, "second");
  over("two");
  editor.commands.deleteSelection();
  select(at("last", true));
  paste(html);
  expect(marksOf(editor.state.doc)).toMatchObject([{ id, note: "second" }]);
});

/** The planning notes of the sections with this title. */
const planned = (title: string) =>
  editor.state.doc.children
    .filter(({ type, textContent }) => type.name === "heading" && textContent === title)
    .map(({ attrs }) => attrs.note as string);

for (const isMarked of [true, false])
  test(`a planning note changed between two pastes stays as it is, ${isMarked ? "with" : "without"} marks`, () => {
    start(heading(1, "Alpha", "alpha", { note: "older" }), p("one"), p("last"));
    if (isMarked) markSection(editor, "alpha0000000", "reEdit");
    select(at("Alpha"), at("one", true));
    const html = taken("cut");
    select(at("last", true));
    paste(html);
    expect(planned("Alpha")).toEqual(["older"]);
    const pasted = editor.state.doc.children.find(({ type }) => type.name === "heading");
    setHeading(editor, pasted?.attrs.id as string, { note: "newer" });
    // While the first is there, a second one says the same.
    select(at("one", true));
    paste(html);
    expect(planned("Alpha")).toEqual(["newer", "newer"]);
    editor.commands.undo();
    // Deleted by hand, and pasted again.
    select(at("Alpha"), at("one", true));
    editor.commands.deleteSelection();
    expect(planned("Alpha")).toEqual([]);
    paste(html);
    expect(planned("Alpha")).toEqual(["newer"]);
  });

test("what an older version kept of a cut does no harm, and the rest is still there", () => {
  start(p("one two"), p("last"));
  over("two");
  toggleMark(editor, "reEdit");
  const id = marksOf(editor.state.doc)[0]?.id ?? "";
  setNote(editor, id, "secret");
  const html = taken("cut");
  const key = Object.keys(localStorage).find((name) => name.startsWith("clc.taken.")) ?? "";
  const { all } = JSON.parse(localStorage.getItem(key) ?? "") as { all: object[] };
  const older = [
    null,
    "words",
    { notes: { [id]: "older" } },
    { notes: { [id]: "older" }, cut: [id], pasted: [] },
    { notes: { [id]: "older" }, cut: { [id]: 3 }, pasted: { [id]: true } },
    { notes: { [id]: 7 }, cut: {}, pasted: {} },
    { notes: null, cut: { [id]: "3" }, pasted: {} },
  ];
  const keep = (kept: object) => {
    localStorage.setItem(key, JSON.stringify(kept));
  };
  keep({ changed: Date.now() + 1000, all: [...older, ...all] });
  select(at("last"));
  paste(html);
  expect(marksOf(editor.state.doc)).toMatchObject([{ id, note: "secret" }]);
  editor.commands.undo();
  // One that does not say when it was, or has no list, is none.
  keep({ all: older });
  over("last");
  expect(() => taken("cut")).not.toThrow();
  keep({ changed: Date.now() + 5000, all: { 0: older } });
  expect(() => {
    paste(html);
  }).not.toThrow();
});

test("a part that is pasted, deleted by hand, and pasted again is marked again", () => {
  start(p("one two three"), p("last"));
  select(at("two"), at("three", true));
  toggleMark(editor, "reEdit");
  over("two ");
  const html = taken("cut");
  select(at("last"));
  paste(html);
  over("two ");
  editor.commands.deleteSelection();
  select(at("last", true));
  paste(html);
  expect(marked("reEdit")).toEqual(["threetwo "]);
});

test("in another browser the clipboard says that there were notes, and the page tells of it", () => {
  full();
  const html = taken("cut");
  expect(html).not.toMatch(/secret|Ask/);
  elsewhere();
  select(at("last", true));
  let missing = isMissing();
  paste(html);
  expect(missing()).toBe(true);
  expect(marksOf(editor.state.doc).map(({ kind, note }) => [kind, note])).toEqual([
    ["reEdit", ""],
    ["comeBack", ""],
    ["like", ""],
  ]);
  // Nothing of the sign itself is in the text.
  expect(JSON.stringify(editor.getJSON())).not.toMatch(/noted|\\u0000/);
  editor.destroy();
  // Without a note there is nothing to tell of.
  start(p("one two"));
  over("two");
  toggleMark(editor, "like");
  const plain = taken("cut");
  elsewhere();
  missing = isMissing();
  paste(plain);
  expect(missing()).toBe(false);
  expect(marked("like")).toEqual(["two"]);
});

test("a part that is pasted where nothing is known of the cut joins the rest of its mark", () => {
  start(p("one two three"), p("last"));
  select(at("two"), at("three", true));
  toggleMark(editor, "reEdit");
  const id = marksOf(editor.state.doc)[0]?.id ?? "";
  setNote(editor, id, "secret");
  over("two ");
  const html = taken("cut");
  elsewhere();
  select(at("last", true));
  const missing = isMissing();
  paste(html);
  expect(marked("reEdit")).toEqual(["threetwo "]);
  expect(marksOf(editor.state.doc)).toMatchObject([{ id, note: "secret" }]);
  expect(missing()).toBe(false);
  paste(html);
  expect(marked("reEdit")).toEqual(["threetwo "]);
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
