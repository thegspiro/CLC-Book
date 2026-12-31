/** What can be done with footnotes, and how the keys behave beside one. */

import { Extension, type Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { DOMSerializer, type ResolvedPos } from "@tiptap/pm/model";
import {
  NodeSelection,
  Plugin,
  Selection,
  TextSelection,
  type Command,
  type EditorState,
  type SelectionBookmark,
  type Transaction,
} from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { pastStop } from "../commands";
import { newId } from "../ids";
import { MARK_NOTE_LENGTH, noteOf } from "../notes";
import { inVisit } from "../visits";
import { clipboard, type NoteStorage } from "./clipboard";
import { cleanParts, type FootnoteAttrs, type NeededAttrs, type Part } from "./shape";
import { allNotes, isNote, names, noteAt } from "./numbers";

/**
 * A step of its own to undo, and not one with the typing before or after it. Or one with all else
 * that is written in the same visit.
 */
export function send(editor: Editor, tr: Transaction, visit?: number): void {
  if (visit !== undefined) {
    inVisit(editor, tr, visit);
    editor.view.dispatch(tr);
    return;
  }
  editor.view.dispatch(closeHistory(tr));
  editor.view.dispatch(closeHistory(editor.view.state.tr));
}

const CLOSING = /^[.,;:!?…"'”’»›)\]]+/;

/**
 * Where a note for this place stands: after the punctuation that closes the words before it. That
 * is none if words go on right after it, as in "don't" and "3.5", or if there are none before it.
 */
function afterPunctuation($pos: ResolvedPos): ResolvedPos {
  const { parent, parentOffset, pos, doc } = $pos;
  const read = (from: number, to: number) => parent.textBetween(from, to, null, "\ufffc");
  const [signs = ""] = CLOSING.exec(read(parentOffset, parent.content.size)) ?? [];
  const isAfterWords = /\S$/u.test(read(0, parentOffset));
  const goesOn = /^[\p{L}\p{N}]/u.test(read(parentOffset + signs.length, parent.content.size));
  return isAfterWords && !goesOn ? doc.resolve(pos + signs.length) : $pos;
}

export interface Where {
  /** See changeNote. */
  visit?: number;
  /** What was selected when it was asked for. Else it is what is selected now. */
  at?: SelectionBookmark | null;
}

/** Puts it after what is selected, which stays, and the cursor after it. */
function insert(
  editor: Editor,
  name: "footnote" | "sourceNeeded",
  attrs: object,
  { visit, at = null }: Where = {},
): void {
  const { tr, doc, schema, storedMarks } = editor.state;
  const selection = at?.resolve(doc) ?? editor.state.selection;
  let { $to } = selection;
  // After whole paragraphs that are selected is at the end of the last one.
  if (!$to.parent.isTextblock && $to.nodeBefore?.isLeaf === false)
    $to = Selection.findFrom($to, -1, true)?.$to ?? $to;
  // The start of a paragraph is selected with the one before, but nothing that is in it.
  while ($to.parent.isTextblock && $to.parentOffset === 0 && $to.pos > selection.from) {
    const before = Selection.findFrom(doc.resolve($to.before()), -1, true);
    if (before === null) break;
    $to = before.$to;
  }
  const { isTextblock } = $to.parent;
  // Many a way to select a word takes the space after it as well.
  while (
    isTextblock &&
    $to.parentOffset > 0 &&
    $to.pos > selection.from &&
    /\s/u.test($to.parent.textBetween($to.parentOffset - 1, $to.parentOffset, null, "\ufffc"))
  )
    $to = doc.resolve($to.pos - 1);
  if (isTextblock) $to = afterPunctuation($to);
  // As bold, or as marked, as the words it stands in, so that these go on after it.
  const node = schema.node(name, attrs, undefined, isTextblock ? (storedMarks ?? $to.marks()) : []);
  tr.insert($to.pos, isTextblock ? node : schema.node("paragraph", null, node));
  const after = $to.pos + (isTextblock ? 1 : 2);
  // Whoever has gone on to another place in the text meanwhile stays there.
  if (selection.eq(editor.state.selection))
    tr.setSelection(TextSelection.create(tr.doc, after)).scrollIntoView();
  send(editor, tr, visit);
}

/** Its id, or null if there is nothing in the parts, or more than a note may hold. */
export function insertFootnote(
  editor: Editor,
  parts: readonly Part[],
  { unsure = false, ...where }: Where & { unsure?: boolean } = {},
): string | null {
  const clean = cleanParts(parts);
  if (clean === null) return null;
  const id = newId();
  insert(editor, "footnote", { id, unsure, parts: clean }, where);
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
 * The footnote that the cursor is at, on either side of it, or that is selected. In "word|.¹" the
 * cursor is at it too, as a note for this place stands after the punctuation.
 */
export function footnoteAt(state: EditorState): FootnoteAttrs | null {
  const at = noteAt(state);
  if (at !== null) return at.kind === "footnote" ? at.attrs : null;
  const { $head, empty } = state.selection;
  if (!empty || !$head.parent.isTextblock) return null;
  const node =
    $head.nodeAfter?.isText === false ? $head.nodeAfter : afterPunctuation($head).nodeAfter;
  return node?.type.name === "footnote" ? (node.attrs as FootnoteAttrs) : null;
}

/** Adds to the end of a footnote. False as with changeNote. */
export function addParts(editor: Editor, id: string, parts: readonly Part[]): boolean {
  const now = find(editor, id)?.node;
  if (now?.type.name !== "footnote") return false;
  return changeNote(editor, id, { parts: [...(now.attrs as FootnoteAttrs).parts, ...parts] });
}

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
  send(editor, tr, visit);
  return true;
}

export function removeNote(editor: Editor, id: string, visit?: number): boolean {
  const found = find(editor, id);
  if (found === undefined) return false;
  send(editor, editor.state.tr.delete(found.pos, found.pos + 1), visit);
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

/** The other end of what the browser is about to take out, or null if it does not say. */
function reachOf(view: EditorView, event: InputEvent): number | null {
  const [range] = event.getTargetRanges();
  if (range === undefined) return null;
  const { head } = view.state.selection;
  const ends = [
    view.posAtDOM(range.startContainer, range.startOffset),
    view.posAtDOM(range.endContainer, range.endOffset),
  ];
  return ends.find((pos) => pos !== head) ?? null;
}

/**
 * A whole word or line goes only as far as the next note, or the next place to come back to. The
 * browser would take that with it, unseen.
 */
const deleteUpToNote =
  (by: 1 | -1, reaches: () => number | null): Command =>
  ({ selection, doc, tr }, dispatch) => {
    const { $head, empty } = selection;
    const reach = empty && $head.parent.isTextblock ? reaches() : null;
    if (reach === null) return false;
    const { pos: head } = $head;
    const from = Math.max(Math.min(head, reach), $head.start());
    const to = Math.min(Math.max(head, reach), $head.end());
    const kept: number[] = [];
    if (from < to)
      doc.nodesBetween(from, to, (node, pos) => {
        if (isNote(node) || node.type.name === "stop") kept.push(pos);
      });
    const nearest = by === -1 ? kept.at(-1) : kept[0];
    if (nearest === undefined) return false;
    dispatch?.(
      (by === -1 ? tr.delete(nearest + 1, head) : tr.delete(head, nearest)).scrollIntoView(),
    );
    return true;
  };

/** What is typed or pasted while a note is selected comes after it, and not in its place. */
export function toAfterNote(view: EditorView): void {
  const { state } = view;
  if (!view.editable || !isSelected(state)) return;
  view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, state.selection.to)));
}

/**
 * Text that was put in the place of a note goes after it, unless the note was selected together
 * with words. Safari has chosen the place before it says that text comes, as from the list of
 * emoji or a voice, so moving the cursor then is too late there.
 */
function textAfterNote(view: EditorView, from: number, to: number, text: string): boolean {
  const { doc, selection } = view.state;
  if (selection instanceof TextSelection && !selection.empty) return false;
  if (to !== from + 1 || !isNote(doc.nodeAt(from))) return false;
  const insert = () => {
    const tr = view.state.tr.insertText(text, to);
    return tr.setSelection(TextSelection.create(tr.doc, to + text.length)).scrollIntoView();
  };
  // Whatever else looks at what is typed gets to see it, at its new place.
  if (view.someProp("handleTextInput", (handle) => handle(view, to, to, text, insert)) !== true)
    view.dispatch(insert());
  return true;
}

/** The same for more than one line of text, and for a line break, which are not seen as text. */
function linesAfterNote(view: EditorView, { inputType, data }: InputEvent): boolean {
  const isBreak = inputType === "insertLineBreak";
  const isLines = inputType === "insertText" && data !== null && /[\r\n]/.test(data);
  if (!(isBreak || isLines) || !view.editable || !isSelected(view.state)) return false;
  toAfterNote(view);
  if (isLines) return view.pasteText(data);
  const key = new KeyboardEvent("keydown", { key: "Enter", shiftKey: true });
  return view.someProp("handleKeyDown", (handle) => handle(view, key)) === true;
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

function keys(): Plugin {
  /** With the note selected, before a key without a name moved the cursor away from it. */
  let before: EditorState | null = null;
  /** It was the key that takes the note out, as is known only when the browser asks for that. */
  const takeOut: Command = ({ doc, selection, tr }, dispatch) => {
    if (before?.doc !== doc || !selection.empty || selection.from !== before.selection.to)
      return false;
    const { from, to } = before.selection;
    dispatch?.(closeHistory(tr.delete(from, to)).scrollIntoView());
    return true;
  };
  return new Plugin({
    props: {
      // The cursor goes right after a note that is pressed, for what is typed next. Selected, it
      // would be taken for the letters that a word begins with, by a keyboard that names no key.
      handleClickOn: (view, _pos, node, nodePos, _event, isDirect) => {
        if (!isDirect || !isNote(node) || !view.editable) return false;
        const { tr, doc } = view.state;
        view.dispatch(tr.setSelection(TextSelection.create(doc, nodePos + 1)));
        view.focus();
        return true;
      },
      handleKeyDown: (view, { key, altKey, ctrlKey, metaKey, shiftKey }) => {
        // Keyboards on a screen name no key. If letters come, the cursor has to be past the note
        // before they do: moved later, the first of them would be there twice.
        const isNamed = key !== "Unidentified" && key !== "Process";
        before = !isNamed && isSelected(view.state) ? view.state : null;
        const isHeld = altKey || ctrlKey || metaKey;
        if ((key === "ArrowLeft" || key === "ArrowRight") && !isHeld && !shiftKey)
          return pastNote(key)(view.state, view.dispatch, view);
        // AltGr is Ctrl and Alt on some.
        const isLetter = key.length === 1 && (!isHeld || (ctrlKey && altKey) || altKey);
        if (isLetter || !isNamed || key === "Enter" || key === "Dead") toAfterNote(view);
        return false;
      },
      handleTextInput: textAfterNote,
      handleDOMEvents: {
        compositionstart: (view) => {
          toAfterNote(view);
          return false;
        },
        paste: (view) => {
          toAfterNote(view);
          return false;
        },
        // Where no key is named, as from most keyboards on a screen, a list of emoji, or a voice.
        beforeinput: (view, event) => {
          const { inputType, cancelable } = event;
          if (cancelable && linesAfterNote(view, event)) {
            event.preventDefault();
            return true;
          }
          if (inputType.startsWith("insert") && inputType !== "insertFromDrop") toAfterNote(view);
          const way = /^delete.*(Backward|Forward)$/.exec(inputType)?.[1];
          if (way === undefined || !cancelable || !view.editable || view.composing) return false;
          const by = way === "Backward" ? -1 : 1;
          const upTo = deleteUpToNote(by, () => reachOf(view, event));
          const ways = [takeOut, pastStop(by), deleteNote(by), upTo];
          if (!ways.some((command) => command(view.state, view.dispatch, view))) return false;
          event.preventDefault();
          return true;
        },
      },
    },
  });
}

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
