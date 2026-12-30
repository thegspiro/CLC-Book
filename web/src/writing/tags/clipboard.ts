/**
 * Tags that are cut or copied. Any program can read the clipboard, so there is only the id of each
 * in it. This browser keeps what it says: see taken.ts.
 */

import { Fragment, Slice, type Node } from "@tiptap/pm/model";
import { isApple } from "../../keyNames";
import type { EditorProps } from "@tiptap/pm/view";
import { newId } from "../ids";
import { plainPaste } from "../put";
import { renamedSuggestions, withoutSuggestions } from "../suggestions/clipboard";
import { tagTaken, take } from "../taken";
import { attrsOf, partsOf, tagsIn } from "./reading";
import { KEPT, tagsInParts, withTagsInParts, type TagAttrs } from "./shape";

type Change = (tag: TagAttrs) => TagAttrs | null;

/** The same with other tags, or without those for which there is null, also in footnotes. */
function changed(slice: Slice, change: Change): Slice {
  const one = (node: Node): Node => {
    const marks = node.marks.flatMap((mark) => {
      if (mark.type.name !== "tag") return [mark];
      const tag = change(attrsOf(mark));
      return tag === null ? [] : [mark.type.create(tag)];
    });
    const parts = partsOf(node);
    if (tagsInParts(parts).length > 0) {
      const attrs = { ...node.attrs, parts: withTagsInParts(parts, change) };
      return node.type.create(attrs, null, marks);
    }
    const own = node.mark(marks);
    return own.isText || own.isLeaf ? own : own.copy(all(own.content));
  };
  const all = (nodes: Fragment): Fragment => Fragment.from(nodes.content.map(one));
  // No node comes or goes, so the slice stays as open as it was.
  return new Slice(all(slice.content), slice.openStart, slice.openEnd);
}

/** With another id for each, or only for those that are `taken`. What had one id still has one. */
export function renamedTags(slice: Slice, isTaken: (id: string) => boolean = () => true): Slice {
  const names = new Map<string, string>();
  return changed(slice, (tag) => {
    if (!isTaken(tag.id)) return tag;
    const id = names.get(tag.id) ?? newId();
    names.set(tag.id, id);
    return { ...tag, id };
  });
}

/** For the clipboard: only that there is a tag. */
export const onlyIds = (slice: Slice) =>
  changed(slice, ({ id }) => ({ id, subject_id: KEPT, sub: "", listed: true }));

/** What the tags in it say, by their ids, as it is kept here. */
export const saidByTags = (slice: Slice): Record<string, TagAttrs> =>
  Object.fromEntries([...tagsIn(slice.content)].map(([id, { attrs }]) => [id, attrs]));

/**
 * With all that the tags say again, as they are in the text by now or else as they were taken.
 * One of which nothing is known goes, and `onMissing` tells of it.
 */
export function withTagsAgain(
  slice: Slice,
  there: ReadonlyMap<string, { attrs: TagAttrs }>,
  onMissing: () => void,
): Slice {
  return changed(slice, ({ id }) => {
    const tag = there.get(id)?.attrs ?? tagTaken(id);
    if (tag === undefined) onMissing();
    return tag === undefined ? null : { ...tag, id };
  });
}

/** For the words of a footnote. Whether an id is in the text too, the text itself sees to. */
export function inWords(): EditorProps {
  const plain = plainPaste();
  let isCopy = true;
  const will = (copies: boolean) => () => {
    isCopy = copies;
    return false;
  };
  return {
    ...plain.props,
    handleDOMEvents: {
      copy: will(true),
      cut: will(false),
      dragstart: will(false),
      drop: (_, event) => {
        isCopy = isApple ? event.altKey : event.ctrlKey;
        return false;
      },
    },
    transformCopied: (slice) => {
      const sizes = [...tagsIn(slice.content)].map(([id, { size }]) => [id, size] as const);
      const cut = Object.fromEntries(sizes);
      if (sizes.length > 0) take({ notes: {}, tags: saidByTags(slice), cut, pasted: {} });
      return onlyIds(isCopy ? withoutSuggestions(slice) : slice);
    },
    transformPasted: (slice, { state, dragging }) => {
      if (plain.isPlain()) return slice;
      const there = tagsIn(state.doc.content);
      // Dropped, it is still at its old place too, until the next moment.
      const moved = isCopy ? withoutSuggestions(slice) : slice;
      const own = dragging === null ? renamedSuggestions(slice, state) : moved;
      return renamedTags(
        withTagsAgain(own, there, () => undefined),
        (id) => there.has(id),
      );
    },
  };
}
