/** Puts right what a schema cannot forbid of tags: one id must say the same wherever it stands. */

import type { Node } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { newId } from "../ids";
import { attrsOf, partsOf, tagMarks } from "./reading";
import { KEPT, MAX_TAGS, tagsInParts, withTagsInParts, type TagAttrs } from "./shape";

interface Look {
  /** Those on the text, and for each footnote those in its words. */
  text: TagAttrs[];
  notes: { id: string; tags: TagAttrs[] }[];
  /** Whether there is one that can never be stored. */
  bad: boolean;
}
// A block that was not changed stays the same object, so each is looked through once.
const looks = new WeakMap<Node, Look>();
function look(block: Node): Look {
  const known = looks.get(block);
  if (known !== undefined) return known;
  const result: Look = { text: [], notes: [], bad: false };
  block.descendants((node) => {
    const tags = tagMarks(node).map(attrsOf);
    result.text.push(...tags);
    if (tags.length > MAX_TAGS) result.bad = true;
    const own = tagsInParts(partsOf(node)).map(({ attrs }) => attrs);
    if (own.length > 0) result.notes.push({ id: node.attrs.id as string, tags: own });
  });
  const isKept = ({ subject_id }: TagAttrs) => subject_id === KEPT;
  if (result.text.some(isKept) || result.notes.some(({ tags }) => tags.some(isKept)))
    result.bad = true;
  looks.set(block, result);
  return result;
}

/**
 * The first keeps the id, and one in the text before one in a footnote. A tag of which nothing is
 * known goes, and so does what is more than a text may have: no save may be refused for it.
 */
export function tagIds(tr: Transaction): void {
  const known = new Map<string, string>();
  const keyOf = ({ id, subject_id, sub, listed }: TagAttrs, where: string) =>
    JSON.stringify([id, subject_id, sub, listed, where]);
  const isWrong = (tag: TagAttrs, where: string) => {
    const key = keyOf(tag, where);
    if (!known.has(tag.id)) known.set(tag.id, key);
    return known.get(tag.id) !== key;
  };
  const blocks = tr.doc.children.map(look);
  let hasWrong = blocks.some(({ bad }) => bad);
  for (const { text } of blocks) for (const tag of text) if (isWrong(tag, "")) hasWrong = true;
  for (const { notes } of blocks)
    for (const { id, tags } of notes) for (const tag of tags) if (isWrong(tag, id)) hasWrong = true;
  if (!hasWrong) return;
  const renamed = new Map<string, string>();
  const righted =
    (where: string) =>
    (tag: TagAttrs, others: readonly TagAttrs[]): TagAttrs | null => {
      if (tag.subject_id === KEPT || others.indexOf(tag) >= MAX_TAGS) return null;
      if (!isWrong(tag, where)) return tag;
      const key = keyOf(tag, where);
      const id = renamed.get(key) ?? newId();
      renamed.set(key, id);
      return { ...tag, id };
    };
  tr.doc.descendants((node, pos) => {
    if (!node.isInline) return;
    const marks = tagMarks(node);
    const all = marks.map(attrsOf);
    const end = pos + node.nodeSize;
    for (const mark of marks) {
      const tag = attrsOf(mark);
      const right = righted("")(tag, all);
      if (right === tag) continue;
      tr.removeMark(pos, end, mark);
      if (right !== null) tr.addMark(pos, end, mark.type.create(right));
    }
    const parts = partsOf(node);
    const note = righted(node.attrs.id as string);
    const own = tagsInParts(parts).map(({ attrs }) => attrs);
    if (own.some((tag) => note(tag, [tag]) !== tag))
      tr.setNodeAttribute(pos, "parts", withTagsInParts(parts, note));
  });
}
