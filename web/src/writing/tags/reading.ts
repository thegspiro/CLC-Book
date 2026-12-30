/** The tags of a text: where they are, and what they say. Like the server, it takes all that has
 * one id for one tag, however many places it stands on. */

import type { Fragment, Mark, Node, ResolvedPos } from "@tiptap/pm/model";
import type { Selection } from "@tiptap/pm/state";
import { noteOf } from "../notes";
import type { FootnoteAttrs } from "../notes/shape";
import { TAG, tagsInParts, tagsOn, type TagAttrs } from "./shape";

export interface TagPlace extends TagAttrs {
  /** The tagged words, or for what has none those beside it. */
  excerpt: string;
  /** What stands around them, to know the place by. */
  before: string;
  after: string;
  /** The section or topic in which it begins. */
  heading_id: string | null;
  /** The footnote in whose words it is. */
  note_id: string | null;
  /** On how many paragraphs it is. */
  blocks: number;
}

const EXCERPT_LENGTH = 80;
const AROUND_LENGTH = 40;

const isTag = (mark: Mark) => mark.type.name === TAG;
export const attrsOf = (mark: Mark) => mark.attrs as TagAttrs;
export const tagMarks = (node: Node | null) => (node === null ? [] : node.marks.filter(isTag));
export const partsOf = (node: Node) =>
  node.type.name === "footnote" ? (node.attrs as FootnoteAttrs).parts : [];

/** What each tag in a part of a text says, and on how much of that it is. */
export function tagsIn(content: Fragment): Map<string, { attrs: TagAttrs; size: number }> {
  const found = new Map<string, { attrs: TagAttrs; size: number }>();
  const add = (attrs: TagAttrs, size: number) => {
    const { size: more = 0 } = found.get(attrs.id) ?? {};
    found.set(attrs.id, { attrs, size: size + more });
  };
  content.descendants((node) => {
    for (const mark of tagMarks(node)) add(attrsOf(mark), node.nodeSize);
    for (const { attrs, text } of tagsInParts(partsOf(node))) add(attrs, text.length);
  });
  return found;
}

/** Those on both sides of the cursor, or on one. */
export function tagsAt({ $head }: Selection): string[] {
  const marks = [$head.nodeBefore, $head.nodeAfter].flatMap((node) => tagMarks(node));
  return [...new Set(marks.map((mark) => attrsOf(mark).id))];
}

/** The next words, or what else stands in a line, on that side, also in another paragraph. */
function next($pos: ResolvedPos, by: 1 | -1): Node | null {
  const node = by === 1 ? $pos.nodeAfter : $pos.nodeBefore;
  if (node?.isInline === true) return node;
  if (node !== null) {
    let last = null as Node | null;
    node.descendants((child) => {
      if (child.isInline && (last === null || by === -1)) last = child;
    });
    if (last !== null) return last;
  }
  const at = node === null ? null : $pos.pos + by * node.nodeSize;
  if (at !== null) return next($pos.doc.resolve(at), by);
  if ($pos.depth === 0) return null;
  return next($pos.doc.resolve(by === 1 ? $pos.after() : $pos.before()), by);
}

/** The tags that this place is inside of: those that it stands between two places of. */
export function tagsAround($pos: ResolvedPos): Mark[] {
  const before = tagMarks($pos.nodeBefore ?? next($pos, -1));
  if (before.length === 0) return [];
  const after = $pos.nodeAfter ?? next($pos, 1);
  return before.filter((mark) => after !== null && mark.isInSet(after.marks));
}

// --- all of them

interface Found {
  attrs: TagAttrs;
  words: string;
  before: string;
  after: string;
  note_id: string | null;
  /** The paragraphs before this one in the block at the top of the text that are not counted yet. */
  lines: number;
}

const plain = (nodes: readonly Node[]) =>
  nodes.map((node) => (node.type.name === "hardBreak" ? " " : (node.text ?? ""))).join("");

/** The end of what stands before, or the start of what comes after, in whole words. */
const endOf = (words: string) =>
  words.length <= AROUND_LENGTH ? words : words.slice(-AROUND_LENGTH).replace(/^\S*\s/u, "… ");
const startOf = (words: string) =>
  words.length <= AROUND_LENGTH ? words : words.slice(0, AROUND_LENGTH).replace(/\s\S*$/u, " …");

function gather(
  found: Map<string, Found>,
  row: { tags: readonly TagAttrs[]; text: string }[],
  note_id: string | null,
) {
  const here = new Map<string, number>();
  row.forEach(({ tags, text }, index) => {
    for (const attrs of tags) {
      const words = (from: number, to?: number) =>
        row
          .slice(from, to)
          .map((one) => one.text)
          .join("");
      let one = found.get(attrs.id);
      if (one === undefined) {
        one = { attrs, words: "", before: endOf(words(0, index)), after: "", note_id, lines: 0 };
        found.set(attrs.id, one);
      }
      const last = here.get(attrs.id);
      if (last === undefined) one.lines += 1;
      if (text !== "") {
        const isNext = last === index - 1;
        one.words += `${one.words !== "" && !isNext ? " " : ""}${text}`;
      }
      one.after = startOf(words(index + 1));
      here.set(attrs.id, index);
    }
  });
}

// A block that was not changed stays the same object, so each is looked through once.
const known = new WeakMap<Node, Found[]>();
function foundIn(block: Node): Found[] {
  const before = known.get(block);
  if (before !== undefined) return before;
  const found = new Map<string, Found>();
  const look = (node: Node) => {
    if (!node.isTextblock) return true;
    const row = node.children.map((child) => ({
      ...{ tags: tagMarks(child).map(attrsOf), text: plain([child]) },
    }));
    if (row.some(({ tags }) => tags.length > 0)) gather(found, row, null);
    for (const child of node.children) {
      const parts = partsOf(child);
      if (parts.length === 0) continue;
      const words = parts.flatMap((part) =>
        part.type === "words"
          ? part.content.map((one) => ({ tags: tagsOn(one), text: one.text }))
          : [{ tags: [], text: "" }],
      );
      if (words.some(({ tags }) => tags.length > 0)) gather(found, words, child.attrs.id as string);
    }
    return false;
  };
  if (look(block)) block.descendants(look);
  const all = [...found.values()];
  known.set(block, all);
  return all;
}

/** All tags, in the order in which they first stand in the text. */
export function tagsOf(doc: Node): TagPlace[] {
  const found = new Map<string, Found & { heading_id: string | null }>();
  let heading_id: string | null = null;
  doc.forEach((block) => {
    if (block.type.name === "heading") heading_id = block.attrs.id as string;
    for (const one of foundIn(block)) {
      const { attrs, words, after, lines } = one;
      const known = found.get(attrs.id);
      if (known === undefined) {
        found.set(attrs.id, { ...one, heading_id });
        continue;
      }
      if (words !== "" && known.words.length < EXCERPT_LENGTH)
        known.words += `${known.words === "" ? "" : " "}${words}`;
      known.lines += lines;
      known.after = after;
    }
  });
  return [...found.values()].map(({ attrs, words, before, after, note_id, lines, heading_id }) => ({
    ...{ ...attrs, before, after, note_id, heading_id, blocks: lines },
    excerpt: noteOf(words === "" ? before : words, EXCERPT_LENGTH),
  }));
}

/** Every node that a tag is on, or in whose words it is. */
export function tagSpots(doc: Node, id: string): { pos: number; node: Node; isIn: boolean }[] {
  const found: { pos: number; node: Node; isIn: boolean }[] = [];
  doc.descendants((node, pos) => {
    if (tagMarks(node).some((mark) => attrsOf(mark).id === id))
      found.push({ pos, node, isIn: false });
    if (tagsInParts(partsOf(node)).some(({ attrs }) => attrs.id === id))
      found.push({ pos, node, isIn: true });
  });
  return found;
}
