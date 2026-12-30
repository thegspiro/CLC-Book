import { Editor } from "@tiptap/core";
import { startBeside } from "./markLook";
import { copied, pasteSection } from "./moving";
import { checkNotes } from "./notes/shape";
import { cleanHtml, isOwn } from "./paste";
import { pasteBelow } from "./photos/commands";
import type { PhotoFacts } from "./photos/facts";
import { Photo } from "./photos/node";
import { hasPictures, tellOfPictures } from "./photos/outside";
import { extensions, schema } from "./schema";

interface Options {
  /** The editor puts the text into this. */
  element: HTMLElement;
  /** As the server has it. One that is not allowed throws, and is never put right in silence. */
  text: object;
  editable?: boolean;
  /** What the library says of its photos. */
  photos?: PhotoFacts | undefined;
  attributes?: Record<string, string>;
  /** Room to keep between the cursor and the edges of the window, for what covers them. */
  margin?: { top: number; bottom: number };
}

export function makeEditor(options: Options): Editor {
  const { element, text, editable = true, attributes = {}, margin, photos = null } = options;
  checkNotes(text);
  const doc = schema.nodeFromJSON(text);
  doc.check();
  const edges = {
    ...{ left: 0, right: 0, bottom: margin?.bottom ?? 0 },
    // Asked for each time, as it may change.
    get top() {
      return margin?.top ?? 0;
    },
  };
  const editor = new Editor({
    element,
    content: doc.toJSON() as object,
    extensions: extensions.map((one) =>
      one.name === Photo.name ? Photo.configure({ facts: photos }) : one,
    ),
    editable,
    enableContentCheck: true,
    // The site's policy blocks styles that a page makes for itself. They are in styles.css.
    injectCSS: false,
    enableInputRules: false,
    enablePasteRules: false,
    editorProps: {
      attributes: { role: "textbox", "aria-multiline": "true", ...attributes },
      transformPastedHTML: (html, view) => {
        if (isOwn(html)) return html;
        if (hasPictures(html)) tellOfPictures(view.dom);
        return cleanHtml(html);
      },
      transformCopied: (slice, { state }) => copied(slice, state.doc),
      handlePaste: ({ state, dispatch }, _, slice) => {
        const tr = pasteBelow(state, slice) ?? pasteSection(state, slice);
        if (tr !== null) dispatch(tr);
        return tr !== null;
      },
      scrollMargin: edges,
      scrollThreshold: edges,
    },
  });
  startBeside(editor);
  return editor;
}
