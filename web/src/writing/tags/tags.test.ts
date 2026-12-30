/** Tags on people, places, and things: put on, read, changed, moved, and taken off. */

import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { Slice } from "@tiptap/pm/model";
import { AllSelection, TextSelection } from "@tiptap/pm/state";
import { afterEach, beforeEach, expect, test } from "vitest";
import { toClipboard } from "../../testing";
import { setHeading, toggleHeading, toggleList } from "../commands";
import { linesOf } from "../compare";
import { asHtml } from "../copyWords";
import { makeEditor } from "../makeEditor";
import { marksOf, placeOf, toggleMark } from "../marking";
import { changeNote, insertFootnote, insertSourceNeeded } from "../notes/commands";
import { allNotes } from "../notes/numbers";
import type { FootnoteAttrs } from "../notes/shape";
import { cleanHtml } from "../paste";
import { placeAt } from "../reading";
import { schema } from "../schema";
import { block, cited, footnote, heading, line, said, words } from "../sampleText";
import { takeFor } from "../taken";
import { inWords } from "./clipboard";
import { canTag, changeTag, removeTag, tagWords, targetOf } from "./commands";
import { tagsOf } from "./reading";
import { MAX_TAGS, type TagAttrs } from "./shape";

const p = (text: string) => line(words(text));
const tagged = (text: string, id: string, more: Partial<TagAttrs> = {}) => ({
  ...{ type: "text", text },
  marks: [{ type: "tag", attrs: tag(id, more) }],
});
const tag = (id: string, more: Partial<TagAttrs> = {}): TagAttrs => ({
  ...{ id: id.padEnd(12, "0"), subject_id: 7, sub: "", listed: true },
  ...more,
});
let editor: Editor;
const start = (...content: object[]) => {
  editor = makeEditor({
    element: document.body.appendChild(document.createElement("div")),
    text: block("doc", ...content),
  });
};
beforeEach(() => {
  takeFor("nobody");
  takeFor("someone");
  history.replaceState(null, "", "/write/3");
});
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
  for (const letter of text)
    editor.view.dispatch(editor.state.tr.insertText(letter).setMeta("uiEvent", "input"));
};
const pasteText = (text: string) => editor.view.pasteText(text);
const key = (name: string) =>
  editor.view.someProp("handleKeyDown", (handle) =>
    handle(editor.view, new KeyboardEvent("keydown", { key: name })),
  );
const all = () => tagsOf(editor.state.doc);
/** For each tag its record and the words that it is on, with a stroke between the places. */
const seen = () => {
  const found = new Map<string, string>();
  editor.state.doc.descendants((node) => {
    for (const { type, attrs } of node.marks) {
      if (type.name !== "tag") continue;
      const { id, subject_id } = attrs as TagAttrs;
      found.set(id, `${found.get(id) ?? `${subject_id}:`}${node.text ?? "*"}|`);
    }
  });
  return [...found.values()];
};
const reads = () => editor.state.doc.textBetween(0, editor.state.doc.content.size, " / ");
const tagOver = (text: string, subject_id = 7) => {
  over(text);
  return tagWords(editor, targetOf(editor.state), subject_id);
};
const paste = (html: string) => {
  editor.view.pasteHTML(html);
};
const cutOver = (text: string) => {
  over(text);
  return toClipboard(editor.view.dom, "cut");
};

test("on what is selected, without the spaces around it, as one step to undo", () => {
  start(p("Then Thomas Avery came."));
  select(at("Thomas") - 1, at("Avery", true) + 1);
  type(""); // nothing
  const id = tagWords(editor, targetOf(editor.state), 12);
  expect(all()).toMatchObject([
    { id, subject_id: 12, sub: "", listed: true, excerpt: "Thomas Avery", blocks: 1 },
  ]);
  select(at("came"));
  type("x");
  editor.commands.undo();
  expect(seen()).toEqual(["12:Thomas Avery|"]);
  editor.commands.undo();
  expect(all()).toEqual([]);
  editor.commands.redo();
  expect(all()).toMatchObject([{ id, subject_id: 12 }]);
});

test.each([
  ["Thomas's barn", 3, "Thomas"],
  ["Thomas’s barn", 8, "Thomas"],
  ["the O'Neal barn", 6, "O'Neal"],
  ["by Zoë-Ann, once", 5, "Zoë-Ann"],
  ["C.J. came", 1, "C.J"],
  ["Avery.", 5, "Avery"],
  ["Avery.", 6, null],
  ["Avery.", 0, "Avery"],
  ["a — b", 3, null],
  ["", 0, null],
])("with nothing selected it is for the word at the cursor: %s at %i", (text, cursor, word) => {
  start(text === "" ? { type: "paragraph" } : p(text));
  select(1 + cursor);
  expect(targetOf(editor.state)?.words ?? null).toBe(word);
  expect(canTag(editor.state)).toBe(word !== null);
});

test("across paragraphs it is one tag, and typing in the middle of it is in it", () => {
  start(p("They built the mill."), p("It burned."), p("They left it."));
  select(at("the mill"), at("They left", true));
  const id = tagWords(editor, targetOf(editor.state), 7);
  expect(all()).toMatchObject([{ id, blocks: 3, excerpt: "the mill. It burned. They left" }]);
  expect(seen()).toEqual(["7:the mill.|It burned.|They left|"]);
  select(at("burned.", true));
  type(" Twice.");
  key("Enter");
  type("New.");
  expect(seen()).toEqual(["7:the mill.|It burned. Twice.|New.|They left|"]);
  select(at("They left"));
  type("So ");
  expect(seen()).toEqual(["7:the mill.|It burned. Twice.|New.|So They left|"]);
});

test("typing at an edge does not make it longer, and typing inside does", () => {
  start(p("Avery came. He met Zoe"), p("Then"));
  tagOver("Avery");
  tagOver("Zoe", 8);
  select(1);
  type("Mr. ");
  select(at("Avery", true));
  type("s");
  select(at("Zoe", true));
  type(" twice");
  expect(seen()).toEqual(["7:Avery|", "8:Zoe|"]);
  select(at("very"));
  type("x");
  expect(seen()).toEqual(["7:Axvery|", "8:Zoe|"]);
  select(at("Zoe", true));
  key("Enter");
  type("He");
  expect(seen()).toEqual(["7:Axvery|", "8:Zoe|"]);
});

test("a letter that a keyboard puts right inside a name is in the tag", () => {
  start(p("Thmas came"));
  tagOver("Thmas");
  select(at("Thmas", true));
  // The cursor is after the word, where what is typed is not tagged.
  editor.view.dispatch(editor.state.tr.insertText("o", 3, 3));
  expect(seen()).toEqual(["7:Thomas|"]);
});

test("typed over, a whole tag goes, and one of which some words are left stays", () => {
  start(p("Then Tomas Avery came."));
  tagOver("Tomas Avery");
  over("Tomas Avery");
  type("Nobody");
  expect(seen()).toEqual([]);
  editor.commands.undo();
  expect(seen()).toEqual(["7:Tomas Avery|"]);
  over("Tomas");
  type("Tom");
  expect(seen()).toEqual(["7:Tom Avery|"]);
  over("Avery");
  type("Ellison");
  expect(seen()).toEqual(["7:Tom Ellison|"]);
  select(at("came"));
  select(at("Ellison", true));
  type("s");
  expect(seen()).toEqual(["7:Tom Ellison|"]);
});

test("a sentence that begins with a tagged or marked name is not, once it is typed or pasted over", () => {
  start(line(tagged("Tom", "tom"), words(" tuned the piano.")), p("The end."));
  over("Tom");
  toggleMark(editor, "reEdit");
  for (const put of [type, pasteText]) {
    select(1, at(" tuned the piano.") + 17);
    put("They sang.");
    expect(editor.state.doc.firstChild?.toJSON()).toEqual(p("They sang."));
    type(" On and on.");
    expect(editor.state.doc.firstChild?.toJSON()).toEqual(p("They sang. On and on."));
    while (seen().length === 0) editor.commands.undo();
  }
});

test("marked words stay marked with all that is typed in their place, with a space after them", () => {
  start(p("They sang until dark."));
  over("sang");
  toggleMark(editor, "reEdit");
  select(at("sang"), at("until"));
  type("ate ");
  expect(marksOf(editor.state.doc).map(({ excerpt }) => excerpt)).toEqual(["ate "]);
});

test.each([
  ["before", 0, ["7:Tom|"]],
  ["after", 3, ["7:Tom|"]],
  ["inside", 1, ["7:TX and Yom|"], ["7:TX|Yom|"]],
])("plain words pasted %s a tagged name", (_where, offset, one, several = one) => {
  for (const isPrivate of [false, true]) {
    start(line(words("So "), tagged("Tom", "tom"), words(" left.")));
    if (isPrivate) {
      over("Tom");
      toggleMark(editor, "reEdit");
    }
    const [reEdit] = marksOf(editor.state.doc);
    const marked = () => {
      const found: string[] = [];
      editor.state.doc.descendants((node) => {
        if (node.marks.some(({ attrs }) => attrs.id === reEdit?.id)) found.push(node.text ?? "");
      });
      return isPrivate ? [`7:${found.join("|")}|`] : seen();
    };
    select(at("Tom") + offset);
    pasteText("X and Y");
    expect([seen(), marked()]).toEqual([one, one]);
    editor.commands.undo();
    select(at("Tom") + offset);
    pasteText("X\nY");
    expect(editor.state.doc.childCount).toBe(2);
    expect([seen(), marked()]).toEqual([several, several]);
    editor.destroy();
  }
  start(p("x"));
});

test("plain words pasted over a tag: over all of it they have none, over a part they have it", () => {
  start(line(words("So "), tagged("Tom Avery", "tom"), words(" left.")));
  over("Avery");
  pasteText("Ellison");
  expect(seen()).toEqual(["7:Tom Ellison|"]);
  over("Tom Ellison");
  pasteText("Nobody\nat all");
  expect(seen()).toEqual([]);
});

test("the first letters in a text that begins with a tagged name are not tagged", () => {
  start(line(tagged("Tom", "tom"), words(" left.")));
  type("Old ");
  expect(seen()).toEqual(["7:Tom|"]);
  expect(editor.state.doc.textContent).toBe("Old Tom left.");
});

test("a first or last letter that is put right stays in the tag, and so does a word", () => {
  start(line(words("Then "), tagged("Thomas Averi", "tom"), words(" came.")));
  const put = (text: string, from: number, to: number) => {
    editor.view.dispatch(editor.state.tr.insertText(text, from, to));
  };
  select(at("Averi", true));
  put("y", at("Averi", true) - 1, at("Averi", true));
  expect(seen()).toEqual(["7:Thomas Avery|"]);
  select(at("Thomas"));
  put("t", at("Thomas"), at("Thomas") + 1);
  expect(seen()).toEqual(["7:thomas Avery|"]);
  // By the browser, with nothing selected.
  select(at("Avery", true));
  put("Tom Every", at("thomas"), at("Avery", true));
  expect(seen()).toEqual(["7:Tom Every|"]);
});

/** As the editor does it when the browser has changed the words. */
const input = (text: string, from: number, to: number) => {
  const { view } = editor;
  const usual = () => view.state.tr.insertText(text, from, to).setMeta("uiEvent", "input");
  const isDone = view.someProp("handleTextInput", (own) => own(view, from, to, text, usual));
  if (isDone !== true) view.dispatch(usual());
};
const says = (inputType: string) => {
  editor.view.dom.dispatchEvent(new InputEvent("beforeinput", { inputType, bubbles: true }));
};
const marked = () => marksOf(editor.state.doc).map(({ excerpt }) => excerpt);
/** All that is on words, and not on a note that came to them. */
const onWords = () => {
  const found: string[] = [];
  editor.state.doc.descendants((node) => {
    const kinds = node.marks.map(({ type }) => type.name).filter((name) => name !== "bold");
    if (node.isText && kinds.length > 0) found.push(`${kinds.join()}:${node.text}`);
  });
  return found;
};
const keepsWords: [string, () => unknown][] = [
  ["a footnote", () => insertFootnote(editor, [said(words("So she said."))] as never)],
  ["a citation", () => insertFootnote(editor, [cited(1)] as never)],
  ["a source that is needed", () => insertSourceNeeded(editor)],
  ["bold", () => editor.commands.toggleMark("bold")],
  ["a heading", () => toggleHeading(editor, 1)],
  ["a list", () => toggleList(editor, "bulletList")],
  [
    "a status",
    () => {
      toggleHeading(editor, 1);
      let id = "";
      editor.state.doc.descendants((node) => {
        if (node.type.name === "heading") id = node.attrs.id as string;
      });
      setHeading(editor, id, { status: "done" });
    },
  ],
];
test.each(keepsWords)("%s takes no tag and no mark off the words that are selected", (_, run) => {
  const begin = () => {
    start(line(tagged("Tom", "tom"), words(" tuned the piano.")), p("The end."));
    over("tuned");
    toggleMark(editor, "reEdit");
  };
  for (const [from, to] of [
    ["Tom", "Tom"],
    ["Tom", "the piano."],
    ["Tom", "tuned"],
  ] as const) {
    begin();
    const before = onWords();
    expect(before).toEqual(["tag:Tom", "reEdit:tuned"]);
    select(at(from), at(to, true));
    run();
    expect(onWords(), `${from} to ${to}`).toEqual(before);
    editor.destroy();
  }
  start(p("x"));
});

test("words that are dragged elsewhere in one step keep their tags and marks", () => {
  start(line(tagged("Tom", "tom"), words(" tuned the piano.")), p("The end."));
  over("tuned");
  toggleMark(editor, "reEdit");
  select(at("Tom"), at("tuned", true));
  const { tr, selection } = editor.state;
  const slice = selection.content();
  tr.deleteSelection();
  const to = tr.doc.content.size - 1;
  tr.replace(to, to, slice).setSelection(TextSelection.create(tr.doc, to));
  editor.view.dispatch(tr.setMeta("uiEvent", "drop"));
  expect(onWords()).toEqual(["tag:Tom", "reEdit:tuned"]);
});

test("what the browser puts right in a word that it selected keeps the tag and the mark", () => {
  start(line(words("Then "), tagged("Tomas", "tom"), words(" came.")));
  over("Tomas");
  toggleMark(editor, "reEdit");
  for (const [from, to, text] of [
    [1, 1, "h"],
    [0, 6, "Thomas"],
  ] as const) {
    select(at("mas") - 2, at("mas", true));
    const start = at("mas") - 2;
    if (from === 0) select(at("Thomas"), at("Thomas", true));
    says("insertReplacementText");
    input(
      text,
      (from === 0 ? at("Thomas") : start) + from,
      (from === 0 ? at("Thomas") : start) + to,
    );
    expect(seen()).toEqual(["7:Thomas|"]);
    expect(marked()).toEqual(["Thomas"]);
  }
  // What is typed after that is typed.
  over("Thomas");
  says("insertText");
  input("N", at("Thomas"), at("Thomas", true));
  expect(seen()).toEqual([]);
});

test.each(keepsWords.slice(0, 3))(
  "what is typed after %s that was put after selected words is not in their mark or tag",
  (_, run) => {
    start(line(words("Then "), tagged("Thomas Avery", "tom"), words(" tuned the piano.")));
    over("tuned");
    toggleMark(editor, "reEdit");
    run();
    type(" it");
    over("Avery");
    run();
    type(" senior");
    expect(onWords()).toEqual(["tag:Thomas Avery", "reEdit:tuned"]);
    expect(editor.state.doc.textContent).toBe("Then Thomas Avery senior tuned it the piano.");
  },
);

test("once a word was put right, what is pasted over a tagged name has no tag", () => {
  start(line(tagged("Tomas", "tom"), words(" came with Rth.")));
  select(at("Rth", true));
  says("insertReplacementText");
  input("u", at("Rth") + 1, at("Rth") + 1);
  // From the menu, with no key pressed.
  over("Tomas");
  pasteText("Nobody");
  expect(seen()).toEqual([]);
  editor.commands.undo();
  expect(seen()).toEqual(["7:Tomas|"]);
  // Also if nothing came of it.
  says("insertReplacementText");
  Object.assign(document, { elementFromPoint: () => null }); // which is not in jsdom
  editor.view.dom.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  over("Tomas");
  input("Nobody", at("Tomas"), at("Tomas", true));
  expect(seen()).toEqual([]);
});

test("what is put right in one editor is nothing to the other", () => {
  start(line(tagged("Tomas", "tom"), words(" came.")));
  const other = editor;
  start(line(tagged("Tomas", "tom"), words(" left.")));
  says("insertReplacementText");
  const own = editor;
  editor = other;
  over("Tomas");
  input("Nobody", at("Tomas"), at("Tomas", true));
  expect(seen()).toEqual([]);
  own.destroy();
});

test.each([
  ["first", "homas", "T", 0],
  ["last", "Thoma", "s", 5],
])("a %s letter that the browser puts in is in the tag and the mark", (_, name, letter, offset) => {
  for (const isSelected of [false, true]) {
    start(line(words("Then "), tagged(name, "tom"), words(" came.")));
    over(name);
    toggleMark(editor, "reEdit");
    const place = at(name) + offset;
    select(isSelected ? at(name) : at(name, true), at(name, true));
    says("insertReplacementText");
    input(letter, place, place);
    expect(seen()).toEqual(["7:Thomas|"]);
    expect(marked()).toEqual(["Thomas"]);
    editor.destroy();
  }
  // Of a word that is only partly in the tag, the letter is not.
  start(line(tagged("Mill", "mill"), words("ton burne")));
  select(at("ton", false) + 3);
  says("insertReplacementText");
  input("s", at("ton") + 3, at("ton") + 3);
  expect(seen()).toEqual(["7:Mill|"]);
});

test("a marked word that is put right with nothing selected stays marked", () => {
  start(p("Then Tomas came."));
  over("Tomas");
  toggleMark(editor, "like");
  select(at("Tomas", true));
  input("Thomas", at("Tomas"), at("Tomas", true));
  expect(marked()).toEqual(["Thomas"]);
});

test("a word whose first letters are those of the one it replaces is typed over it all the same", () => {
  start(line(words("Then "), tagged("Thomas", "tom"), words(" came.")));
  over("Thomas");
  // Of which the browser tells only what is different.
  input("elma", at("Thomas") + 2, at("Thomas", true));
  expect(seen()).toEqual([]);
});

test("after all is selected and deleted, what is typed has no mark", () => {
  start(line(words("They sang.")));
  over("They sang.");
  toggleMark(editor, "reEdit");
  editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)));
  editor.view.dispatch(editor.state.tr.deleteSelection());
  type("New");
  expect(onWords()).toEqual([]);
  expect(reads()).toBe("New");
});

test("a name in a longer passage, and two on the same words: one taken off leaves the other", () => {
  start(p("The mill of Avery burned down."));
  const passage = tagOver("The mill of Avery burned", 1) ?? "";
  const name = tagOver("Avery", 2) ?? "";
  const same = tagOver("Avery", 3) ?? "";
  expect(seen()).toEqual(["1:The mill of |Avery| burned|", "2:Avery|", "3:Avery|"]);
  select(at("Avery") + 1);
  expect(placeAt(editor.state.doc, editor.state.selection).tags).toEqual([passage, name, same]);
  removeTag(editor, name);
  expect(seen()).toEqual(["1:The mill of |Avery| burned|", "3:Avery|"]);
  removeTag(editor, passage);
  expect(seen()).toEqual(["3:Avery|"]);
  editor.commands.undo();
  editor.commands.undo();
  expect(seen()).toHaveLength(3);
});

test("the same record is not put on the same words twice, and no more tags than there may be", () => {
  start(p("Avery came"));
  const first = tagOver("Avery") ?? "";
  expect(tagOver("Avery")).toBe(first);
  // With a subheading of its own another one says something else.
  changeTag(editor, first, { sub: "early years" });
  expect(tagOver("Avery")).not.toBe(first);
  for (let more = 2; more < MAX_TAGS; more++) expect(tagOver("Avery", 100 + more)).not.toBeNull();
  const before = editor.getJSON();
  expect(tagOver("Avery", 999)).toBeNull();
  expect(editor.getJSON()).toEqual(before);
});

test("what a tag says is changed on all its places, in one step for each visit", () => {
  start(p("one two"), p("three"));
  select(at("two"), at("three", true));
  const id = tagWords(editor, targetOf(editor.state), 7) ?? "";
  for (const sub of ["e", "ea", "  early \n years "]) changeTag(editor, id, { sub }, 5);
  expect(all()).toMatchObject([{ id, sub: "early years", blocks: 2 }]);
  changeTag(editor, id, { listed: false });
  changeTag(editor, id, { subject_id: 9 });
  expect(all()).toMatchObject([{ id, subject_id: 9, sub: "early years", listed: false }]);
  editor.commands.undo();
  editor.commands.undo();
  expect(all()).toMatchObject([{ id, subject_id: 7, sub: "early years", listed: true }]);
  editor.commands.undo();
  expect(all()).toMatchObject([{ id, sub: "" }]);
  expect(changeTag(editor, "nosuch000000", { sub: "x" })).toBe(false);
});

test("a tag changes no word, no mark, and no note of a mark", () => {
  start(heading(1, "The Avery mill", "mill"), p("It was Avery's."));
  over("Avery's");
  toggleMark(editor, "like");
  const [like] = marksOf(editor.state.doc);
  const before = reads();
  const id = tagOver("Avery") ?? "";
  select(at("was"), at("Avery", true));
  tagWords(editor, targetOf(editor.state), 8);
  expect(reads()).toBe(before);
  expect(marksOf(editor.state.doc)).toEqual([like]);
  // A section that becomes text, and is one again, keeps the tag in its title.
  setHeading(editor, "mill00000000", { note: "Ask" });
  select(at("mill"));
  toggleHeading(editor, 1);
  toggleHeading(editor, 1);
  expect(seen()[0]).toBe("7:Avery|");
  expect(placeOf(editor.state.doc, id)).toBe(at("Avery"));
});

// --- copying and moving

test("another program gets nothing of a tag but a sign that there was one", () => {
  start(
    line(words("See "), tagged("Avery", "one", { subject_id: 4711, sub: "early years" })),
    line(
      words("x"),
      footnote("fn", said(tagged("Zoe", "two", { subject_id: 4712, sub: "her letters" }))),
    ),
  );
  for (const how of ["copy", "cut"] as const) {
    select(1, editor.state.doc.content.size - 1);
    const html = toClipboard(editor.view.dom, how);
    expect(html).toContain("Avery");
    expect(html).toContain("Zoe");
    expect(html).not.toMatch(/4711|4712|early years|her letters/);
  }
  editor.commands.undo();
  const text = editor.getJSON();
  expect(asHtml(text)).not.toMatch(/tag|4711|4712|her letters/);
});

test("cut and pasted it is the same tag, and pasted once more it is another for the same record", () => {
  start(p("Then Avery came."), p("Last"));
  const id = tagOver("Avery", 12) ?? "";
  changeTag(editor, id, { sub: "early years", listed: false });
  const html = cutOver("Avery");
  expect(all()).toEqual([]);
  select(at("Last"));
  paste(html);
  const same = { subject_id: 12, sub: "early years", listed: false, excerpt: "Avery" };
  expect(all()).toMatchObject([{ ...same, id }]);
  select(at("Last", true));
  paste(html);
  expect(all()).toMatchObject([{ ...same, id }, same]);
  expect(new Set(all().map((one) => one.id)).size).toBe(2);
});

test("a part of a passage that is cut and pasted in the same chapter stays a part of it", () => {
  start(p("one two three four"), p("Last"));
  const id = tagOver("one two three") ?? "";
  const html = cutOver("two");
  select(at("Last"));
  paste(html);
  expect(all()).toMatchObject([{ id, blocks: 2 }]);
  editor.commands.undo();
  paste(html);
  expect(all()).toMatchObject([{ id, blocks: 2 }]);
});

test("a copy is another tag for the same record, at each paste, in this chapter and in others", () => {
  start(p("Then Avery came."), p("Last"));
  const id = tagOver("Avery", 12) ?? "";
  over("Avery");
  const html = toClipboard(editor.view.dom, "copy");
  for (let time = 0; time < 2; time++) {
    select(at("Last"));
    paste(html);
  }
  expect(seen()).toEqual(["12:Avery|", "12:Avery|", "12:Avery|"]);
  expect(all()[0]?.id).toBe(id);
  const here = new Set(all().map((one) => one.id));
  editor.destroy();
  history.replaceState(null, "", "/write/4");
  start(p("Other"));
  select(1);
  paste(html);
  expect(seen()).toEqual(["12:Avery|"]);
  expect(here.has(all()[0]?.id ?? "")).toBe(false);
});

test("two tags that are copied together stay two, and one over both stays one", () => {
  start(p("The mill of Avery burned."), p("Last"));
  tagOver("The mill of Avery burned", 1);
  tagOver("Avery", 2);
  select(1, at("burned", true));
  const html = toClipboard(editor.view.dom, "copy");
  select(at("Last"));
  paste(html);
  expect(seen().slice(2)).toEqual(["1:The mill of |Avery| burned|", "2:Avery|"]);
  expect(new Set(all().map(({ id }) => id)).size).toBe(4);
});

test("a tag of which nothing is known here goes, with no word, and the page tells of it", () => {
  start(p("Last"));
  const told: unknown[] = [];
  const listen = (event: Event) => told.push((event as CustomEvent).detail);
  document.addEventListener("notesmissing", listen);
  select(1);
  paste('<p data-pm-slice="1 1 []">Then <span data-tag="abcdefabcdef">Avery</span> came</p>');
  document.removeEventListener("notesmissing", listen);
  expect(reads()).toBe("Then Avery cameLast");
  expect(all()).toEqual([]);
  expect(told).toEqual(["tags"]);
});

test("a browser that puts styles on what was copied here takes no tag away", () => {
  start(p("Then Avery came."), p("Last"));
  const id = tagOver("Avery", 12) ?? "";
  const html = cutOver("Avery").replace("<span", '<span style="color: red"');
  select(at("Last"));
  paste(html);
  expect(all()).toMatchObject([{ id, subject_id: 12, excerpt: "Avery" }]);
  expect(cleanHtml(`<b>a <span data-tag="${id}">b</span></b> <span data-tag="x">c</span>`)).toBe(
    `<strong>a </strong><span data-tag="${id}"><strong>b</strong></span> c`,
  );
});

test("no page can put a tag on the clipboard by itself", () => {
  start(p("Last"));
  select(1);
  paste(
    '<p data-pm-slice="1 1 []"><span data-tag="abcdefabcdef" data-subject="5" data-sub="x">Avery</span></p>',
  );
  expect(all()).toEqual([]);
  expect(reads()).toBe("AveryLast");
});

// --- in footnotes

const noted = () => {
  start(
    line(
      words("Text"),
      footnote("fn", said(words("See "), tagged("Avery", "inside", { sub: "letters" }))),
    ),
    p("Last"),
  );
};
const parts = () => (allNotes(editor.state.doc)[0]?.node.attrs as FootnoteAttrs).parts;

test("a tag in a footnote is read, changed, and taken off there", () => {
  noted();
  const id = "inside000000";
  expect(all()).toMatchObject([
    { id, note_id: "fn0000000000", excerpt: "Avery", sub: "letters", before: "See " },
  ]);
  expect(placeOf(editor.state.doc, id)).toBe(at("Text", true) + 1);
  changeTag(editor, id, { listed: false });
  expect(all()).toMatchObject([{ id, sub: "letters", listed: false }]);
  changeNote(editor, "fn0000000000", { unsure: true });
  expect(all()).toHaveLength(1);
  removeTag(editor, id);
  expect(parts()).toEqual([{ type: "words", content: [{ type: "text", text: "See Avery" }] }]);
  editor.commands.undo();
  expect(all()).toHaveLength(1);
});

test("a footnote that is copied has other tags for the same records, and cut the same", () => {
  noted();
  select(at("Text"), at("Text", true) + 1);
  const copy = toClipboard(editor.view.dom, "copy");
  select(at("Last"));
  paste(copy);
  const [first, second] = all();
  expect(first?.id).toBe("inside000000");
  expect(second).toMatchObject({ subject_id: 7, sub: "letters", excerpt: "Avery" });
  expect(second?.id).not.toBe(first?.id);
  select(at("Text"), at("Text", true) + 1);
  const cut = toClipboard(editor.view.dom, "cut");
  select(at("Last", true));
  paste(cut);
  expect(all().map(({ id }) => id)).toEqual([second?.id, first?.id]);
});

test("what is cut in the words of a footnote and pasted in the text is tagged there", () => {
  start(p("Last"));
  const one = schema.nodeFromJSON(line(tagged("Avery", "one", { subject_id: 12, sub: "years" })));
  const slice = new Slice(one.content, 0, 0);
  const { view } = editor;
  const props = inWords();
  const copied = props.transformCopied?.call(undefined, slice, view) ?? slice;
  const html = copied.content.firstChild?.marks[0]?.attrs;
  expect(html).toEqual({ id: "one000000000", subject_id: 0, sub: "", listed: true });
  select(1);
  for (let time = 0; time < 2; time++)
    paste('<p data-pm-slice="1 1 []"><span data-tag="one000000000">Avery</span></p>');
  expect(all()).toMatchObject([
    { id: "one000000000", subject_id: 12, sub: "years" },
    { subject_id: 12, sub: "years" },
  ]);
  const again = props.transformPasted?.call(undefined, copied, view, false) ?? slice;
  // It is there already, so it is another one.
  expect(again.content.firstChild?.marks[0]?.attrs).toMatchObject({ subject_id: 12, sub: "years" });
  expect(again.content.firstChild?.marks[0]?.attrs.id).not.toBe("one000000000");
});

test("an id that is in the text and in a footnote stays in the text", () => {
  start(
    line(words("x"), footnote("fn", said(tagged("Zoe", "one")))),
    line(tagged("Avery", "one", { sub: "years" })),
  );
  select(1);
  type("a");
  expect(all().find(({ excerpt }) => excerpt === "Avery")?.id).toBe("one000000000");
  expect(all().find(({ excerpt }) => excerpt === "Zoe")?.id).not.toBe("one000000000");
});

test("a comparison says nothing of tags, in the text and in footnotes", () => {
  const text = (isTagged: boolean) => {
    const name = isTagged ? tagged("Avery", "one") : words("Avery");
    return block("doc", line(words("See "), name, footnote("fn", said(words("By "), name))));
  };
  // How the words are divided, which no one sees, is all that may differ.
  const all = (isTagged: boolean) =>
    JSON.stringify(linesOf(text(isTagged))).replaceAll(/"runs":\[[^\]]*\],?/g, "");
  expect(all(true)).toBe(all(false));
});
