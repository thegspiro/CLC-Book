/**
 * A footnote, and the mark for a source that is still needed, as they stand in a text. Each is one
 * sign among the letters, with all that belongs to it in its attributes: see shape.ts.
 */

import { Node } from "@tiptap/core";
import { isId, newId } from "../ids";
import { MARK_NOTE_LENGTH, NOTED, noteOf } from "../notes";
import { areParts, isFootnote, isText, type FootnoteAttrs, type NeededAttrs } from "./shape";

/**
 * What an empty sign has in it: no letter, and no width. With nothing there, the first letter after
 * it is there twice when a keyboard puts words together, as those on a screen do. It is in no
 * text, since the editor reads nothing out of a sign.
 */
const JOINER = "\u2060";

function sign(className: string): HTMLElement {
  const dom = document.createElement("span");
  dom.className = className;
  dom.append(JOINER);
  return dom;
}

const only = (isRight: (value: unknown) => boolean) => ({
  isRequired: true,
  rendered: false,
  validate: (value: unknown) => {
    if (!isRight(value)) throw new RangeError("That cannot be in a note");
  },
});

function footnoteIn(element: HTMLElement): FootnoteAttrs | false {
  try {
    const given = JSON.parse(element.getAttribute("data-footnote") ?? "") as unknown;
    return isFootnote(given, true) ? given : false;
  } catch {
    return false; // and what it says for other programs is taken as words
  }
}

/** In HTML, for this page and any other program. The number is put in where it is known. */
export const FOOTNOTE_TAG = "sup[data-footnote]";
/** The words of the notes below what was copied, for other programs only. */
export const LINES_TAG = "[data-note-line]";
export const NEEDED_TAG = "span[data-source-needed]";

/** The page counts them, so no number is stored. See numbers.ts and styles.css. */
export const Footnote = Node.create({
  name: "footnote",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({
    id: only(isId),
    unsure: only((value) => typeof value === "boolean"),
    // Also as on the clipboard. What is stored is checked before it is shown: see checkNotes.
    parts: only((value) => areParts(value, true)),
  }),
  parseHTML: () => [
    { tag: FOOTNOTE_TAG, getAttrs: footnoteIn },
    { tag: LINES_TAG, ignore: true, priority: 60 }, // before that of a paragraph
  ],
  renderHTML: ({ node }) => ["sup", { "data-footnote": JSON.stringify(node.attrs) }, "[?]"],
  renderText: () => "",
  addNodeView:
    () =>
    ({ node }) => ({
      dom: sign(node.attrs.unsure === true ? "note-number note-unsure" : "note-number"),
    }),
});

/** It holds the place of a footnote. Its note is private, as those of the marks are. */
export const SourceNeeded = Node.create({
  name: "sourceNeeded",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({
    id: only(isId),
    note: only((value) => value === NOTED || isText(value, MARK_NOTE_LENGTH)),
  }),
  parseHTML: () => [
    {
      tag: NEEDED_TAG,
      getAttrs: (element) => {
        const id = element.getAttribute("data-id");
        const note = element.hasAttribute("data-noted")
          ? NOTED
          : noteOf(element.getAttribute("data-note") ?? "", MARK_NOTE_LENGTH);
        return { id: isId(id) ? id : newId(), note };
      },
    },
  ],
  renderHTML: ({ node }) => {
    const { id, note } = node.attrs as NeededAttrs;
    const noted = note === NOTED ? { "data-noted": "" } : { "data-note": note };
    return ["span", { "data-source-needed": "", "data-id": id, ...(note === "" ? {} : noted) }];
  },
  renderText: () => "",
  addNodeView: () => () => ({ dom: sign("source-needed") }),
});
