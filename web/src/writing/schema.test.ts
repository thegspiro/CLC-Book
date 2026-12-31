import { readFileSync } from "node:fs";
import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { AllSelection, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { afterEach, expect, test } from "vitest";
import {
  addSceneBreak,
  setHeading,
  toggleHeading,
  toggleList,
  toggleQuote,
  typeIn,
} from "./commands";
import { canShow } from "./canShow";
import { makeEditor } from "./makeEditor";
import { noteOf } from "./notes";
import { allNotes } from "./notes/numbers";
import { countWords, headingsOf } from "./reading";
import { schema } from "./schema";
import * as sample from "./sampleText";
import type { PhotoAttrs } from "./photos/shape";
import type { TagAttrs } from "./tags/shape";
import type { Heading } from "./types";

interface Case {
  name: string;
  text: object;
  words: number;
  sections: { title: string; level: number; words: number }[];
}
interface Refused {
  name: string;
  text: object;
  /** "ids" where only two notes or tags have one id, which the editor puts right by itself. */
  refused: "shape" | "ids";
}
const read = (name: string) =>
  JSON.parse(readFileSync(`../shared/writing/${name}.json`, "utf8")) as (Case | Refused)[];
const ofTags = read("tag-cases");
const ofPhotos = read("photo-cases");
const all = [...read("cases"), ...ofTags, ...ofPhotos];
const cases = all.filter((one): one is Case => !("refused" in one));
const refused = all.filter((one): one is Refused => "refused" in one);

let editor: Editor;
afterEach(() => {
  editor.destroy();
});

const words = (text: string, ...marks: string[]) => ({
  type: "text",
  text,
  ...(marks.length > 0 ? { marks: marks.map((type) => ({ type })) } : {}),
});
const p = (text = "") => ({ type: "paragraph", ...(text ? { content: [words(text)] } : {}) });
const h = (text: string, id: string, more: object = {}) => ({
  type: "heading",
  attrs: { level: 1, id: id.padEnd(12, "0"), status: "drafting", note: "", marks: [], ...more },
  content: [words(text)],
});
const block = (type: string, ...content: object[]) => ({ type, content });

function open(...content: object[]) {
  editor = makeEditor({ element: document.body, text: { type: "doc", content } });
  return editor;
}
/** Puts the cursor before the first place where this stands, or selects it. */
function at(text: string, whole = false) {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    const index = (node.text ?? "").indexOf(text);
    if (found === -1 && index !== -1) found = pos + index;
  });
  if (found === -1) throw new Error(`no ${text}`);
  select(found, whole ? found + text.length : found);
}
function select(from: number, to: number) {
  const { tr, doc } = editor.state;
  editor.view.dispatch(tr.setSelection(TextSelection.create(doc, from, to)));
}
const press = (key: string, more: KeyboardEventInit = {}) => {
  editor.view.dom.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more }),
  );
};
const content = () => editor.getJSON().content;
/** What stands where, without what headings have beside their words. */
const shape = () => editor.state.doc.toString().replaceAll(/^doc\(|\)$/g, "");
const photos = () =>
  editor.state.doc.children
    .filter(({ type }) => type.name === "photo")
    .map(({ attrs }) => attrs as PhotoAttrs);
const ids = () => headingsOf(editor.state.doc).flatMap((one) => [one, ...one.topics]);

test.each(cases)("goes through the editor as it was: $name", ({ text, words, sections }) => {
  editor = makeEditor({ element: document.body, text });
  expect(editor.getJSON()).toEqual(text);
  expect(countWords(schema.nodeFromJSON(text))).toBe(words);
  const found = (all: Heading[]): object[] =>
    all.flatMap(({ title, level, words, topics }) => [{ title, level, words }, ...found(topics)]);
  expect(found(headingsOf(editor.state.doc))).toEqual(sections);
});

test("there are cases of each kind", () => {
  expect(cases.length).toBeGreaterThan(30);
  expect(new Set(refused.map((one) => one.refused))).toEqual(new Set(["shape", "ids"]));
});

test.each(refused.filter((one) => one.refused === "shape"))("is not shown: $name", ({ text }) => {
  expect(canShow(text)).toBe(false);
  open(p());
  expect(() => makeEditor({ element: document.body, text })).toThrow();
});

const twice = refused.filter((one) => one.refused === "ids");
test.each(twice.filter((one) => !ofTags.includes(one) && !ofPhotos.includes(one)))(
  "gets two ids with the first change: $name",
  ({ text }) => {
    editor = makeEditor({ element: document.body, text });
    editor.view.dispatch(editor.state.tr.insertText("a", 1));
    const ids = allNotes(editor.state.doc).map(({ node }) => node.attrs.id as string);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(ids[1]).toMatch(/^[a-z0-9]{12}$/);
  },
);

test.each(twice.filter((one) => ofTags.includes(one)))(
  "its tags get two ids with the first change, and say the same: $name",
  ({ text }) => {
    editor = makeEditor({ element: document.body, text });
    const tags = () =>
      [...JSON.stringify(editor.getJSON()).matchAll(/"type":"tag","attrs":({.*?})/g)].map(
        ([, attrs = ""]) => JSON.parse(attrs) as TagAttrs,
      );
    const before = tags();
    editor.view.dispatch(editor.state.tr.insertText("a", 1));
    const now = tags();
    const without = (all: TagAttrs[]) => all.map((tag) => ({ ...tag, id: "" }));
    expect(without(now)).toEqual(without(before));
    expect(new Set(now.map(({ id }) => id)).size).toBe(2);
    for (const { id } of now) expect(id).toMatch(/^[a-z0-9]{12}$/);
  },
);

test.each(twice.filter((one) => ofPhotos.includes(one)))(
  "gets two ids with the first change: $name",
  ({ text }) => {
    editor = makeEditor({ element: document.body, text });
    const before = photos();
    editor.view.dispatch(editor.state.tr.insertText("a", 2));
    const now = photos();
    expect(now.map(({ photo_id }) => photo_id)).toEqual(before.map(({ photo_id }) => photo_id));
    expect(now[0]?.id).toBe(before[0]?.id);
    expect(now[1]?.id).toMatch(/^[a-z0-9]{12}$/);
    expect(now[1]?.id).not.toBe(now[0]?.id);
  },
);

test("every kind of private mark goes through as it was", () => {
  const mark = (type: string) => ({
    type,
    attrs: { id: `${type}00000000`.toLowerCase().slice(0, 12), note: "why" },
  });
  const text = {
    type: "doc",
    content: [
      h("One", "one", { marks: [{ kind: "like", id: "like12345678", note: "good" }] }),
      block("paragraph", {
        ...{ type: "text", text: "words" },
        marks: [{ type: "bold" }, mark("comeBack"), mark("reEdit"), mark("like")],
      }),
    ],
  };
  editor = makeEditor({ element: document.body, text });
  expect(editor.getJSON()).toEqual(text);
});

test("the word rule and every kind of space", () => {
  open(p("a\u001Cb c\u0085d e\u180Ef g\u200Bh i\u2028j 1\u2013\u0662 x²"));
  // U+001C is a space to Python's split() but not to Unicode. U+180E and U+200B are not either.
  expect(countWords(editor.state.doc)).toBe(9);
});

test("a new heading has an id, and turned into a topic keeps it", () => {
  open(p("The roof"));
  at("roof");
  expect(toggleHeading(editor, 1)).toBe(true);
  const [made] = ids();
  expect(made).toMatchObject({ level: 1, title: "The roof", status: "not_started", note: "" });
  expect(made?.id).toMatch(/^[a-z0-9]{12}$/);
  setHeading(editor, made?.id ?? "", { status: "ready", note: "Ask" });
  toggleHeading(editor, 2);
  expect(ids()).toMatchObject([{ id: made?.id, level: 2, status: "ready", note: "Ask" }]);
  toggleHeading(editor, 2);
  expect(content()).toEqual([p("The roof")]);
});

test("a divided heading: the first half keeps its id and note, the second gets its own", () => {
  open(h("The first winter", "one", { note: "Ask" }));
  at("winter");
  press("Enter");
  const [first, second] = ids();
  expect([first?.title, first?.id, first?.note]).toEqual(["The first ", "one000000000", "Ask"]);
  expect([second?.title, second?.note]).toEqual(["winter", ""]);
  expect(second?.id).not.toBe(first?.id);
});

test("Enter at the start of a heading keeps it, and at its end goes on in plain text", () => {
  open(h("The roof", "one"));
  at("The");
  press("Enter");
  expect(shape()).toBe('paragraph, heading("The roof")');
  expect(ids()[0]?.id).toBe("one000000000");
  select(editor.state.doc.content.size - 1, editor.state.doc.content.size - 1);
  press("Enter");
  expect(shape()).toBe('paragraph, heading("The roof"), paragraph');
});

test("a copy of a heading gets another id, even when it is put before the first", () => {
  open(
    h("The roof", "one", { note: "Ask", marks: [{ kind: "like", id: "like12345678", note: "" }] }),
    p("Words"),
  );
  const slice = editor.state.doc.slice(0, editor.state.doc.content.size);
  editor.view.dispatch(editor.state.tr.insert(0, slice.content));
  const [copy, , first] = content() as { attrs?: Record<string, unknown> }[];
  expect(copy?.attrs).toMatchObject({ note: "Ask", marks: [] });
  expect(copy?.attrs?.id).not.toBe("one000000000");
  expect(first?.attrs).toMatchObject({
    id: "one000000000",
    marks: [{ kind: "like" }],
  });
});

test("a section that is cut and put elsewhere stays the same one", () => {
  open(h("One", "one", { status: "ready" }), p("a"), h("Two", "two"), p("b"));
  const end = editor.state.doc.content.size;
  const one = editor.state.doc.slice(0, 8).content;
  editor.view.dispatch(editor.state.tr.insert(end, one).delete(0, 8));
  expect(ids().map(({ id }) => id)).toEqual(["two000000000", "one000000000"]);
});

test("pasting and undoing never leaves two headings with one id", () => {
  open(h("One", "one"), p("a"));
  const html = '<h2 data-level="1" data-id="one000000000" data-pm-slice="0 0 []">One</h2>';
  for (let time = 0; time < 3; time++) editor.view.pasteHTML(html);
  editor.commands.undo();
  editor.commands.redo();
  const all = ids().map(({ id }) => id);
  expect(new Set(all).size).toBe(all.length);
});

test("lists: on, the other kind, and off again; and both join what is beside them", () => {
  open(p("one"), p("two"), p("three"));
  select(2, 8);
  toggleList(editor, "bulletList");
  expect(shape()).toBe(
    'bulletList(listItem(paragraph("one")), listItem(paragraph("two"))), paragraph("three")',
  );
  at("three");
  toggleList(editor, "bulletList");
  expect(shape()).toMatch(/^bulletList\(.*"three"\)\)\)$/);
  toggleList(editor, "orderedList");
  expect(shape()).toMatch(/^orderedList\(.*"three"\)\)\)$/);
  at("two");
  toggleList(editor, "orderedList");
  expect(shape()).toBe(
    'orderedList(listItem(paragraph("one"))), paragraph("two"), orderedList(listItem(paragraph("three")))',
  );
});

test("Tab goes further in, six deep and no more, and never leaves a list", () => {
  open(p("one"), p("two"));
  select(2, 8);
  toggleList(editor, "bulletList");
  at("two");
  press("Tab");
  expect(shape()).toBe(
    'bulletList(listItem(paragraph("one"), bulletList(listItem(paragraph("two")))))',
  );
  press("Tab", { shiftKey: true });
  expect(shape()).toBe('bulletList(listItem(paragraph("one")), listItem(paragraph("two")))');
  let deep: object = block("listItem", p("6"), block("bulletList", block("listItem", p("7"))));
  for (let level = 5; level > 0; level--)
    deep = block("listItem", p(`${level}`), block("bulletList", deep));
  editor.view.dispatch(
    editor.state.tr.insert(0, editor.schema.nodeFromJSON(block("bulletList", deep))),
  );
  expect(shape()).toContain('listItem(paragraph("6"), paragraph("7"))');
});

test("a quote takes paragraphs, headings, and lists, and gives them back as paragraphs", () => {
  open(h("One", "one"), block("bulletList", block("listItem", p("two"))), p("three"));
  select(1, editor.state.doc.content.size - 1);
  toggleQuote(editor);
  expect(shape()).toBe('blockquote(paragraph("One"), paragraph("two"), paragraph("three"))');
  at("two");
  toggleQuote(editor);
  expect(shape()).toBe(
    'blockquote(paragraph("One")), paragraph("two"), blockquote(paragraph("three"))',
  );
});

test("a heading made in a list or a quote stands outside it", () => {
  open(block("orderedList", block("listItem", p("one")), block("listItem", p("two"))));
  at("two");
  toggleHeading(editor, 2);
  expect(shape()).toBe('orderedList(listItem(paragraph("one"))), heading("two")');
});

test("a scene break: in an empty line, within a paragraph, and after a list", () => {
  open(p("one"), p());
  select(6, 6);
  addSceneBreak(editor);
  expect(shape()).toBe('paragraph("one"), sceneBreak, paragraph');
  open(p("one two"));
  at("two");
  addSceneBreak(editor);
  expect(shape()).toBe('paragraph("one "), sceneBreak, paragraph("two")');
  expect(editor.state.selection.$from.parent.textContent).toBe("two");
  open(block("bulletList", block("listItem", p("one"))), h("Two", "two"));
  at("one");
  addSceneBreak(editor);
  expect(shape()).toBe('bulletList(listItem(paragraph("one"))), sceneBreak, heading("Two")');
});

test("Backspace: out of a list and a quote, over a blank line, and into the words above", () => {
  open(block("bulletList", block("listItem", p("one")), block("listItem", p("two"))));
  at("two");
  press("Backspace");
  expect(shape()).toBe('bulletList(listItem(paragraph("one"))), paragraph("two")');
  press("Backspace");
  expect(shape()).toBe('bulletList(listItem(paragraph("onetwo")))');
  open(block("blockquote", p("one"), p("two")));
  at("one");
  press("Backspace");
  expect(shape()).toBe('paragraph("one"), blockquote(paragraph("two"))');
  open(p("one"), p(), h("Two", "two"));
  at("Two");
  press("Backspace");
  expect(shape()).toBe('paragraph("one"), heading("Two")');
});

test("the usual keys, and nothing changes by itself while typing", () => {
  open(p("word"));
  at("word", true);
  press("b", { ctrlKey: true });
  press("i", { ctrlKey: true });
  expect(content()).toEqual([block("paragraph", words("word", "bold", "italic"))]);
  for (const text of ["1. ", "- ", "# ", "> ", "**a** ", "--- ", '"it\'s" ']) {
    open(p("x"));
    select(1, 2);
    editor.view.dispatch(editor.state.tr.delete(1, 2));
    for (const letter of text) {
      const { from, to } = editor.state.selection;
      const taken = editor.view.someProp("handleTextInput", (handle) =>
        handle(editor.view, from, to, letter, () => editor.state.tr),
      );
      if (taken !== true) editor.view.dispatch(editor.state.tr.insertText(letter));
    }
    expect(content()).toEqual([p(text)]);
  }
});

test("plain text is pasted as it is, line by line", () => {
  open(p());
  select(1, 1);
  editor.view.pasteText("3. Sweep\n4. Sing\r\n\r\n1984. Ends");
  expect(shape()).toBe('paragraph("3. Sweep"), paragraph("4. Sing"), paragraph("1984. Ends")');
});

test("halves of characters are not kept, and nothing else is touched", () => {
  open(p("x"));
  editor.view.dispatch(editor.state.tr.insertText("a\uD83Db\0c😀", 1, 2));
  expect(content()).toEqual([p("abc😀")]);
});

test("one mark id never has two notes", () => {
  open(p("one two"));
  const like = (note: string) => editor.schema.mark("like", { id: "like12345678", note });
  editor.view.dispatch(editor.state.tr.addMark(1, 4, like("first")).addMark(5, 8, like("second")));
  const found: unknown[] = [];
  editor.state.doc.descendants((node) => {
    for (const mark of node.marks) found.push(mark.attrs.id);
  });
  expect(found[0]).toBe("like12345678");
  expect(found[1]).toMatch(/^[a-z0-9]{12}$/);
  expect(found[1]).not.toBe(found[0]);
});

test("a text that cannot be read is refused, not cleaned", () => {
  open(p());
  const bad = { type: "doc", content: [{ type: "picture" }] };
  expect(() => makeEditor({ element: document.body, text: bad })).toThrow();
});

test("a note never ends in half a character, and has none in it", () => {
  // The server counts characters, of which this one is two here.
  expect(noteOf("ab\ud83d\ude00", 3)).toBe("ab\ud83d\ude00");
  expect(noteOf("ab\ud83d\ude00", 2)).toBe("ab");
  expect(noteOf("a\ud83db\0c\ud83d\ude00", 9)).toBe("abc\ud83d\ude00");
});

// --- photos

test("a photo is shown as a figure with its own caption, or as a photo", () => {
  open(
    sample.photo(1, "one", { caption: [words("The "), words("old", "italic"), words(" hall")] }),
    {
      ...sample.photo(2, "two"),
    },
  );
  const all = Array.from(editor.view.dom.querySelectorAll("figure > figcaption"));
  expect(all.map(({ innerHTML }) => innerHTML)).toEqual(["The <em>old</em> hall", "Photo"]);
});

test("a photo that is cut and pasted stays the same one, and a copy gets its own id", () => {
  const own = sample.photo(1, "one", { size: "half", caption: [words("<The> & “hall”", "bold")] });
  open(p("a"), own, p("b"));
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 3)));
  const html = editor.view.serializeForClipboard(editor.state.selection.content()).dom.innerHTML;
  editor.commands.deleteSelection();
  expect(photos()).toEqual([]);
  // Safari writes how it looks beside each, and then it is read like that of any other page.
  for (const from of [html, html.replaceAll("<figure", '<figure style="color: red"')]) {
    open(p("a"), p("b"));
    select(5, 5);
    editor.view.pasteHTML(from);
    expect(photos()).toEqual([own.attrs]);
    select(1, 1); // what was pasted is selected, and would be replaced
    editor.view.pasteHTML(from);
    const [second, first] = photos();
    expect(first).toEqual(own.attrs);
    expect(second).toEqual({ ...own.attrs, id: second?.id });
    expect(second?.id).not.toBe(first?.id);
  }
});

test("a photo that is dragged further up keeps its id, and so does the one it was copied from", () => {
  open(p("a"), sample.photo(1, "one"));
  const { tr, doc } = editor.state;
  const node = doc.child(1);
  editor.view.dispatch(tr.delete(3, 4).insert(0, node));
  expect(photos().map(({ id }) => id)).toEqual(["one000000000"]);
  // A copy that is put before it is the one that gets another.
  editor.view.dispatch(editor.state.tr.insert(0, node));
  const [copy, first] = photos();
  expect(first?.id).toBe("one000000000");
  expect(copy?.id).not.toBe(first?.id);
  editor.commands.undo();
  expect(photos().map(({ id }) => id)).toEqual(["one000000000"]);
});

test("a page that names a photo in another way brings only its words", () => {
  open(p());
  for (const given of ["", "{}", '{"id":"x","photo_id":1,"size":"text","caption":null}']) {
    editor.view.pasteHTML(
      `<figure data-photo='${given}'><figcaption>The hall</figcaption></figure>`,
    );
    expect(photos()).toEqual([]);
  }
  expect(editor.state.doc.textContent).toBe("The hall".repeat(3));
});

test("a photo comes to stand after a list or quote that it is pasted into, and not in it", () => {
  open(block("bulletList", block("listItem", p("one")), block("listItem", p("two"))));
  at("two");
  editor.view.dispatch(
    editor.state.tr.replaceSelectionWith(editor.schema.nodeFromJSON(sample.photo(1, "one"))),
  );
  expect(photos()).toHaveLength(1);
  expect(() => {
    editor.state.doc.check();
  }).not.toThrow();
});

test("the cursor gets behind a photo at the end, and what is typed there is a paragraph", () => {
  open(p("a"), sample.photo(1, "one"));
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 3)));
  press("ArrowRight");
  expect(editor.state.selection).toBeInstanceOf(GapCursor);
  expect(editor.state.selection.head).toBe(4);
  editor.view.dispatch(editor.state.tr.insertText("b"));
  expect(shape()).toBe('paragraph("a"), photo, paragraph("b")');
});

test("in a chapter of only a photo the cursor is behind it, so that no letter takes its place", () => {
  open(sample.photo(1, "one"), sample.photo(2, "two"));
  expect(editor.state.selection).toBeInstanceOf(NodeSelection);
  editor.view.dom.focus();
  expect(editor.state.selection).toBeInstanceOf(GapCursor);
  editor.view.dispatch(editor.state.tr.insertText("a"));
  expect(shape()).toBe('photo, photo, paragraph("a")');
  open(sample.photo(1, "one"));
  typeIn(editor, "one\ntwo");
  expect(shape()).toBe('photo, paragraph("one"), paragraph("two")');
});

test("plain words from a text with a photo say that there is one", () => {
  const own = { caption: [words("The "), words("hall", "bold")] };
  open(p("a"), sample.photo(1, "one", own), sample.photo(2, "two"), p("b"));
  const plain = () => {
    editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)));
    return editor.view.serializeForClipboard(editor.state.selection.content()).text;
  };
  expect(plain()).toBe("a\n\n[Photo: The hall]\n\n[Photo]\n\nb");
  // With a footnote, another way is taken to them.
  open(
    sample.line(words("a"), sample.footnote("n", sample.said(words("x")))),
    sample.photo(1, "one", own),
  );
  expect(plain()).toBe("a[1]\n\n[Photo: The hall]\n\n[1] x");
});

test("undo stays right when it empties a text of which all was selected", () => {
  editor = makeEditor({
    element: document.createElement("div"),
    text: { type: "doc", content: [{ type: "paragraph" }] },
  });
  toggleList(editor, "bulletList");
  const listed = editor.getJSON();
  editor.view.dispatch(closeHistory(editor.state.tr));
  editor.view.dispatch(editor.state.tr.insertText("a", 3));
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 3, 4)));
  editor.commands.undo();
  expect(editor.getJSON()).toEqual(listed);
});

test("a visit to a note is one step to undo, however long, and the next visit another", () => {
  editor = makeEditor({
    element: document.createElement("div"),
    text: sample.block(
      "doc",
      sample.heading(1, "Alpha", "alpha"),
      ...["one", "two"].map((text) => sample.line(sample.words(text))),
    ),
  });
  const id = "alpha0000000";
  const note = () => editor.state.doc.firstChild?.attrs.note as string;
  const seen: string[] = [];
  editor.on("update", () => seen.push(note()));
  const write = (words: string, visit: number) => {
    for (let at = 1; at <= words.length; at++)
      setHeading(editor, id, { note: words.slice(0, at) }, visit);
  };
  editor.commands.deleteRange({ from: 7, to: 12 });
  const first = "a".repeat(127);
  write(first, 1);
  expect(seen).toHaveLength(128); // each letter is told, to be saved
  write("again", 2);
  editor.commands.undo();
  expect(note()).toBe(first);
  editor.commands.undo();
  expect(note()).toBe("");
  expect(editor.getText()).not.toContain("one");
  editor.commands.undo();
  expect(editor.getText()).toContain("one");
  editor.commands.redo();
  editor.commands.redo();
  expect(note()).toBe(first);
  // Undone in the middle of a visit, what is written after it can be undone as well.
  editor.commands.undo();
  write("more", 1);
  editor.commands.undo();
  expect(note()).toBe("");
});
