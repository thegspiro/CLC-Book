/** What can be done with footnotes, and how the keys behave beside one. */

import { Extension, type Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { DOMSerializer } from "@tiptap/pm/model";
import {
  NodeSelection,
  Plugin,
  Selection,
  TextSelection,
  type Command,
  type Transaction,
} from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { newId } from "../ids";
import { MARK_NOTE_LENGTH, noteOf } from "../notes";
import { inVisit } from "../visits";
import { clipboard, type NoteStorage } from "./clipboard";
import { cleanParts, type FootnoteAttrs, type NeededAttrs, type Part } from "./shape";
import { allNotes, isNote, names } from "./numbers";

/** A step of its own to undo, and not one with the typing before or after it. */
function send(editor: Editor, tr: Transaction): void {
  editor.view.dispatch(closeHistory(tr));
  editor.view.dispatch(closeHistory(editor.view.state.tr));
}

/** Puts it after what is selected, which stays, and the cursor after it. */
function insert(editor: Editor, name: "footnote" | "sourceNeeded", attrs: object): void {
  const { tr, selection, schema, storedMarks } = editor.state;
  let { $to } = selection;
  // After whole paragraphs that are selected is at the end of the last one.
  if (!$to.parent.isTextblock && $to.nodeBefore?.isLeaf === false)
    $to = Selection.findFrom($to, -1, true)?.$to ?? $to;
  const { isTextblock } = $to.parent;
  // As bold, or as marked, as the words it stands in, so that these go on after it.
  const node = schema.node(name, attrs, undefined, isTextblock ? (storedMarks ?? $to.marks()) : []);
  tr.insert($to.pos, isTextblock ? node : schema.node("paragraph", null, node));
  const after = $to.pos + (isTextblock ? 1 : 2);
  send(editor, tr.setSelection(TextSelection.create(tr.doc, after)).scrollIntoView());
}

/** Its id, or null if there is nothing in the parts, or more than a note may hold. */
export function insertFootnote(
  editor: Editor,
  parts: readonly Part[],
  unsure = false,
): string | null {
  const clean = cleanParts(parts);
  if (clean === null) return null;
  const id = newId();
  insert(editor, "footnote", { id, unsure, parts: clean });
  return id;
}

/** Its id. */
export function insertSourceNeeded(editor: Editor): string {
  const id = newId();
  insert(editor, "sourceNeeded", { id, note: "" });
  return id;
}

const find = (editor: Editor, id: string) =>
  allNotes(editor.state.doc).find(({ node }) => node.attrs.id === id);

/**
 * Changes some of what a note has. A source that is needed becomes a footnote when it is given
 * parts. False, and nothing is changed, if it is not there, or if a note cannot hold that: whoever
 * asks still has the words, and says so. For `visit` see inVisit: all of one is one step to undo.
 */
export function changeNote(
  editor: Editor,
  id: string,
  attrs: Partial<Omit<FootnoteAttrs, "id">> | Partial<Omit<NeededAttrs, "id">>,
  visit?: number,
): boolean {
  const found = find(editor, id);
  if (found === undefined) return false;
  const { node, pos } = found;
  const { tr, selection } = editor.state;
  const { parts: given, unsure } = attrs as Partial<FootnoteAttrs>;
  const { note } = attrs as Partial<NeededAttrs>;
  const parts = given === undefined ? undefined : cleanParts(given);
  if (parts === null) return false;
  if (node.type.name === "footnote") {
    if (note !== undefined) return false;
    if (parts !== undefined) tr.setNodeAttribute(pos, "parts", parts);
    if (unsure !== undefined) tr.setNodeAttribute(pos, "unsure", unsure);
  } else if (parts !== undefined) {
    const { footnote } = editor.schema.nodes;
    tr.setNodeMarkup(pos, footnote, { id, unsure: unsure ?? false, parts });
    const isSelected = selection instanceof NodeSelection && selection.from === pos;
    if (isSelected) tr.setSelection(NodeSelection.create(tr.doc, pos));
  } else {
    if (note === undefined) return false;
    tr.setNodeAttribute(pos, "note", noteOf(note, MARK_NOTE_LENGTH));
  }
  if (visit === undefined) send(editor, tr);
  else {
    inVisit(editor, tr, visit);
    editor.view.dispatch(tr);
  }
  return true;
}

export function removeNote(editor: Editor, id: string): boolean {
  const found = find(editor, id);
  if (found === undefined) return false;
  send(editor, editor.state.tr.delete(found.pos, found.pos + 1));
  return true;
}

// --- keys

const isSelected = ({ selection }: { selection: Selection }) =>
  selection instanceof NodeSelection && isNote(selection.node);

/**
 * Beside a note the key selects it first, and only the next press takes it out: there is more in
 * it than the one letter that it looks like.
 */
export const deleteNote =
  (by: 1 | -1): Command =>
  (state, dispatch) => {
    const { selection, tr } = state;
    if (isSelected(state)) {
      dispatch?.(closeHistory(tr.deleteSelection()).scrollIntoView());
      return true;
    }
    const { $head, empty } = selection;
    if (!empty || !isNote(by === -1 ? $head.nodeBefore : $head.nodeAfter)) return false;
    const pos = by === -1 ? $head.pos - 1 : $head.pos;
    dispatch?.(tr.setSelection(NodeSelection.create(tr.doc, pos)).scrollIntoView());
    return true;
  };

/** What is typed or pasted while a note is selected comes after it, and not in its place. */
export function toAfterNote(view: EditorView): void {
  const { state } = view;
  if (!view.editable || !isSelected(state)) return;
  view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, state.selection.to)));
}

const RIGHT_TO_LEFT =
  /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;

/** One press goes past a note, as past a letter. The editor would stop on it, to select it. */
const pastNote =
  (key: string): Command =>
  ({ selection, tr }, dispatch) => {
    if (!(selection instanceof TextSelection) || !selection.empty) return false;
    const { $head } = selection;
    // As the page does it, the first letter decides which way a paragraph runs.
    const [first = ""] = /\p{L}/u.exec($head.parent.textContent) ?? [];
    const by = (key === "ArrowRight") === RIGHT_TO_LEFT.test(first) ? -1 : 1;
    if (!isNote(by === -1 ? $head.nodeBefore : $head.nodeAfter)) return false;
    dispatch?.(tr.setSelection(TextSelection.create(tr.doc, $head.pos + by)).scrollIntoView());
    return true;
  };

const keys = () =>
  new Plugin({
    props: {
      handleKeyDown: (view, { key, altKey, ctrlKey, metaKey, shiftKey }) => {
        const isHeld = altKey || ctrlKey || metaKey;
        if ((key === "ArrowLeft" || key === "ArrowRight") && !isHeld && !shiftKey)
          return pastNote(key)(view.state, view.dispatch, view);
        // A keyboard on a screen says only "Unidentified". AltGr is Ctrl and Alt on some.
        const isLetter = key.length === 1 && (!isHeld || (ctrlKey && altKey) || altKey);
        if (isLetter || ["Enter", "Dead", "Process", "Unidentified"].includes(key))
          toAfterNote(view);
        return false;
      },
      handleDOMEvents: {
        compositionstart: (view) => {
          toAfterNote(view);
          return false;
        },
        paste: (view) => {
          toAfterNote(view);
          return false;
        },
        // Where a key comes without its name, as from most keyboards on a screen.
        beforeinput: (view, event) => {
          const { inputType, cancelable } = event;
          const way = /^delete.*(Backward|Forward)$/.exec(inputType)?.[1];
          if (way === undefined || !cancelable || !view.editable || view.composing) return false;
          const command = deleteNote(way === "Backward" ? -1 : 1);
          if (!command(view.state, view.dispatch, view)) return false;
          event.preventDefault();
          return true;
        },
      },
    },
  });

/** All that the notes need of the editor, besides the nodes themselves. */
export const Notes = Extension.create<object, NoteStorage>({
  name: "notes",
  priority: 300, // before the other keys, and what the editor copies by itself
  addStorage: () => ({ runsOf: null }),
  addProseMirrorPlugins() {
    const { editor, storage } = this;
    return [names(), keys(), clipboard(DOMSerializer.fromSchema(editor.schema), storage)];
  },
});

declare module "@tiptap/core" {
  interface Storage {
    notes: NoteStorage;
  }
}
