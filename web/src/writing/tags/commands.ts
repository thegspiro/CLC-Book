/** What can be done with tags. */

import type { Editor } from "@tiptap/core";
import type { EditorState } from "@tiptap/pm/state";
import { askFor } from "../asked";
import { newId } from "../ids";
import { selectedWords } from "../marking";
import { send } from "../notes/commands";
import { attrsOf, partsOf, tagMarks, tagSpots } from "./reading";
import { MAX_TAGS, subheading, TAG, withTagsInParts, type TagAttrs } from "./shape";

/** What a tag would go on. */
export interface Target {
  from: number;
  to: number;
  words: string;
}

// With what joins two halves of a word, such as "O'Neal" and "C.J.".
const WORD = /[\p{L}\p{M}\p{N}]+(?:['’.\-\u2010\u2011][\p{L}\p{M}\p{N}]+)*/gu;
const OWNERS = /['’]s$/iu;

const between = ({ doc }: EditorState, from: number, to: number) =>
  doc.textBetween(from, to, " ", ({ type }) => (type.name === "hardBreak" ? " " : ""));

/** What is selected, or else the word at the cursor, without an "'s" at its end. */
export function targetOf(state: EditorState): Target | null {
  const words = selectedWords(state);
  if (words !== null) return { ...words, words: between(state, words.from, words.to) };
  const { $head, empty } = state.selection;
  const { parent, parentOffset } = $head;
  if (!empty || !parent.isTextblock) return null;
  // Every other sign in the line has one place too.
  const line = parent.textBetween(0, parent.content.size, null, "\ufffc");
  for (const { 0: word, index } of line.matchAll(WORD)) {
    if (index > parentOffset || index + word.length < parentOffset) continue;
    const name = word.replace(OWNERS, "");
    const from = $head.start() + index;
    return { from, to: from + name.length, words: name };
  }
  return null;
}

export const canTag = (state: EditorState) => targetOf(state) !== null;

/** Whether the same words are there still, or something was changed before them or in them. */
export const isStill = (state: EditorState, { from, to, words }: Target) =>
  to <= state.doc.content.size && between(state, from, to) === words;

/**
 * Puts a tag for this record there, beside any that are there already. Its id. Null if there are
 * no words, or if they have as many tags as they can.
 */
export function tagWords(editor: Editor, target: Target | null, subject_id: number): string | null {
  if (target === null) return null;
  const { from, to } = target;
  const { doc, tr, schema } = editor.state;
  const nodes: { tags: TagAttrs[]; isWithin: boolean }[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    const isWithin = pos >= from && pos + node.nodeSize <= to;
    if (node.isInline) nodes.push({ tags: tagMarks(node).map(attrsOf), isWithin });
  });
  // The same with nothing more to say would only be there twice.
  const there = nodes[0]?.tags.find(
    (tag) =>
      tag.subject_id === subject_id &&
      tag.sub === "" &&
      nodes.every(({ tags, isWithin }) => isWithin && tags.some(({ id }) => id === tag.id)),
  )?.id;
  const isAll =
    there !== undefined &&
    tagSpots(doc, there).every(({ pos, node }) => pos >= from && pos + node.nodeSize <= to);
  if (isAll) {
    editor.view.dispatch(askFor(tr, there));
    return there;
  }
  if (nodes.some(({ tags }) => tags.length >= MAX_TAGS)) return null;
  const id = newId();
  tr.addMark(from, to, schema.mark(TAG, { id, subject_id, sub: "", listed: true }));
  send(editor, askFor(tr, id));
  return id;
}

/** Changes some of what a tag says, or takes it off if there is null, on all its places. */
function change(
  editor: Editor,
  id: string,
  to: Partial<Omit<TagAttrs, "id">> | null,
  visit?: number,
): boolean {
  const { doc, tr } = editor.state;
  const spots = tagSpots(doc, id);
  if (spots.length === 0) return false;
  for (const { pos, node, isIn } of spots) {
    if (isIn) {
      const parts = withTagsInParts(partsOf(node), (tag) =>
        tag.id !== id ? tag : to === null ? null : { ...tag, ...to },
      );
      tr.setNodeAttribute(pos, "parts", parts);
      continue;
    }
    const end = pos + node.nodeSize;
    for (const mark of tagMarks(node)) {
      if (attrsOf(mark).id !== id) continue;
      tr.removeMark(pos, end, mark);
      if (to !== null) tr.addMark(pos, end, mark.type.create({ ...mark.attrs, ...to }));
    }
  }
  if (tr.docChanged) send(editor, tr, visit);
  return true;
}

/** For `visit` see inVisit: all that is written in one is one step to undo. */
export const changeTag = (
  editor: Editor,
  id: string,
  to: Partial<Omit<TagAttrs, "id">>,
  visit?: number,
) => change(editor, id, to.sub === undefined ? to : { ...to, sub: subheading(to.sub) }, visit);

export const removeTag = (editor: Editor, id: string) => change(editor, id, null);
