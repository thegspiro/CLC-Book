import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { afterEach, beforeEach, expect, test } from "vitest";
import { toClipboard } from "../../testing";
import { canShow } from "../canShow";
import { typeIn } from "../commands";
import { asHtml } from "../copyWords";
import { makeEditor } from "../makeEditor";
import { isWhole, stopHere, toggleMark } from "../marking";
import { countWords } from "../reading";
import { block, cited, footnote, heading, line, needed, said, words } from "../sampleText";
import { takeFor } from "../taken";
import {
  addParts,
  changeNote,
  footnoteAt,
  insertFootnote,
  insertSourceNeeded,
  removeNote,
} from "./commands";
import { allNotes, noteAt, notesOf } from "./numbers";
import type { FootnoteAttrs, NeededAttrs, Part } from "./shape";

let editor: Editor;
const start = (...content: object[]) => {
  if (!editor.isDestroyed) editor.destroy();
  editor = makeEditor({ element: document.body, text: block("doc", ...content) });
};
beforeEach(() => {
  localStorage.clear();
  takeFor("nobody");
  takeFor("someone");
  history.replaceState(null, "", "/write/3");
  editor = makeEditor({ element: document.body, text: block("doc", line(words("x"))) });
});
afterEach(() => {
  editor.destroy();
});

const p = (text: string) => line(words(text));
const saying = (text: string): Part[] => [{ type: "words", content: [{ type: "text", text }] }];
const page = (value: string): Part[] => [
  { type: "source", source_id: 7, locator: { type: "page", value }, prefix: "", suffix: "" },
];
const select = (from: number, to = from) => {
  const { tr, doc } = editor.state;
  editor.view.dispatch(tr.setSelection(TextSelection.create(doc, from, to)));
};
/** Where these words begin, or end. */
const at = (text: string, isEnd = false) => {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    const index = (node.text ?? "").indexOf(text);
    if (found === -1 && index !== -1) found = pos + index + (isEnd ? text.length : 0);
  });
  if (found === -1) throw new Error(`no ${text}`);
  return found;
};
const press = (key: string, more: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more });
  editor.view.dom.dispatchEvent(event);
  return event.defaultPrevented;
};
/** The text as it reads, with the notes in it. */
const reads = () =>
  editor.state.doc.textBetween(0, editor.state.doc.content.size, " / ", ({ type }) =>
    type.name === "footnote" ? "[*]" : type.name === "sourceNeeded" ? "[?]" : "",
  );
const notes = () => allNotes(editor.state.doc).map(({ node }) => node.attrs);
const ids = () => notes().map(({ id }) => id as string);
const cursor = () => {
  const { selection } = editor.state;
  return selection instanceof NodeSelection ? "selected" : selection.from;
};
const paste = (html: string) => {
  editor.view.pasteHTML(html);
};
/** What another program gets as plain words. */
function plainFrom(how: "copy" | "cut"): string {
  let plain = "";
  const clipboardData = {
    clearData: () => undefined,
    setData: (type: string, data: string) => {
      if (type === "text/plain") plain = data;
    },
  };
  const event = new Event(how, { bubbles: true, cancelable: true });
  editor.view.dom.dispatchEvent(Object.assign(event, { clipboardData }));
  return plain;
}

test("a footnote is put in after the cursor, numbered as it stands, and is one step to undo", () => {
  start(p("One two."), p("Three."));
  select(at("Three.", true));
  const second = insertFootnote(editor, page("4"));
  select(at("One", true));
  typeIn(editor, "x");
  const first = insertFootnote(editor, saying("Why"), { unsure: true });
  expect(reads()).toBe("Onex[*] two. / Three.[*]");
  expect(notesOf(editor.state.doc)).toEqual([
    { pos: 5, number: 1, attrs: { id: first, unsure: true, parts: saying("Why") } },
    { pos: 19, number: 2, attrs: { id: second, unsure: false, parts: page("4") } },
  ]);
  // Typing goes on after it, and each is a step of its own.
  expect(cursor()).toBe(6);
  editor.view.dispatch(editor.state.tr.insertText("y"));
  expect(reads()).toBe("Onex[*]y two. / Three.[*]");
  for (const step of ["Onex[*] two.", "Onex two."]) {
    editor.commands.undo();
    expect(reads()).toBe(`${step} / Three.[*]`);
  }
  editor.commands.redo();
  expect(ids()).toEqual([first, second]);
  expect(countWords(editor.state.doc)).toBe(3);
});

test("it goes after the words that are selected, and is as marked and as bold as they are", () => {
  start(p("One two three."));
  select(at("two"), at("two", true));
  editor.commands.toggleMark("bold");
  insertSourceNeeded(editor);
  editor.view.dispatch(editor.state.tr.insertText("x"));
  expect(reads()).toBe("One two[?]x three.");
  expect(editor.getHTML()).toMatch(/<strong>two<span.*<\/span>x<\/strong> three/);
  start(p("One two."));
  toggleMark(editor, "like");
  select(at("One", true));
  insertFootnote(editor, page("4"));
  expect(isWhole(editor.state.doc.child(0), "like")).toBe(true);
  // Taken over from a time without such marks, it takes none from the paragraph.
  start(line(words("One"), footnote("a", said(words("b")))));
  toggleMark(editor, "like");
  expect(isWhole(editor.state.doc.child(0), "like")).toBe(true);
});

test("beside a scene break it gets a line of its own, and after all that is selected the last", () => {
  start(p("One"), { type: "sceneBreak" });
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 5)));
  insertFootnote(editor, page("4"));
  expect(editor.state.doc.toString()).toBe(
    'doc(paragraph("One"), sceneBreak, paragraph(footnote))',
  );
  start(p("One"), block("bulletList", block("listItem", p("two"))));
  editor.commands.selectAll();
  insertFootnote(editor, page("4"));
  expect(reads()).toBe("One / two[*]");
});

test("where only the start of a paragraph is selected, it goes to the end of the words before", () => {
  // As a press of Shift and the down arrow selects a paragraph.
  for (const between of [[], [line()], [{ type: "sceneBreak" }]]) {
    start(p("One"), p("Two."), ...between, p("Three."));
    select(at("Two."), at("Three."));
    insertFootnote(editor, page("4"));
    expect(reads()).toContain("One / Two.[*] / ");
  }
  start(p("One"), p("Two"));
  select(at("One", true), at("Two"));
  insertFootnote(editor, page("4"));
  expect(reads()).toBe("One[*] / Two");
  // With nothing selected it stays where the cursor is.
  select(at("Two"));
  insertFootnote(editor, page("4"));
  expect(reads()).toBe("One[*] / [*]Two");
});

test.each([
  ["One|. Two", "One.[*] Two"],
  ["He said “no|.” Two", "He said “no.”[*] Two"],
  ["(as one|); two", "(as one);[*] two"],
  ['"One|," he said', '"One,"[*] he said'],
  ["One|?", "One?[*]"],
  // Before a dash, and never into a word, a number, or what begins after a space.
  ["One|—two", "One[*]—two"],
  ["don|'t", "don[*]'t"],
  ["3|.5", "3[*].5"],
  ['One |"two"', 'One [*]"two"'],
  ["|. One", "[*]. One"],
])("in %s it goes after the punctuation that closes the words", (text, expected) => {
  start(p(text.replace("|", "")));
  select(1 + text.indexOf("|"));
  insertFootnote(editor, page("4"));
  expect(reads()).toBe(expected);
});

test("what a note cannot hold is refused, and nothing is changed", () => {
  start(p("One"));
  expect(insertFootnote(editor, [])).toBeNull();
  expect(insertFootnote(editor, saying("\ud83d\0"))).toBeNull();
  expect(insertFootnote(editor, saying("a".repeat(10_001)))).toBeNull();
  expect(reads()).toBe("One");
  const id = insertFootnote(editor, saying("😀".repeat(10_000))) ?? "";
  expect(changeNote(editor, id, { parts: saying("a".repeat(10_001)) })).toBe(false);
  expect(changeNote(editor, id, { note: "x" })).toBe(false);
  expect(changeNote(editor, "nowhere00000", { unsure: true })).toBe(false);
  expect(removeNote(editor, "nowhere00000")).toBe(false);
  // An emptied place, and half a character, do not make it one that cannot be saved.
  expect(
    changeNote(editor, id, { parts: [...page("  "), ...saying("a\ud83db"), ...saying("")] }),
  ).toBe(true);
  expect(notes()[0]?.parts).toEqual([cited(7), ...saying("ab")]);
  expect(canShow(editor.getJSON())).toBe(true);
});

test("a note is changed, and all of one visit is one step to undo", () => {
  start(p("One"));
  select(4);
  const id = insertFootnote(editor, page("4")) ?? "";
  for (const value of ["4", "45", "45-4", "45-47"])
    expect(changeNote(editor, id, { parts: page(value) }, 1)).toBe(true);
  changeNote(editor, id, { unsure: true });
  const said = () => {
    const [{ parts, unsure } = { parts: [], unsure: false }] = notesOf(editor.state.doc).map(
      ({ attrs }) => attrs,
    );
    return [parts[0]?.type === "source" ? parts[0].locator?.value : "", unsure];
  };
  expect(said()).toEqual(["45-47", true]);
  editor.commands.undo();
  expect(said()).toEqual(["45-47", false]);
  editor.commands.undo();
  expect(said()).toEqual(["4", false]);
  editor.commands.undo();
  expect(reads()).toBe("One");
  editor.commands.redo();
  removeNote(editor, id);
  expect(reads()).toBe("One");
  editor.commands.undo();
  expect(ids()).toEqual([id]);
});

test("a source that is needed has a note, and becomes a footnote in its place", () => {
  start(p("One two"));
  select(at("One", true));
  const id = insertSourceNeeded(editor);
  expect(changeNote(editor, id, { note: `Ask\0 ${"a".repeat(3_000)}` })).toBe(true);
  expect((notes()[0] as NeededAttrs).note).toHaveLength(2_000);
  changeNote(editor, id, { note: "Ask" });
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 4)));
  changeNote(editor, id, { parts: page("4") });
  expect(reads()).toBe("One[*] two");
  expect(noteAt(editor.state)).toMatchObject({ kind: "footnote", pos: 4, attrs: { id } });
  editor.commands.undo();
  expect(notes()).toEqual([{ id, note: "Ask" }]);
});

test("the note where the cursor is: selected, or right before it", () => {
  start(line(words("One"), footnote("a", said(words("b"))), needed("c", "why"), words("two")));
  const found = (from: number, to = from) => {
    select(from, to);
    const one = noteAt(editor.state);
    return one === null ? null : [one.kind, one.pos];
  };
  expect([found(4), found(5), found(6), found(7)]).toEqual([
    ...[null, ["footnote", 4], ["sourceNeeded", 5], null],
  ]);
  expect(found(4, 5)).toEqual(["footnote", 4]);
  expect([found(4, 6), found(3, 4)]).toEqual([null, null]);
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 5)));
  expect(noteAt(editor.state)).toMatchObject({ kind: "sourceNeeded", attrs: { note: "why" } });
});

test.each([
  ["Backspace", 5, {}],
  ["Delete", 4, {}],
  ["Backspace", 5, { ctrlKey: true }],
  ["Backspace", 5, { altKey: true }],
  ["Delete", 4, { ctrlKey: true }],
])("%s from %i with %o selects a note first, and then takes it out", (key, from, held) => {
  start(line(words("One"), footnote("a", said(words("b"))), words("two")));
  select(from);
  expect(press(key, held)).toBe(true);
  expect([reads(), cursor()]).toEqual(["One[*]two", "selected"]);
  expect(press(key, held)).toBe(true);
  expect([reads(), cursor()]).toEqual(["Onetwo", 4]);
  editor.commands.undo();
  expect(reads()).toBe("One[*]two");
});

test("on a keyboard on the screen, which names no key, it is the same", () => {
  start(line(words("One"), footnote("a", said(words("b"))), words("two")));
  const input = (inputType: string) => {
    const event = new InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true });
    // jsdom does not say what would go. See e2e/footnotes.spec.ts for that.
    Object.assign(event, { getTargetRanges: () => [] });
    editor.view.dom.dispatchEvent(event);
    return event.defaultPrevented;
  };
  select(5);
  expect(input("insertText")).toBe(false);
  expect(input("deleteContentBackward")).toBe(true);
  expect([reads(), cursor()]).toEqual(["One[*]two", "selected"]);
  expect(input("deleteContentBackward")).toBe(true);
  expect(reads()).toBe("Onetwo");
  expect(input("deleteContentBackward")).toBe(false); // a letter, which the browser does
  // A key came before each, and it may have been one for a letter.
  editor.commands.undo();
  select(5);
  press("Unidentified");
  input("deleteContentBackward");
  expect(cursor()).toBe("selected");
  press("Unidentified");
  expect(cursor()).toBe(5);
  input("insertText");
  press("Unidentified");
  input("deleteContentBackward");
  expect([reads(), cursor()]).toEqual(["One[*]two", "selected"]);
  press("Unidentified");
  input("deleteContentBackward");
  expect(reads()).toBe("Onetwo");
  editor.commands.undo();
  expect(reads()).toBe("One[*]two");
});

test("an arrow goes past a note with one press, also where the letters run the other way", () => {
  const note = footnote("a", said(words("b")));
  start(line(words("One"), note, words("two")), line(words("שלום"), note), p("end"));
  select(4);
  press("ArrowRight");
  expect(cursor()).toBe(5);
  press("ArrowLeft");
  expect(cursor()).toBe(4);
  const hebrew = at("שלום", true);
  select(hebrew);
  press("ArrowLeft");
  expect(cursor()).toBe(hebrew + 1);
  press("ArrowRight");
  expect(cursor()).toBe(hebrew);
});

test("text that the browser puts in the place of a selected note goes after it", () => {
  start(line(words("One"), footnote("a", said(words("b"))), words("two")));
  const typed = (from: number, to: number, text: string) =>
    editor.view.someProp("handleTextInput", (handle) =>
      handle(editor.view, from, to, text, () => editor.state.tr.insertText(text, from, to)),
    ) === true;
  editor.commands.setNodeSelection(4);
  expect(typed(4, 5, "x")).toBe(true);
  expect(reads()).toBe("One[*]xtwo");
  expect(cursor()).toBe(6);
  // Moving the cursor was too late for it.
  editor.commands.setNodeSelection(4);
  select(5);
  expect(typed(4, 5, "y")).toBe(true);
  expect(reads()).toBe("One[*]yxtwo");
  // Selected with a word, it is written over with the word, and one letter is only a letter.
  select(3, 5);
  expect(typed(3, 5, "z")).toBe(false);
  select(3);
  expect(typed(2, 3, "z")).toBe(false);
});

test("what is typed or pasted while a note is selected comes after it, and Enter divides there", () => {
  const choose = () => {
    start(heading(1, "Zero", "zero"), line(words("One"), needed("a", "why"), words("two")));
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, at("One", true))),
    );
  };
  for (const key of ["a", "Dead", "Unidentified", "Process"]) {
    choose();
    expect(press(key)).toBe(false);
    editor.view.dispatch(editor.state.tr.insertText("x"));
    expect(reads()).toBe("Zero / One[?]xtwo");
  }
  choose();
  press("Enter");
  expect(reads()).toBe("Zero / One[?] / two");
  choose();
  const event = new Event("paste", { bubbles: true, cancelable: true });
  const clipboardData = { getData: (type: string) => (type === "text/plain" ? "x" : "") };
  editor.view.dom.dispatchEvent(Object.assign(event, { clipboardData }));
  expect(reads()).toBe("Zero / One[?]xtwo");
  // A shortcut leaves it selected.
  choose();
  press("c", { ctrlKey: true });
  expect(cursor()).toBe("selected");
  // And in a heading.
  start({ ...heading(1, "Zero", "zero"), content: [words("Ze"), needed("a", "why"), words("ro")] });
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 3)));
  press("Enter");
  expect(reads()).toBe("Ze[?] / ro");
});

const both = () => {
  start(
    line(words("Zero"), footnote("z", said(words("Before")))),
    line(
      words("One"),
      footnote("a", said(words("Said "), words("so", "italic")), cited(7, "12")),
      words(" two"),
      needed("b", "a secret"),
    ),
    p("last"),
  );
  select(at("One"), at("two", true) + 1);
};

test("cut in one chapter and pasted into another, all of a note goes along", () => {
  both();
  const before = notes().slice(1);
  const html = toClipboard(editor.view.dom, "cut");
  expect(html).not.toContain("secret");
  expect(reads()).toBe("Zero[*] /  / last");
  history.replaceState(null, "", "/write/4");
  start(line(words("Other"), footnote("q", said(words("Own")))), p("end"));
  select(at("Other"));
  paste(html);
  expect(reads()).toBe("One[*] two[?]Other[*] / end");
  expect(notes().slice(0, 2)).toEqual(before);
  expect(notesOf(editor.state.doc).map(({ number }) => number)).toEqual([1, 2]);
  // Pasted once more, it is another note with the same in it.
  select(at("end", true));
  paste(html);
  expect(new Set(ids()).size).toBe(5);
  const [first, second, , third, fourth] = notes();
  expect({ ...third, id: "" }).toEqual({ ...first, id: "" });
  expect({ ...fourth, id: "" }).toEqual({ ...second, id: "" });
});

test("a copy is another note from the start, and its private note goes along too", () => {
  both();
  const html = toClipboard(editor.view.dom, "copy");
  expect(html).not.toContain("secret");
  expect(html).not.toContain("a00000000000");
  select(at("last", true));
  paste(html);
  expect(reads()).toBe("Zero[*] / One[*] two[?] / lastOne[*] two[?]");
  expect(new Set(ids()).size).toBe(5);
  expect(notes().at(-1)).toMatchObject({ note: "a secret" });
  expect(ids().slice(0, 3)).toEqual(["z00000000000", "a00000000000", "b00000000000"]);
});

test("of two with one id, the one that was there keeps it, also with the copy before it", () => {
  start(p("One"), line(words("two"), footnote("a", said(words("b")))));
  const slice = editor.state.doc.slice(at("two"), at("two", true) + 1);
  editor.view.dispatch(editor.state.tr.replace(1, 1, slice));
  expect(reads()).toBe("two[*]One / two[*]");
  expect(ids()[1]).toBe("a00000000000");
  expect(ids()[0]).toMatch(/^[a-z0-9]{12}$/);
  expect(ids()[0]).not.toBe("a00000000000");
  editor.commands.undo();
  expect(ids()).toEqual(["a00000000000"]);
});

test("another program gets the number in brackets, and the notes below", () => {
  both();
  expect(plainFrom("copy")).toBe("One[2] two\n\n[2] Said so a source, p. 12");
  const dom = document.createElement("div");
  dom.innerHTML = toClipboard(editor.view.dom, "copy");
  expect(dom.querySelector("sup")?.textContent).toBe("[2]");
  expect(dom.lastElementChild?.outerHTML).toBe(
    '<p data-note-line="">[2] Said <em>so</em> a source, p. 12</p>',
  );
  // With the formatter it is as it will print.
  editor.storage.notes.runsOf = ({ parts }) => [{ text: `${parts.length} parts`, bold: true }];
  expect(plainFrom("copy")).toBe("One[2] two\n\n[2] 2 parts");
  // Without a note it is as it was before.
  select(at("last"), at("last", true));
  expect(plainFrom("copy")).toBe("last");
  expect(toClipboard(editor.view.dom, "copy")).not.toContain("data-note-line");
});

test("a text that was copied from its earlier version is pasted with its footnotes and what needs a source", () => {
  const html = asHtml(
    block(
      "doc",
      line(words("One "), footnote("a", cited(7, "12"))),
      line(footnote("b", said(words('"b" <i>'))), words(" two")),
      line(needed("c", "secret")),
    ),
  );
  start(p("x"));
  select(1, 2);
  // As a browser gives it back, with styles of its own.
  paste((html ?? "").replaceAll("<p", '<p style="color: red"'));
  expect(reads()).toBe("One [*] / [*] two / [?]");
  expect(notes()).toMatchObject([
    { parts: [cited(7, "12")] },
    { parts: [said(words('"b" <i>'))] },
    { note: "" },
  ]);
});

test("a footnote on the clipboard with anything in it that is not allowed is only words", () => {
  start(p("x"));
  const bad = { id: "a00000000000", unsure: false, parts: [{ type: "map" }] };
  const html = `<p>One<sup data-footnote='${JSON.stringify(bad)}'>[1]</sup></p>`;
  for (const own of [html, html.replace("<p>", '<p data-pm-slice="1 1 []">')]) {
    select(1, 2);
    paste(own);
    expect(reads()).toBe("One[1]");
    start(p("x"));
  }
});

test("a text with something in a note that this page does not know is not shown", () => {
  const right = line(words("One"), footnote("a", said(words("b"))));
  expect(canShow(block("doc", right))).toBe(true);
  for (const more of [{ color: "red" }, { parts: [{ type: "map", place: "here" }] }]) {
    const note = footnote("a", said(words("b")));
    const text = block("doc", line(words("One"), { ...note, attrs: { ...note.attrs, ...more } }));
    expect(canShow(text)).toBe(false);
    expect(() => makeEditor({ element: document.body, text })).toThrow();
  }
});

test("each is named for a screen reader, with its number as it is now", () => {
  const named = () =>
    Array.from(editor.view.dom.querySelectorAll("[role=img]"), (one) =>
      one.getAttribute("aria-label"),
    );
  start(line(words("One"), footnote("a", said(words("b"))), needed("c")));
  expect(named()).toEqual(["Footnote 1", "Source needed"]);
  select(1);
  insertFootnote(editor, page("4"), { unsure: true });
  expect(named()).toEqual(["Footnote 1, not checked yet", "Footnote 2", "Source needed"]);
  editor.commands.setContent(editor.getJSON());
  expect(named()).toHaveLength(3);
  // A place to come back to beside it is still gone past.
  stopHere(editor);
  expect((notes()[1] as FootnoteAttrs).unsure).toBe(false);
});

test("the cursor is at a footnote on either side of it, and before its full stop", () => {
  start(line(words("It ended."), footnote("aaaaaaaaaaaa", cited(7, "1")), words(" Then more.")));
  const id = () => footnoteAt(editor.state)?.id ?? null;
  const end = at("It ended.", true);
  select(end);
  expect(id()).toBe("aaaaaaaaaaaa");
  select(end + 1);
  expect(id()).toBe("aaaaaaaaaaaa");
  select(end - 1);
  expect(id()).toBe("aaaaaaaaaaaa");
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, end)));
  expect(id()).toBe("aaaaaaaaaaaa");
  // In the middle of the words, or with words selected, it is another place.
  select(end - 3);
  expect(id()).toBeNull();
  select(end - 3, end);
  expect(id()).toBeNull();
  select(end + 4);
  expect(id()).toBeNull();
  // Between a source that is needed and a footnote.
  start(line(words("It ended."), needed("bbbbbbbbbbbb"), footnote("aaaaaaaaaaaa", cited(7, "1"))));
  select(at("It ended.", true) + 1);
  expect(id()).toBe("aaaaaaaaaaaa");
});

test("a source is added after the others, and only where a footnote has room for it", () => {
  start(line(words("It ended."), footnote("aaaaaaaaaaaa", cited(7, "1")), needed("bbbbbbbbbbbb")));
  select(at("It"));
  editor.view.dispatch(editor.state.tr.insertText("Then "));
  expect(addParts(editor, "aaaaaaaaaaaa", page("2"))).toBe(true);
  const parts = () => (notes()[0] as FootnoteAttrs).parts;
  expect(parts()).toMatchObject([{ locator: { value: "1" } }, { locator: { value: "2" } }]);
  editor.commands.undo();
  expect(parts()).toHaveLength(1);
  expect(reads()).toContain("Then It ended."); // what was typed before it is a step of its own
  expect(addParts(editor, "bbbbbbbbbbbb", page("2"))).toBe(false);
  expect(addParts(editor, "cccccccccccc", page("2"))).toBe(false);
  const many = Array.from({ length: 19 }, (_, index) => page(`${index}`)).flat();
  expect(addParts(editor, "aaaaaaaaaaaa", many)).toBe(true);
  expect(addParts(editor, "aaaaaaaaaaaa", page("2"))).toBe(false);
  expect(parts()).toHaveLength(20);
});
