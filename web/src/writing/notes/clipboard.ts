/**
 * Footnotes on the clipboard. Here a note is pasted whole, with all that is in it. Any other
 * program gets its number in brackets, and the notes below, each on a line of its own.
 */

import { Fragment, Slice, DOMSerializer, type Node } from "@tiptap/pm/model";
import { Plugin, type EditorState } from "@tiptap/pm/state";
import { newId } from "../ids";
import { photoWords } from "../photos/shape";
import { FOOTNOTE_TAG } from "./nodes";
import { isNote, notesOf } from "./numbers";
import type { FootnoteAttrs } from "./shape";
import { lineHtml, lineText, runsOf, type NoteRun } from "./words";

/** What was copied, and not cut, is other notes from then on, also in another chapter. */
export function withNewIds(slice: Slice): Slice {
  const renewed = (nodes: Fragment): Fragment =>
    Fragment.from(
      nodes.content.map((node) => {
        if (isNote(node)) return node.type.create({ ...node.attrs, id: newId() }, null, node.marks);
        return node.isText || node.isLeaf ? node : node.copy(renewed(node.content));
      }),
    );
  return new Slice(renewed(slice.content), slice.openStart, slice.openEnd);
}

/** Set by whoever has the sources and the formatter. */
export interface NoteStorage {
  runsOf: ((attrs: FootnoteAttrs) => readonly NoteRun[] | null) | null;
}

/** The footnotes in what is copied, with the numbers they have in the text. */
function numbered(content: Fragment, { doc, selection }: EditorState) {
  const found: { number: number; attrs: FootnoteAttrs }[] = [];
  let number = notesOf(doc).filter(({ pos }) => pos < selection.from).length;
  content.descendants((node: Node) => {
    if (node.type.name === "footnote")
      found.push({ number: ++number, attrs: node.attrs as FootnoteAttrs });
  });
  return found;
}

class Serializer extends DOMSerializer {
  /** Set when there is a page, and so before anything can be copied from it. */
  state: (() => EditorState) | null = null;

  constructor(
    base: DOMSerializer,
    private readonly runs: (attrs: FootnoteAttrs) => readonly NoteRun[],
  ) {
    super(base.nodes, base.marks);
  }

  // It calls itself for what is inside, and then has a `target`.
  override serializeFragment(
    content: Fragment,
    options?: { document?: Document },
    target?: HTMLElement | DocumentFragment,
  ) {
    const made = super.serializeFragment(content, options, target);
    const state = this.state?.();
    if (target !== undefined || state === undefined) return made;
    const notes = numbered(content, state);
    made.querySelectorAll(FOOTNOTE_TAG).forEach((sign, index) => {
      sign.textContent = `[${notes[index]?.number ?? "?"}]`;
    });
    const below = made.ownerDocument.createElement("template");
    below.innerHTML = notes.map(({ number, attrs }) => lineHtml(number, this.runs(attrs))).join("");
    made.append(below.content);
    return made;
  }
}

export function clipboard(base: DOMSerializer, storage: NoteStorage): Plugin {
  const runs = (attrs: FootnoteAttrs) => storage.runsOf?.(attrs) ?? runsOf(attrs.parts);
  const serializer = new Serializer(base, runs);
  return new Plugin({
    view: (view) => {
      serializer.state = () => view.state;
      return {};
    },
    props: {
      clipboardSerializer: serializer,
      // Without a footnote the editor does it as before.
      clipboardTextSerializer: ({ content }, { state }) => {
        const notes = numbered(content, state);
        if (notes.length === 0) return "";
        let at = 0;
        const words = content.textBetween(0, content.size, "\n\n", ({ type, attrs }) => {
          if (type.name === "photo") return photoWords(attrs);
          if (type.name === "footnote") return `[${notes[at++]?.number ?? "?"}]`;
          return type.name === "hardBreak" ? "\n" : "";
        });
        const lines = notes.map(({ number, attrs }) => lineText(number, runs(attrs)));
        return `${words}\n\n${lines.join("\n")}`;
      },
    },
  });
}
