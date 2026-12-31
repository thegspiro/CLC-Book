/** A photo as it stands in a text: a block of its own, at the top and nowhere else. */

import { Node } from "@tiptap/core";
import type { DOMOutputSpec } from "@tiptap/pm/model";
import type { PhotoFacts } from "./facts";
import { photoKeys } from "./keys";
import { PhotoView } from "./look";
import {
  captionRuns,
  isRight,
  PHOTO,
  PHOTO_TAG,
  photoIn,
  photoWords,
  type CaptionRun,
  type PhotoAttrs,
} from "./shape";

const only = (key: keyof PhotoAttrs) => ({
  isRequired: true,
  rendered: false,
  validate: (value: unknown) => {
    if (!isRight[key](value)) throw new RangeError("That cannot be in a photo");
  },
});

function shown({ text, bold, italic }: CaptionRun): DOMOutputSpec | string {
  const own: DOMOutputSpec | string = italic ? ["em", text] : text;
  return bold ? ["strong", own] : own;
}

export const Photo = Node.create<{
  /** What the library says of them. Without it a photo is only the words that stand in the text. */
  facts: PhotoFacts | null;
}>({
  name: PHOTO,
  priority: 250, // its keys come before those of the text
  group: "block",
  draggable: true,
  addOptions: () => ({ facts: null }),
  addAttributes: () => ({
    id: only("id"),
    photo_id: only("photo_id"),
    size: only("size"),
    caption: only("caption"),
  }),
  parseHTML: () => [{ tag: PHOTO_TAG, getAttrs: photoIn }],
  renderHTML: ({ node }) => {
    const attrs = node.attrs as PhotoAttrs;
    const words = captionRuns(attrs.caption ?? []).map(shown);
    return [
      "figure",
      { "data-photo": JSON.stringify(attrs) },
      ["figcaption", ...(words.length === 0 ? ["Photo"] : words)],
    ];
  },
  renderText: ({ node }) => photoWords(node.attrs),
  addNodeView() {
    const { facts } = this.options;
    return ({ node }) => new PhotoView(node, facts);
  },
  addProseMirrorPlugins: () => [photoKeys()],
});
