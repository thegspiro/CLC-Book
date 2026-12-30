/** How the tag at the cursor looks on the page. */

import { Plugin, type EditorState } from "@tiptap/pm/state";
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

export function tagLook(): Plugin {
  const plugin: Plugin<DecorationSet> = new Plugin<DecorationSet>({
    state: {
      init: (_, state) => nowOf(state),
      apply: (tr, before, _, state) => (tr.docChanged || tr.selectionSet ? nowOf(state) : before),
    },
    props: { decorations: (state) => plugin.getState(state) },
  });
  return plugin;
}
