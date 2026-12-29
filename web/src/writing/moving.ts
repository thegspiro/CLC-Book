/**
 * A section that is taken along whole, by cut, copy, or drag, stays a section with its status and
 * note. A part of a title is only words, and brings no section with it.
 */

import { Fragment, Slice, type Node } from "@tiptap/pm/model";
import { NodeSelection, Selection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { canSplit } from "@tiptap/pm/transform";

const isHeading = (node: Node | null | undefined): node is Node => node?.type.name === "heading";

/** Without a last block in which nothing is selected, as when the selection ends at its start. */
function withoutEmptyEnd(content: Fragment, open: number): { content: Fragment; open: number } {
  const last = content.lastChild;
  if (last === null || open === 0) return { content, open };
  const rest = content.cut(0, content.size - last.nodeSize);
  if (last.isTextblock)
    return last.content.size > 0 ? { content, open } : { content: rest, open: 0 };
  const inner = withoutEmptyEnd(last.content, open - 1);
  if (inner.content.size === 0) return { content: rest, open: 0 };
  return { content: rest.addToEnd(last.copy(inner.content)), open: inner.open + 1 };
}

/**
 * How deep the end must stay open. A block that is cut off at its start may not hold what it must,
 * such as a list item that begins with the list in it, and the editor cannot close the end of such
 * a block when it is pasted: it fails, and nothing is pasted at all.
 */
function openAtEnd(content: Fragment, openStart: number, openEnd: number): number {
  let open = openEnd;
  let inside = content;
  for (let depth = 1; depth <= openStart && inside.childCount === 1; depth++) {
    const node = inside.child(0);
    if (!node.type.validContent(node.content)) open = Math.max(open, depth);
    inside = node.content;
  }
  return open;
}

/** What goes to the clipboard. One that begins with a whole section is closed at its start. */
export function copied(slice: Slice, doc: Node): Slice {
  const trimmed = withoutEmptyEnd(slice.content, slice.openEnd);
  if (trimmed.content.size === 0) return slice;
  const { content, open: openEnd } = trimmed;
  let { openStart } = slice;
  const isWhole = (node: Node) =>
    doc.children.some(
      (one) =>
        isHeading(one) && one.attrs.id === node.attrs.id && one.content.size === node.content.size,
    );
  const { paragraph } = doc.type.schema.nodes;
  const last = content.childCount - 1;
  const blocks = content.content.map((node, index) => {
    if (!isHeading(node)) return node;
    const isCut = (index === 0 && openStart > 0) || (index === last && openEnd > 0);
    if (!isCut || (isWhole(node) && !(last === 0 && openEnd > 0))) return node;
    return paragraph?.create(null, node.content) ?? node;
  });
  if (isHeading(blocks[0])) openStart = 0;
  const taken = Fragment.from(blocks);
  return new Slice(taken, openStart, openAtEnd(taken, openStart, openEnd));
}

export const SECTION_PASTED = "sectionPasted";

/**
 * Puts what begins with a whole section between the blocks, and divides the one the cursor is in
 * where it must. Null if this is something else, for the editor to put in as usual.
 */
export function pasteSection(state: EditorState, slice: Slice): Transaction | null {
  if (slice.openStart > 0 || !isHeading(slice.content.firstChild)) return null;
  const { tr } = state;
  const isOver = !state.selection.empty;
  if (isOver) tr.deleteSelection();
  const { $from } = tr.selection;
  const { depth, pos, parent } = $from;
  let from = pos;
  let to = pos;
  if (depth > 0 && !(tr.selection instanceof NodeSelection)) {
    const [before, after] = [$from.before(1), $from.after(1)];
    from = to = after;
    const isBlank = depth === 1 && parent.content.size === 0;
    if (isBlank && (isOver || !isHeading(parent))) from = before;
    else if (pos === before + depth) from = to = before;
    else if (pos !== after - depth) {
      const { type, attrs } = parent;
      // The second half of a title is a section of its own.
      const rest = isHeading(parent)
        ? [{ type, attrs: { ...attrs, id: null, note: "", marks: [] } }]
        : undefined;
      if (canSplit(tr.doc, pos, depth, rest)) {
        tr.split(pos, depth, rest);
        from = to = pos + depth;
      }
    }
  }
  tr.replaceWith(from, to, slice.content);
  tr.setSelection(Selection.near(tr.doc.resolve(from + slice.content.size), -1));
  tr.setStoredMarks(null).scrollIntoView();
  return tr.setMeta("paste", true).setMeta("uiEvent", "paste").setMeta(SECTION_PASTED, true);
}

/**
 * A heading whose title went, and more after it, went too. What is left of it is the line the
 * cursor is in.
 */
export function headingsThatWent(
  tr: Transaction,
  before: EditorState,
  done: readonly Transaction[],
): void {
  const { from, to, empty } = before.selection;
  const has = (key: string) => done.some((one) => one.getMeta(key) !== undefined);
  if (empty || has(SECTION_PASTED)) return;
  // Pasted words may be a title again, and those of a keyboard on the screen must not be touched.
  const onlyEmpty = has("paste") || has("composition");
  const isDrop = done.some((one) => one.getMeta("uiEvent") === "drop");
  const { paragraph } = tr.doc.type.schema.nodes;
  // The selection may end in the title of the next section. What is left of that stays one.
  const { $to } = before.selection;
  const next = $to.depth === 1 && to < $to.end() && isHeading($to.parent) ? $to.parent : null;
  const went = new Set<unknown>();
  before.doc.forEach((node, pos) => {
    if (!isHeading(node) || node.content.size === 0) return;
    if (from > pos + 1 || to <= pos + node.nodeSize) return;
    let at = pos + 1;
    let isGone = false;
    for (const { mapping } of done) {
      const result = mapping.mapResult(at, 1);
      isGone ||= result.deletedAfter;
      at = result.pos;
    }
    if (isGone) went.add(node.attrs.id);
  });
  if (went.size === 0) return;
  tr.doc.forEach((node, pos) => {
    if (!isHeading(node) || !went.has(node.attrs.id)) return;
    // What was dragged to another place is there, with its title.
    const isLeft = node.content.size === 0 || (!onlyEmpty && !isDrop);
    if (!isLeft) return;
    if (next !== null && node.content.size > 0) tr.setNodeMarkup(pos, null, next.attrs);
    else tr.setNodeMarkup(pos, paragraph);
  });
}
