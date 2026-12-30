/**
 * The words that a search has led to: shown in the text until the cursor moves or something is
 * written. They are not selected, as the next letter would then take their place.
 */

import { Extension } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/** A place as the server tells it. Without a block it is the title. */
export interface Passage {
  block: number | null;
  start: number;
  end: number;
  words: string;
}

const isWhole = (one: unknown): one is number => Number.isSafeInteger(one) && Number(one) >= 0;

/** From what the browser kept with the page, which can be of an earlier version of the site. */
export function passageOf(state: unknown): Passage | null {
  if (typeof state !== "object" || state === null || !("passage" in state)) return null;
  const { passage } = state;
  if (typeof passage !== "object" || passage === null) return null;
  const { block, start, end, words } = passage as Record<string, unknown>;
  if (block !== null && !isWhole(block)) return null;
  if (!isWhole(start) || !isWhole(end) || typeof words !== "string") return null;
  return { block, start, end, words };
}

interface Range {
  from: number;
  to: number;
}

/** The words as the server counts them: a line break is one, and what has no words is none. */
const lengthOf = (node: Node) =>
  node.isText ? (node.text ?? "").length : node.type.name === "hardBreak" ? 1 : 0;

/** Where that is in this text, or null if other words are there now. */
export function rangeOf(doc: Node, { block, start, end, words }: Passage): Range | null {
  if (block === null || start >= end) return null;
  const blocks: { node: Node; pos: number }[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock) blocks.push({ node, pos });
    return !node.isTextblock;
  });
  const own = blocks[block];
  if (own === undefined) return null;
  // The runs of the paragraph that have some of the words, with which part of each.
  const parts: (Range & { said: string })[] = [];
  let at = 0;
  own.node.forEach((child, offset) => {
    const next = at + lengthOf(child);
    if (next > at && next > start && at < end) {
      const [first, last] = [Math.max(start - at, 0), Math.min(end, next) - at];
      const inside = own.pos + 1 + offset;
      const said = child.isText ? (child.text ?? "").slice(first, last) : " ";
      parts.push({ from: inside + first, to: inside + last, said });
    }
    at = next;
  });
  const [head, tail] = [parts[0], parts.at(-1)];
  if (head === undefined || tail === undefined) return null;
  const isSame = parts.map(({ said }) => said).join("") === words;
  return isSame ? { from: head.from, to: tail.to } : null;
}

const key = new PluginKey<DecorationSet>("found");
export const showFound = (tr: Transaction, range: Range) => tr.setMeta(key, range);

export const FoundWords = Extension.create({
  name: "foundWords",
  addProseMirrorPlugins: () => [
    new Plugin<DecorationSet>({
      key,
      state: {
        init: () => DecorationSet.empty,
        apply: (tr, before, { selection: was }, { selection: is }) => {
          const range = tr.getMeta(key) as Range | undefined;
          if (range !== undefined)
            return DecorationSet.create(tr.doc, [
              Decoration.inline(range.from, range.to, { class: "found" }),
            ]);
          const isSame = !tr.docChanged && was.anchor === is.anchor && was.head === is.head;
          return isSame ? before : DecorationSet.empty;
        },
      },
      props: { decorations: (state) => key.getState(state) },
    }),
  ],
});
