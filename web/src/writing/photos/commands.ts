/** What can be done with the photos of a text, and what the keys do at one. */

import type { Editor } from "@tiptap/core";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { closeHistory } from "@tiptap/pm/history";
import type { Node, Slice } from "@tiptap/pm/model";
import {
  NodeSelection,
  Selection,
  TextSelection,
  type Command,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { newId } from "../ids";
import { send } from "../notes/commands";
import type { NewWords } from "../suggestions/shape";
import { lengthOf } from "../values";
import {
  CAPTION_LENGTH,
  captionRuns,
  PHOTO,
  type Caption,
  type PhotoAttrs,
  type PhotoSize,
} from "./shape";

const isPhotoNode = (node: Node | null | undefined): node is Node => node?.type.name === PHOTO;

export function selectedPhoto({ selection }: Pick<EditorState, "selection">) {
  return selection instanceof NodeSelection && isPhotoNode(selection.node) ? selection : null;
}

/** As it may be stored, or null if it is too long. */
export function captionOf(words: Caption): Caption | null {
  const clean = captionRuns(words).flatMap(({ text, bold, italic }): NewWords[] => {
    const own = text.replaceAll(/[\p{Surrogate}\0]/gu, "");
    if (own === "") return [];
    const marks: NewWords["marks"] = [];
    if (bold) marks.push({ type: "bold" });
    if (italic) marks.push({ type: "italic" });
    return [{ type: "text", text: own, ...(marks.length > 0 ? { marks } : {}) }];
  });
  const length = clean.reduce((sum, { text }) => sum + lengthOf(text), 0);
  return length > CAPTION_LENGTH ? null : clean;
}

function find({ doc }: Pick<EditorState, "doc">, id: string): { node: Node; pos: number } | null {
  let found: { node: Node; pos: number } | null = null;
  doc.forEach((node, pos) => {
    if (isPhotoNode(node) && node.attrs.id === id) found = { node, pos };
  });
  return found;
}

/** Where the photo with this id of its place stands, or null if it is not there. */
export const photoAt = (state: Pick<EditorState, "doc">, id: string): number | null =>
  find(state, id)?.pos ?? null;

const select = (tr: Transaction, pos: number) =>
  tr.setSelection(NodeSelection.create(tr.doc, pos)).scrollIntoView();

/** Below all that the cursor stands in, or in the place of an empty line. The id of the place. */
export function insertPhoto(editor: Editor, photo_id: number): string {
  const { tr, schema, selection } = editor.state;
  const { $from, $to, empty } = selection;
  const id = newId();
  const photo = schema.node(PHOTO, { id, photo_id, size: "text", caption: null });
  let at = $to.depth === 0 ? $to.pos : $to.after(1);
  const isBlank =
    empty &&
    $from.depth === 1 &&
    $from.parent.type.name === "paragraph" &&
    !$from.parent.childCount;
  if (isBlank) {
    at = $from.before(1);
    tr.replaceWith(at, at + $from.parent.nodeSize, photo);
  } else tr.insert(at, photo);
  send(editor, select(tr, at));
  return id;
}

/** For `visit` see inVisit: all that is written in one is one step to undo. */
export function changePhoto(
  editor: Editor,
  id: string,
  to: { size?: PhotoSize; caption?: PhotoAttrs["caption"] },
  visit?: number,
): boolean {
  const found = find(editor.state, id);
  if (found === null) return false;
  const { tr } = editor.state;
  for (const [name, value] of Object.entries(to)) tr.setNodeAttribute(found.pos, name, value);
  send(editor, tr, visit);
  return true;
}

export function removePhoto(editor: Editor, id: string): boolean {
  const found = find(editor.state, id);
  if (found === null) return false;
  const { tr } = editor.state;
  send(editor, takeOut(tr.setSelection(NodeSelection.create(tr.doc, found.pos))));
  return true;
}

/** Whether there is a block that it can go past. */
export function canMove({ doc }: { doc: Node }, id: string, by: 1 | -1): boolean {
  const index = doc.children.findIndex((node) => isPhotoNode(node) && node.attrs.id === id);
  return index !== -1 && index + by >= 0 && index + by < doc.childCount;
}

/** Past the block above or below it. A list or a quote is one block. */
export function movePhoto(editor: Editor, id: string, by: 1 | -1): boolean {
  const { state } = editor;
  const found = find(state, id);
  if (found === null || !canMove(state, id, by)) return false;
  const { node, pos } = found;
  const { tr, doc } = state;
  const $pos = doc.resolve(pos);
  const beside = by === -1 ? $pos.nodeBefore : doc.resolve(pos + node.nodeSize).nodeAfter;
  const at = pos + by * (beside?.nodeSize ?? 0);
  tr.delete(pos, pos + node.nodeSize).insert(at, node);
  send(editor, select(tr, at));
  return true;
}

// --- keys

/**
 * To the very beginning or end of the text, where a photo stands there. The browser knows only of
 * lines, and would stop on the other side of it.
 */
export const pastPhotos =
  (by: 1 | -1): Command =>
  ({ doc, tr }, dispatch) => {
    if (!isPhotoNode(by === -1 ? doc.firstChild : doc.lastChild)) return false;
    const $end = doc.resolve(by === -1 ? 0 : doc.content.size);
    dispatch?.(tr.setSelection(new GapCursor($end)).scrollIntoView());
    return true;
  };

/** The photo that is selected goes, and the cursor to the words after it. */
function takeOut(tr: Transaction): Transaction {
  const { from } = tr.selection;
  tr.deleteSelection();
  return tr.setSelection(Selection.near(tr.doc.resolve(from))).scrollIntoView();
}

/** A new paragraph below the photo that is selected, with these words and the cursor in it. */
export const belowPhoto =
  (words = ""): Command =>
  (state, dispatch) => {
    const photo = selectedPhoto(state);
    if (photo === null) return false;
    const { tr, schema } = state;
    tr.insert(photo.to, schema.node("paragraph", null, words === "" ? [] : [schema.text(words)]));
    tr.setSelection(TextSelection.create(tr.doc, photo.to + 1 + words.length));
    // A step of its own, whatever was typed before it.
    dispatch?.(closeHistory(tr).scrollIntoView());
    return true;
  };

/**
 * At a photo the key selects it, and only the next press takes it out: it is more than the one
 * letter that would go elsewhere.
 */
export const deletePhoto =
  (by: 1 | -1): Command =>
  (state, dispatch) => {
    const { selection, doc, tr } = state;
    if (selectedPhoto(state) !== null) {
      dispatch?.(closeHistory(takeOut(tr)));
      return true;
    }
    const { $head, empty } = selection;
    if (!empty || $head.depth > 1) return false;
    let edge = $head.pos;
    if ($head.depth === 1) {
      if ($head.parentOffset !== (by === -1 ? 0 : $head.parent.content.size)) return false;
      edge = by === -1 ? $head.before() : $head.after();
    }
    const $edge = doc.resolve(edge);
    if (!isPhotoNode(by === -1 ? $edge.nodeBefore : $edge.nodeAfter)) return false;
    dispatch?.(select(tr, by === -1 ? edge - 1 : edge));
    return true;
  };

/** Puts what is pasted below the photo that is selected, and not in its place. */
export function pasteBelow(state: EditorState, slice: Slice): Transaction | null {
  const photo = selectedPhoto(state);
  if (photo === null || slice.size === 0) return null;
  const { tr, schema } = state;
  const { to } = photo;
  if (slice.openStart === 0) {
    // Whole blocks, which stand by themselves.
    tr.replaceRange(to, to, slice);
    const end = tr.mapping.map(to);
    const last = tr.doc.resolve(end).nodeBefore;
    if (last !== null && isPhotoNode(last)) tr.setSelection(NodeSelection.create(tr.doc, end - 1));
    else tr.setSelection(Selection.near(tr.doc.resolve(end), -1));
  } else {
    tr.insert(to, schema.node("paragraph"));
    tr.setSelection(TextSelection.create(tr.doc, to + 1)).replaceSelection(slice);
  }
  return closeHistory(tr).scrollIntoView().setMeta("paste", true).setMeta("uiEvent", "paste");
}
