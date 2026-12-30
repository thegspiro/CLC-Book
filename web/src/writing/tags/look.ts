/** How the tag at the cursor looks on the page, and words that come to stand inside of one. */

import { isHistoryTransaction } from "@tiptap/pm/history";
import type { Mark } from "@tiptap/pm/model";
import { Plugin, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { attrsOf, tagMarks, tagsAt } from "./reading";

/** The places of the tags at the cursor, so that a long one can be told from one within it. */
function nowOf({ doc, selection }: EditorState): DecorationSet {
  const ids = tagsAt(selection);
  if (ids.length === 0) return DecorationSet.empty;
  const all: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (tagMarks(node).some((mark) => ids.includes(attrsOf(mark).id)))
      all.push(Decoration.inline(pos, pos + node.nodeSize, { class: "tag-now" }));
  });
  return DecorationSet.create(doc, all);
}

/**
 * What a keyboard puts right within a tagged word is in the tag, also when the cursor stands after
 * the word, where what is typed is not.
 */
function within(done: readonly Transaction[], { doc, tr }: EditorState): Transaction | null {
  for (const [index, { mapping }] of done.entries())
    mapping.maps.forEach((map, at) => {
      map.forEach((_from, _to, start, end) => {
        if (end === start) return;
        const rest = [mapping.slice(at + 1), ...done.slice(index + 1).map((one) => one.mapping)];
        const [from, to] = rest.reduce<[number, number]>(
          ([from, to], one) => [one.map(from, 1), one.map(to, -1)],
          [start, end],
        );
        if (to <= from || to > doc.content.size) return;
        const [$from, $to] = [doc.resolve(from), doc.resolve(to)];
        if (!$from.sameParent($to) || !$from.parent.isTextblock) return;
        const after = $to.nodeAfter;
        const around: Mark[] = tagMarks($from.nodeBefore).filter(
          (mark) => after !== null && mark.isInSet(after.marks),
        );
        for (const mark of around) tr.addMark(from, to, mark);
      });
    });
  return tr.docChanged ? tr : null;
}

export function tagLook(): Plugin {
  const plugin: Plugin<DecorationSet> = new Plugin<DecorationSet>({
    state: {
      init: (_, state) => nowOf(state),
      apply: (tr, before, _, state) => (tr.docChanged || tr.selectionSet ? nowOf(state) : before),
    },
    appendTransaction: (done, _, state) =>
      done.some((one) => one.docChanged) && !done.some(isHistoryTransaction)
        ? within(done, state)
        : null,
    props: { decorations: (state) => plugin.getState(state) },
  });
  return plugin;
}
