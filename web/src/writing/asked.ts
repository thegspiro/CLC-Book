/**
 * Which mark or note the details are to show, where the cursor is at more than one: the one that
 * was made or pressed last, until the cursor moves.
 */

import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";

const key = new PluginKey<string | null>("asked");

export const askFor = (tr: Transaction, id: string) => tr.setMeta(key, id);
export function ask({ view }: Editor, id: string): void {
  view.dispatch(askFor(view.state.tr, id));
}
export const askedIn = (state: EditorState) => key.getState(state) ?? null;

export const Asked = Extension.create({
  name: "asked",
  addProseMirrorPlugins: () => [
    new Plugin<string | null>({
      key,
      state: {
        init: () => null,
        apply: (tr, before, { selection: was }, { selection: is }) => {
          const id = tr.getMeta(key) as string | undefined;
          if (id !== undefined) return id;
          return was.anchor === is.anchor && was.head === is.head ? before : null;
        },
      },
    }),
  ],
});
