/** A photo as it stands in a text: a block of its own, at the top and nowhere else. */

import { Node } from "@tiptap/core";
import type { DOMOutputSpec } from "@tiptap/pm/model";
import {
  captionRuns,
  isRight,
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

export const Photo = Node.create({
  name: "photo",
  group: "block",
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
});
