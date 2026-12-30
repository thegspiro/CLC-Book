/** Where the footnotes of a text are, and which number each has. The numbers are never stored. */

import type { Node } from "@tiptap/pm/model";
import {
  NodeSelection,
  Plugin,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { newId } from "../ids";
import type { FootnoteAttrs, NeededAttrs } from "./shape";

export const isNote = (node: Node | null | undefined): boolean =>
  node?.type.name === "footnote" || node?.type.name === "sourceNeeded";

// A block that was not changed stays the same object, so each is looked through once.
const known = new WeakMap<Node, { node: Node; offset: number }[]>();
function notesIn(block: Node) {
  const before = known.get(block);
  if (before !== undefined) return before;
  const found: { node: Node; offset: number }[] = [];
  block.descendants((node, pos) => {
    if (isNote(node)) found.push({ node, offset: pos + 1 });
  });
  known.set(block, found);
  return found;
}

/** The footnotes and the sources that are needed, in the order of the text. */
export function allNotes(doc: Node): { node: Node; pos: number }[] {
  const all: { node: Node; pos: number }[] = [];
  doc.forEach((block, start) => {
    for (const { node, offset } of notesIn(block)) all.push({ node, pos: start + offset });
  });
  return all;
}

export function notesOf(doc: Node): { pos: number; number: number; attrs: FootnoteAttrs }[] {
  return allNotes(doc)
    .filter(({ node }) => node.type.name === "footnote")
    .map(({ node, pos }, index) => ({
      ...{ pos, number: index + 1 },
      attrs: node.attrs as FootnoteAttrs,
    }));
}

export type NoteAt =
  | { kind: "footnote"; pos: number; attrs: FootnoteAttrs }
  | { kind: "sourceNeeded"; pos: number; attrs: NeededAttrs };

/** The one that is selected, or that the cursor is right after. */
export function noteAt({ doc, selection }: Pick<EditorState, "doc" | "selection">): NoteAt | null {
  const { from, to, empty, $from } = selection;
  const isOne = empty || selection instanceof NodeSelection || selection instanceof TextSelection;
  if (!isOne || (!empty && to !== from + 1)) return null;
  const pos = empty ? from - 1 : from;
  const node = empty ? $from.nodeBefore : doc.nodeAt(pos);
  if (!node || !isNote(node)) return null;
  return { kind: node.type.name, pos, attrs: node.attrs } as NoteAt;
}

/** What a screen reader says of each, as it does not count them by itself. */
function named(doc: Node): DecorationSet {
  let number = 0;
  const all = allNotes(doc).map(({ node, pos }) => {
    const name = node.type.name === "footnote" ? `Footnote ${++number}` : "Source needed";
    const more = node.attrs.unsure === true ? ", not checked yet" : "";
    const label = { role: "img", "aria-label": `${name}${more}` };
    return Decoration.node(pos, pos + 1, { ...label, "data-note-id": node.attrs.id as string });
  });
  return DecorationSet.create(doc, all);
}

export function names(): Plugin {
  const plugin: Plugin<DecorationSet> = new Plugin<DecorationSet>({
    state: {
      init: (_, { doc }) => named(doc),
      apply: ({ docChanged, doc }, before) => (docChanged ? named(doc) : before),
    },
    props: {
      decorations: (state) => {
        const all = plugin.getState(state);
        const now = noteAt(state);
        if (now === null || all === undefined) return all;
        // The one that the details tell of.
        const { pos } = now;
        return all.add(state.doc, [Decoration.node(pos, pos + 1, { class: "note-current" })]);
      },
    },
  });
  return plugin;
}

type Found = { node: Node; pos: number }[];

/** Of two of these with one id, the one that had it before keeps it, and a copy gets its own. */
export function ownIds(
  allIn: (doc: Node) => Found,
  tr: Transaction,
  before: EditorState,
  done: readonly Transaction[],
): void {
  const all = allIn(tr.doc);
  const count = new Map<unknown, number>();
  for (const { node } of all) count.set(node.attrs.id, (count.get(node.attrs.id) ?? 0) + 1);
  if (count.size === all.length) return;
  const keepers = new Map<unknown, number>();
  for (const { node, pos } of allIn(before.doc)) {
    const { id } = node.attrs;
    if ((count.get(id) ?? 0) < 2 || keepers.has(id)) continue;
    let at: number | null = pos;
    for (const { mapping } of done) {
      if (at === null) break;
      const mapped = mapping.mapResult(at, 1);
      at = mapped.deletedAfter ? null : mapped.pos;
    }
    if (at !== null && all.some((one) => one.pos === at && one.node.attrs.id === id))
      keepers.set(id, at);
  }
  for (const { node, pos } of all) {
    const { id } = node.attrs;
    if ((keepers.get(id) ?? pos) === pos) keepers.set(id, pos);
    else tr.setNodeAttribute(pos, "id", newId());
  }
}
