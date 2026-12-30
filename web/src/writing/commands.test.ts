import type { Editor } from "@tiptap/core";
import { NodeSelection, Selection, TextSelection, type Command } from "@tiptap/pm/state";
import { expect, test } from "vitest";
import { toClipboard } from "../testing";
import * as all from "./commands";
import { makeEditor } from "./makeEditor";
import * as marking from "./marking";
import * as notes from "./notes/commands";
import { allNotes } from "./notes/numbers";
import { checkNotes } from "./notes/shape";
import { headingsOf } from "./reading";
import { everyKind } from "./sampleText";
import * as tags from "./tags/commands";
import { tagsOf } from "./tags/reading";
import { tagIds } from "./tags/repair";

const parts = (text: string) => [
  { type: "words" as const, content: [{ type: "text" as const, text }] },
];
const by = (command: Command) => (editor: Editor) =>
  command(editor.state, editor.view.dispatch, editor.view);
let clipboard = "";
const things: Record<string, (editor: Editor) => boolean> = {
  section: (editor) => all.toggleHeading(editor, 1),
  topic: (editor) => all.toggleHeading(editor, 2),
  quote: all.toggleQuote,
  body: all.toBody,
  bullets: (editor) => all.toggleList(editor, "bulletList"),
  numbers: (editor) => all.toggleList(editor, "orderedList"),
  scene: all.addSceneBreak,
  back: by(all.backspace),
  delete: by(all.forwardDelete),
  in: by(all.indent(1)),
  out: by(all.indent(-1)),
  enter: (editor) => all.enter(editor) || editor.commands.enter(),
  break: (editor) => editor.commands.insertContent({ type: "hardBreak" }),
  bold: (editor) => editor.commands.toggleMark("bold"),
  undo: (editor) => editor.commands.undo(),
  redo: (editor) => editor.commands.redo(),
  all: (editor) => editor.commands.selectAll(),
  copy: (editor) => {
    const { view, state } = editor;
    clipboard = view.serializeForClipboard(state.selection.content()).dom.innerHTML;
    return true;
  },
  paste: (editor) => editor.view.pasteHTML(clipboard),
  note: (editor) => {
    const id = headingsOf(editor.state.doc)[0]?.id ?? "";
    return all.setHeading(editor, id, { note: `${editor.state.doc.nodeSize}` }, 1);
  },
  cut: (editor) => {
    clipboard = toClipboard(editor.view.dom, "cut") || clipboard;
    return true;
  },
  like: (editor) => marking.toggleMark(editor, "like"),
  reEdit: (editor) => marking.toggleMark(editor, "reEdit"),
  comeBack: (editor) => marking.toggleMark(editor, "comeBack"),
  stop: (editor) => marking.stopHere(editor) !== null,
  whole: (editor) =>
    marking.markSection(editor, headingsOf(editor.state.doc).at(-1)?.id ?? "", "like"),
  markNote: (editor) =>
    marking.setNote(editor, lastMark(editor), `${editor.state.doc.nodeSize}`, 2),
  footnote: (editor) =>
    notes.insertFootnote(editor, [
      { type: "source", source_id: 2, locator: null, prefix: "", suffix: "" },
    ]) !== null,
  needed: (editor) => notes.insertSourceNeeded(editor) !== "",
  changed: (editor) => notes.changeNote(editor, oneNote(editor), { unsure: true }),
  found: (editor) => notes.changeNote(editor, oneNote(editor), { parts: parts("Found.") }),
  noted: (editor) => notes.changeNote(editor, oneNote(editor), { note: "Ask" }, 3),
  removed: (editor) => notes.removeNote(editor, oneNote(editor)),
  noteBack: by(notes.deleteNote(-1)),
  noteOn: by(notes.deleteNote(1)),
  tagged: (editor) =>
    tags.tagWords(editor, tags.targetOf(editor.state), 1 + (editor.state.selection.from % 3)) !==
    null,
  retagged: (editor) => tags.changeTag(editor, oneTag(editor), { sub: "early years" }),
  listed: (editor) => tags.changeTag(editor, oneTag(editor), { listed: false }, 4),
  untagged: (editor) => tags.removeTag(editor, oneTag(editor)),
  unmark: (editor) => marking.removeMark(editor, lastMark(editor)),
};
const oneNote = (editor: Editor) => {
  const all = allNotes(editor.state.doc);
  return (all[editor.state.selection.from % (all.length || 1)]?.node.attrs.id ?? "") as string;
};
const oneTag = (editor: Editor) => {
  const all = tagsOf(editor.state.doc);
  return all[editor.state.selection.from % (all.length || 1)]?.id ?? "";
};
const lastMark = (editor: Editor) => marking.marksOf(editor.state.doc).at(-1)?.id ?? "";

test("nothing that is done, wherever the cursor is, fails or makes what is not allowed", () => {
  let state = 5;
  const below = (n: number) => (state = (state * 48_271) % 2_147_483_647) % n;
  const editor = makeEditor({ element: document.createElement("div"), text: everyKind });
  const names = Object.keys(things);
  for (let step = 0; step < 6_000; step++) {
    if (step % 150 === 0) editor.commands.setContent(everyKind);
    const { doc, tr } = editor.state;
    const $from = doc.resolve(below(doc.content.size + 1));
    const $to = below(3) > 0 ? $from : doc.resolve(below(doc.content.size + 1));
    const node = $from.nodeAfter;
    let selection: Selection = TextSelection.between($from, $to);
    if (below(9) === 0 && node?.isText === false && NodeSelection.isSelectable(node))
      selection = NodeSelection.create(doc, $from.pos);
    editor.view.dispatch(tr.setSelection(selection));
    const name = names[below(names.length)] ?? "";
    const where = `${name} at ${selection.from} to ${selection.to} in ${doc.toString()}`;
    expect(() => {
      things[name]?.(editor);
      editor.state.doc.check();
      checkNotes(editor.getJSON());
      const ids = allNotes(editor.state.doc).map(({ node }) => node.attrs.id as string);
      if (new Set(ids).size < ids.length) throw new Error("two notes with one id");
      const { tr } = editor.state;
      tagIds(tr);
      if (tr.docChanged) throw new Error("a tag that says two things");
    }, where).not.toThrow();
  }
}, 30_000);
