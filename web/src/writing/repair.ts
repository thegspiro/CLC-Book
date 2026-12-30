/** Puts right, in the same moment, what a change to the text made that a schema cannot forbid. */

import { Extension } from "@tiptap/core";
import { isHistoryTransaction } from "@tiptap/pm/history";
import { Fragment, type Node } from "@tiptap/pm/model";
import { Plugin, type EditorState, type Transaction } from "@tiptap/pm/state";
import { isId, newId } from "./ids";
import { headingsThatWent } from "./moving";
import { allNotes, ownIds } from "./notes/numbers";
import { suggestionIds } from "./suggestions/repair";
import { DECIDED } from "./suggestions/shape";
import { tagIds } from "./tags/repair";

export const MAX_LIST_DEPTH = 6;

const isList = (node: Node) => node.type.spec.group?.includes("list") === true;

/** How many lists stand in each other, at most. Of a whole text or a part of one. */
export function deepestList(node: Node): number {
  let deepest = 0;
  node.forEach((child) => {
    if (!child.isTextblock) deepest = Math.max(deepest, deepestList(child));
  });
  return deepest + (isList(node) ? 1 : 0);
}

/** Half of a character, or NUL. Neither can be stored. */
const isBroken = (text: string) => /[\p{Surrogate}\0]/u.test(text);

interface Own {
  id: string;
  kind: string;
  note: string;
}
/** The id, kind, and note of each private mark on a node, or of the stop that it is. */
function privateOn(node: Node): Own[] {
  const found = node.marks
    .filter((mark) => mark.type.spec.attrs !== undefined && "note" in mark.attrs)
    .map((mark) => ({
      id: mark.attrs.id as string,
      kind: mark.type.name,
      note: mark.attrs.note as string,
    }));
  if (node.type.name === "stop")
    found.push({ id: node.attrs.id as string, kind: "comeBack", note: node.attrs.note as string });
  if (node.type.name === "heading") found.push(...(node.attrs.marks as Own[]));
  return found;
}

interface Look {
  own: Own[];
  broken: boolean;
  deep: boolean;
}
// A block that was not changed stays the same object, so each is looked through once.
const looks = new WeakMap<Node, Look>();
function look(block: Node): Look {
  const known = looks.get(block);
  if (known !== undefined) return known;
  const result: Look = { own: privateOn(block), broken: false, deep: false };
  block.descendants((node) => {
    result.own.push(...privateOn(node));
    if (node.isText && isBroken(node.text ?? "")) result.broken = true;
    return true;
  });
  result.deep = deepestList(block) > MAX_LIST_DEPTH;
  looks.set(block, result);
  return result;
}

function headings(doc: Node): { id: unknown; pos: number }[] {
  const found: { id: unknown; pos: number }[] = [];
  doc.forEach((node, pos) => {
    if (node.type.name === "heading") found.push({ id: node.attrs.id, pos });
  });
  return found;
}

function photosIn(doc: Node): { node: Node; pos: number }[] {
  const found: { node: Node; pos: number }[] = [];
  doc.forEach((node, pos) => {
    if (node.type.name === "photo") found.push({ node, pos });
  });
  return found;
}

/** Of two headings with one id, the one that had it before keeps it. */
function headingIds(tr: Transaction, before: EditorState, done: readonly Transaction[]): void {
  const now = headings(tr.doc);
  const count = new Map<unknown, number>();
  for (const { id } of now) count.set(id, (count.get(id) ?? 0) + 1);
  if (now.every(({ id }) => isId(id) && count.get(id) === 1)) return;
  const keepers = new Map<unknown, number>();
  for (const { id, pos } of headings(before.doc)) {
    let at: number | null = pos;
    for (const { mapping } of done) {
      if (at === null) break;
      const mapped = mapping.mapResult(at, 1);
      at = mapped.deletedAfter ? null : mapped.pos;
    }
    if (at !== null && now.some((one) => one.pos === at && one.id === id)) keepers.set(id, at);
  }
  for (const { id, pos } of now) {
    if (isId(id) && (keepers.get(id) ?? pos) === pos) {
      keepers.set(id, pos);
      continue;
    }
    tr.setNodeAttribute(pos, "id", newId());
    // A private mark is on one heading only, so not on its copy too.
    if (isId(id)) tr.setNodeAttribute(pos, "marks", []);
  }
}

/** The same id must mean the same mark everywhere. What came later gets another one. */
function privateIds(tr: Transaction): void {
  const known = new Map<string, string>();
  const renamed = new Map<string, string>();
  const isWrong = ({ id, kind, note }: Own) => {
    const says = `${kind} ${note}`;
    if (!known.has(id)) known.set(id, says);
    return known.get(id) !== says;
  };
  const all: Own[] = [];
  tr.doc.forEach((block) => all.push(...look(block).own));
  if (!all.map(isWrong).includes(true)) return;
  const other = ({ id, kind, note }: Own) => {
    const key = `${id} ${kind} ${note}`;
    const made = renamed.get(key) ?? newId();
    renamed.set(key, made);
    return made;
  };
  tr.doc.descendants((node, pos) => {
    if (node.type.name === "heading") {
      const own = node.attrs.marks as Own[];
      if (own.some(isWrong))
        tr.setNodeAttribute(
          pos,
          "marks",
          own.map((one) => (isWrong(one) ? { ...one, id: other(one) } : one)),
        );
    }
    if (!node.isInline) return true;
    for (const one of privateOn(node)) {
      if (!isWrong(one)) continue;
      const mark = node.marks.find((has) => has.attrs.id === one.id && has.type.name === one.kind);
      if (mark === undefined) tr.setNodeAttribute(pos, "id", other(one));
      else {
        tr.removeMark(pos, pos + node.nodeSize, mark);
        tr.addMark(pos, pos + node.nodeSize, mark.type.create({ ...mark.attrs, id: other(one) }));
      }
    }
    return true;
  });
}

function brokenText(tr: Transaction): void {
  const found: { from: number; to: number }[] = [];
  tr.doc.descendants((node, pos) => {
    const text = node.text ?? "";
    if (!node.isText || !isBroken(text)) return true;
    let at = pos;
    for (const letter of text) {
      if (isBroken(letter)) found.push({ from: at, to: at + letter.length });
      at += letter.length;
    }
    return true;
  });
  for (const { from, to } of found.toReversed()) tr.delete(from, to);
}

/** Lists that stand too deep become paragraphs of the item they are in. No word goes. */
function deepLists(tr: Transaction): void {
  const found: { pos: number; node: Node }[] = [];
  const search = (parent: Node, start: number, depth: number) => {
    parent.forEach((node, offset) => {
      const pos = start + offset;
      if (node.isTextblock || node.isLeaf) return;
      const now = depth + (isList(node) ? 1 : 0);
      if (now > MAX_LIST_DEPTH) found.push({ pos, node });
      else search(node, pos + 1, now);
    });
  };
  search(tr.doc, 0, 0);
  for (const { pos, node } of found.toReversed()) {
    const paragraphs: Node[] = [];
    node.descendants((child) => {
      if (child.isTextblock) paragraphs.push(child);
      return !child.isTextblock;
    });
    tr.replaceWith(pos, pos + node.nodeSize, Fragment.from(paragraphs));
  }
}

export const Repair = Extension.create({
  name: "repair",
  // Tiptap makes plain an emptied text of which all was selected. After an undo that would be a
  // change that the history does not know of, and the next undo would go wrong.
  dispatchTransaction({ transaction, next }) {
    if (isHistoryTransaction(transaction)) transaction.setMeta("preventClearDocument", true);
    next(transaction);
  },
  addProseMirrorPlugins: () => [
    new Plugin({
      appendTransaction: (done, before, state) => {
        if (!done.some((one) => one.docChanged)) return null;
        const { tr } = state;
        const has = (what: "broken" | "deep") =>
          state.doc.children.some((block) => look(block)[what]);
        const isUndo = done.some(isHistoryTransaction);
        const isDecided = done.some((one) => one.getMeta(DECIDED) === true);
        if (!isUndo && !isDecided) headingsThatWent(tr, before, done);
        headingIds(tr, before, done);
        privateIds(tr);
        ownIds(allNotes, tr, before, done);
        ownIds(photosIn, tr, before, done);
        tagIds(tr);
        if (has("deep")) deepLists(tr);
        if (has("broken")) brokenText(tr);
        // What an undo brings back is as it was.
        if (!isUndo) suggestionIds(tr);
        return tr.docChanged ? tr : null;
      },
    }),
  ],
});
