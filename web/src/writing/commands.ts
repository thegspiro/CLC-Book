/**
 * What can be done to a text. Each returns false, and changes nothing, where it does not apply.
 * The keys and the toolbar both use these.
 */

import { closeHistory } from "@tiptap/pm/history";
import type { Editor } from "@tiptap/core";
import { joinTextblockBackward, joinTextblockForward, lift } from "@tiptap/pm/commands";
import type { Node, NodeType, ResolvedPos } from "@tiptap/pm/model";
import { liftListItem, sinkListItem, wrapRangeInList } from "@tiptap/pm/schema-list";
import {
  NodeSelection,
  Selection,
  TextSelection,
  type Command,
  type Transaction,
} from "@tiptap/pm/state";
import { canJoin, liftTarget } from "@tiptap/pm/transform";
import { keepMarks } from "./marking";
import { HEADING_NOTE_LENGTH, noteOf } from "./notes";
import { toAfterNote } from "./notes/commands";
import { positionOf } from "./reading";
import { deepestList, MAX_LIST_DEPTH } from "./repair";
import { inVisit } from "./visits";

export type ListKind = "bulletList" | "orderedList";
type Level = 1 | 2;

const run = (editor: Editor, command: Command) => {
  const { state, view } = editor;
  // Bold or italic that was asked for at an empty place stays asked for.
  const dispatch = (tr: Transaction) => {
    view.dispatch(state.storedMarks === null ? tr : tr.setStoredMarks(state.storedMarks));
  };
  return command(state, dispatch, view);
};

export const isList = (node: Node) =>
  node.type.name === "bulletList" || node.type.name === "orderedList";

const isBlankLine = (node: Node | null) =>
  node?.type.name === "paragraph" && node.content.size === 0;

/** The paragraphs and headings that are selected, wholly or in part, and where they begin. */
export function selected(doc: Node, selection: Selection): { node: Node; pos: number }[] {
  const found: { node: Node; pos: number }[] = [];
  const { from, to } = selection;
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true;
    // Not one where the selection only ends before its first letter.
    if (from === to || to > pos + 1 || found.length === 0) found.push({ node, pos });
    return false;
  });
  return found;
}

/** Takes all that is selected out of the lists and quotes it is in. */
function liftOut(tr: Transaction): boolean {
  for (;;) {
    const inside = selected(tr.doc, tr.selection).find(({ pos }) => tr.doc.resolve(pos).depth > 0);
    if (inside === undefined) return true;
    const range = tr.doc.resolve(inside.pos + 1).blockRange();
    const target = range === null ? null : liftTarget(range);
    if (range === null || target === null) return false;
    tr.lift(range, target);
  }
}

/** Neighbors at the top of the text among the selected, as [from, to] of their positions. */
function runs(tr: Transaction): { from: number; to: number }[] {
  const result: { from: number; to: number }[] = [];
  for (const { node, pos } of selected(tr.doc, tr.selection)) {
    const last = result.at(-1);
    if (last?.to === pos) last.to = pos + node.nodeSize;
    else result.push({ from: pos, to: pos + node.nodeSize });
  }
  return result;
}

/** What was marked as a section is marked as a paragraph from then on. */
function toParagraphs(tr: Transaction, paragraph: NodeType): void {
  for (const { node, pos } of selected(tr.doc, tr.selection).toReversed()) {
    if (node.type === paragraph) continue;
    tr.setNodeMarkup(pos, paragraph);
    if (node.type.name === "heading") keepMarks(tr, node, pos);
  }
}

const isHeading = (node: Node, level: Level) =>
  node.type.name === "heading" && node.attrs.level === level;

/** A section or a topic, or plain text again. Turned into the other it keeps all it has. */
export const toggleHeading = (editor: Editor, level: Level) =>
  run(editor, (state, dispatch) => {
    const { tr, schema } = state;
    const { heading, paragraph } = schema.nodes;
    const blocks = selected(tr.doc, tr.selection);
    if (heading === undefined || paragraph === undefined || blocks.length === 0) return false;
    if (blocks.every(({ node }) => isHeading(node, level))) toParagraphs(tr, paragraph);
    else {
      if (!liftOut(tr)) return false;
      for (const { node, pos } of selected(tr.doc, tr.selection)) {
        const own = node.type === heading ? node.attrs : {};
        tr.setNodeMarkup(pos, heading, { ...own, level });
      }
    }
    dispatch?.(tr.scrollIntoView());
    return true;
  });

/** Plain paragraphs again, whatever they were. */
export const toBody = (editor: Editor) =>
  run(editor, (state, dispatch) => {
    const { tr, schema } = state;
    const { paragraph } = schema.nodes;
    if (paragraph === undefined || selected(tr.doc, tr.selection).length === 0) return false;
    if (!liftOut(tr)) return false;
    toParagraphs(tr, paragraph);
    dispatch?.(tr.scrollIntoView());
    return true;
  });

const isInQuote = ($pos: ResolvedPos) => $pos.parent.type.name === "blockquote";

export const toggleQuote = (editor: Editor) =>
  run(editor, (state, dispatch) => {
    const { tr, schema } = state;
    const { blockquote, paragraph } = schema.nodes;
    const blocks = selected(tr.doc, tr.selection);
    if (blockquote === undefined || paragraph === undefined || blocks.length === 0) return false;
    const off = blocks.every(({ pos }) => isInQuote(tr.doc.resolve(pos)));
    if (!liftOut(tr)) return false;
    if (!off) {
      toParagraphs(tr, paragraph);
      for (const { from, to } of runs(tr).toReversed()) {
        const range = tr.doc.resolve(from + 1).blockRange(tr.doc.resolve(to - 1));
        if (range !== null) tr.wrap(range, [{ type: blockquote }]);
      }
    }
    dispatch?.(tr.scrollIntoView());
    return true;
  });

/** The innermost list that holds all that is selected. */
export function listAround({ $from, $to }: Selection): { node: Node; pos: number } | null {
  for (let depth = $from.sharedDepth($to.pos); depth > 0; depth--) {
    const node = $from.node(depth);
    if (isList(node)) return { node, pos: $from.before(depth) };
  }
  return null;
}

export const toggleList = (editor: Editor, kind: ListKind) =>
  run(editor, (state, dispatch, view) => {
    const { tr, schema } = state;
    const type = schema.nodes[kind];
    const { listItem, paragraph } = schema.nodes;
    if (type === undefined || listItem === undefined || paragraph === undefined) return false;
    if (selected(tr.doc, tr.selection).length === 0) return false;
    const around = listAround(tr.selection);
    if (around?.node.type === type) return liftListItem(listItem)(state, dispatch, view);
    if (around !== null) tr.setNodeMarkup(around.pos, type);
    else {
      if (!liftOut(tr)) return false;
      toParagraphs(tr, paragraph);
      for (const { from, to } of runs(tr).toReversed()) {
        const range = tr.doc.resolve(from + 1).blockRange(tr.doc.resolve(to - 1));
        if (range === null || !wrapRangeInList(tr, range, type)) return false;
        joinLists(tr, from);
      }
    }
    dispatch?.(tr.scrollIntoView());
    return true;
  });

/** Joins the list that begins here with one of the same kind right before or after it. */
function joinLists(tr: Transaction, at: number): void {
  const list = tr.doc.nodeAt(at);
  if (list === null) return;
  const end = at + list.nodeSize;
  if (tr.doc.nodeAt(end)?.type === list.type && canJoin(tr.doc, end)) tr.join(end);
  if (tr.doc.resolve(at).nodeBefore?.type === list.type && canJoin(tr.doc, at)) tr.join(at);
}

/** After what is selected, or in place of an empty paragraph, with a paragraph to go on in. */
export const addSceneBreak = (editor: Editor) =>
  run(editor, (state, dispatch) => {
    const { tr, schema } = state;
    const { sceneBreak, paragraph } = schema.nodes;
    if (sceneBreak === undefined || paragraph === undefined) return false;
    const { $from, $to, empty } = tr.selection;
    const start = $from.depth === 0 ? $from.pos : $from.before(1);
    const inLine = empty && $from.depth === 1;
    let at = $to.depth === 0 ? $to.pos : $to.after(1);
    if (inLine && isBlankLine($from.parent)) {
      at = start;
      tr.replaceWith(start, start + $from.parent.nodeSize, sceneBreak.create());
    } else {
      if (inLine && $from.parentOffset === 0) at = start;
      else if (inLine && $from.parentOffset < $from.parent.content.size) {
        // In the middle it divides the paragraph. Lists and quotes stay whole.
        tr.split($from.pos, 1, [{ type: paragraph }]);
        at = $from.pos + 1;
      }
      tr.insert(at, sceneBreak.create());
    }
    const after = at + 1;
    if (tr.doc.nodeAt(after)?.isTextblock !== true) tr.insert(after, paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, after + 1));
    dispatch?.(tr.scrollIntoView());
    return true;
  });

/** Changes what a section or topic has beside its words. For `visit` see inVisit. */
export function setHeading(
  editor: Editor,
  id: string,
  change: { status?: string; note?: string },
  visit?: number,
): boolean {
  const at = positionOf(editor.state.doc, id);
  if (at === null) return false;
  const { tr } = editor.state;
  const { status, note } = change;
  if (status !== undefined) tr.setNodeAttribute(at, "status", status);
  if (note !== undefined) tr.setNodeAttribute(at, "note", noteOf(note, HEADING_NOTE_LENGTH));
  inVisit(editor, tr, visit);
  editor.view.dispatch(tr);
  return true;
}

// --- keys

/** Divides a heading. The first half stays what it was, and the second is a new one. */
const splitHeading: Command = (state, dispatch) => {
  const { $from, $to } = state.selection;
  const { type, attrs, content } = $from.parent;
  if (type.name !== "heading" || $from.parent !== $to.parent) return false;
  if ($from.parentOffset === 0 || $to.parentOffset === content.size) return false;
  const tr = state.tr.deleteSelection();
  tr.split($from.pos, 1, [{ type, attrs: { ...attrs, id: null, note: "", marks: [] } }]);
  dispatch?.(tr.scrollIntoView());
  return true;
};

/**
 * What is selected goes first, or a selection from one kind of block into another could not be
 * divided. False where the editor's own Enter does the rest.
 */
export function enter(editor: Editor): boolean {
  toAfterNote(editor.view);
  if (!editor.state.selection.empty && !(editor.state.selection instanceof NodeSelection))
    editor.commands.deleteSelection();
  const { state, view } = editor;
  return splitHeading(state, view.dispatch, view) || editor.commands.splitListItem("listItem");
}

/**
 * Beside a stop the key goes past it, or whoever comes back to one would lose it, with its note,
 * by the first letter they take away.
 */
export const pastStop =
  (by: 1 | -1): Command =>
  ({ selection, tr }, dispatch) => {
    const { $head, empty } = selection;
    const next = by === -1 ? $head.nodeBefore : $head.nodeAfter;
    if (!empty || next?.type.name !== "stop") return false;
    dispatch?.(tr.setSelection(TextSelection.create(tr.doc, $head.pos + by)).scrollIntoView());
    return true;
  };

/** Puts these words where the cursor is, as if they were typed, and as one step to undo. */
export function typeIn(editor: Editor, words: string): void {
  if (words === "") return;
  const { view } = editor;
  const { selection } = view.state;
  // Next to a scene break it may be the break itself, which the words would replace.
  if (!(selection instanceof TextSelection)) {
    const { $to } = selection;
    const near = Selection.findFrom($to, 1, true) ?? Selection.findFrom($to, -1, true);
    if (near !== null) view.dispatch(view.state.tr.setSelection(near));
  }
  view.dispatch(closeHistory(view.state.tr));
  for (const [index, line] of words.split("\n").entries()) {
    if (index > 0) {
      const key = new KeyboardEvent("keydown", { key: "Enter" });
      view.someProp("handleKeyDown", (handle) => handle(view, key));
    }
    if (line !== "") view.dispatch(view.state.tr.insertText(line));
  }
  view.dispatch(closeHistory(view.state.tr));
}

/** At the start of a list item or a quote it only ends that. Elsewhere it joins the words. */
export const backspace: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection;
  const { listItem } = state.schema.nodes;
  if (!empty || !$from.parent.isTextblock || $from.parentOffset > 0) return false;
  if ($from.depth > 1 && $from.index(-1) === 0) {
    if ($from.node(-1).type === listItem) return liftListItem(listItem)(state, dispatch, view);
    return lift(state, dispatch);
  }
  // A blank line above goes, and a heading below it stays one.
  const before = state.doc.resolve($from.before()).nodeBefore;
  if (isBlankLine(before)) {
    const end = $from.before();
    dispatch?.(state.tr.delete(end - 2, end).scrollIntoView());
    return true;
  }
  return joinTextblockBackward(state, dispatch, view);
};

export const forwardDelete: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.depth === 0 || $from.parentOffset < $from.parent.content.size) return false;
  const after = state.doc.resolve($from.after()).nodeAfter;
  if (isBlankLine($from.parent) && after?.isTextblock === true) {
    dispatch?.(state.tr.delete($from.before(), $from.after()).scrollIntoView());
    return true;
  }
  return joinTextblockForward(state, dispatch, view);
};

/**
 * Further in, or out again. In a list the key does nothing else, or it would take the person out
 * of the text in the middle of a sentence.
 */
export const indent =
  (by: 1 | -1): Command =>
  (state, dispatch, view) => {
    const { listItem } = state.schema.nodes;
    if (listItem === undefined || listAround(state.selection) === null) return false;
    if (by === -1) liftListItem(listItem)(state, dispatch, view);
    else
      sinkListItem(listItem)(state, (tr) => {
        if (deepestList(tr.doc) <= MAX_LIST_DEPTH) dispatch?.(tr);
      });
    return true;
  };
