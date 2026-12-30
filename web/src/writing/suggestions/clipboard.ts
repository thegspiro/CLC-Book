/** Suggestions that are cut or copied: they go along with their words, and are never copied. */

import { Fragment, Slice, type Node } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import { newId } from "../ids";
import { partsOf } from "../tags/reading";
import { hasSuggestions, SUGGESTION, withSuggestionsInParts, type SuggestionAttrs } from "./shape";
import { stretchesOf } from "./suggestion";

type Change = (suggestion: SuggestionAttrs) => SuggestionAttrs | null;

/** The same with other suggestions, or without those for which there is null, also in footnotes. */
function changed(slice: Slice, change: Change): Slice {
  const one = (node: Node): Node => {
    const marks = node.marks.flatMap((mark) => {
      if (mark.type.name !== SUGGESTION) return [mark];
      const own = change(mark.attrs as SuggestionAttrs);
      return own === null ? [] : [mark.type.create(own)];
    });
    const parts = partsOf(node);
    if (hasSuggestions(parts)) {
      const attrs = { ...node.attrs, parts: withSuggestionsInParts(parts, change) };
      return node.type.create(attrs, null, marks);
    }
    const own = node.mark(marks);
    return own.isText || own.isLeaf ? own : own.copy(all(own.content));
  };
  const all = (nodes: Fragment): Fragment => Fragment.from(nodes.content.map(one));
  // No node comes or goes, so the slice stays as open as it was.
  return new Slice(all(slice.content), slice.openStart, slice.openEnd);
}

export const withoutSuggestions = (slice: Slice) => changed(slice, () => null);

/** With another id for each that is in the text already, and not only in what is selected. */
export function renamedSuggestions(slice: Slice, { doc, selection }: EditorState): Slice {
  const there = new Set<string>();
  for (const { start, part, look } of stretchesOf(doc))
    for (const { attrs, on } of look.live) {
      const [from, to] = part === null ? [start + on[0], start + on[1]] : [start, start + 1];
      if (from < selection.from || to > selection.to) there.add(attrs.id);
    }
  const names = new Map<string, string>();
  return changed(slice, (own) => {
    if (!there.has(own.id)) return own;
    const id = names.get(own.id) ?? newId();
    names.set(own.id, id);
    return { ...own, id };
  });
}
