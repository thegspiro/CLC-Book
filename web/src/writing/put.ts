/**
 * Which private marks and tags words have that are typed or pasted: beside marked words, inside of
 * them, or in their place. Both editors use it, that of the text and that of a footnote's words.
 */

import { isHistoryTransaction } from "@tiptap/pm/history";
import { Fragment, Slice, type Mark, type Node, type ResolvedPos } from "@tiptap/pm/model";
import { Plugin, type EditorState, type Transaction } from "@tiptap/pm/state";
import type { EditorProps, EditorView } from "@tiptap/pm/view";
import { kindOf } from "./marking";
import { DECIDED } from "./suggestions/shape";
import { tagMarks } from "./tags/reading";
import { MAX_TAGS, TAG } from "./tags/shape";

const isTag = (mark: Mark) => mark.type.name === TAG;
const isOwn = (mark: Mark) => isTag(mark) || kindOf(mark) !== null;
/** The private marks on it, and the tags. */
export const ownOn = (node: Node | null) => node?.marks.filter(isOwn) ?? [];

/** Whether words that are not from here to there have it too. */
function isElsewhere(doc: Node, mark: Mark, from: number, to: number): boolean {
  let found = false;
  doc.descendants((node, pos) => {
    if (found) return false;
    if (node.isText && mark.isInSet(node.marks)) found = pos < from || pos + node.nodeSize > to;
    return true;
  });
  return found;
}

/**
 * What the words have that come in the place of these: what was on all of them, spaces aside. A tag
 * only if some of its words are left, as one whose words are all gone is gone with them.
 */
export function keptOver(doc: Node, from: number, to: number): Mark[] {
  const words: Node[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText) return;
    const own = (node.text ?? "").slice(Math.max(0, from - pos), to - pos);
    if (own.trim() !== "") words.push(node);
  });
  return ownOn(words[0] ?? null).filter(
    (mark) =>
      words.every((node) => mark.isInSet(node.marks)) &&
      (!isTag(mark) || isElsewhere(doc, mark, from, to)),
  );
}

/** On a change with which the browser puts a word right, which it may have selected for that. */
const RIGHT = "putRight";

interface Change {
  /** What was taken out, in the text as it was before all of it. */
  from: number;
  to: number;
  /** Whether words or a note were put in there. */
  isPut: boolean;
}
function changesIn({ steps, docs, mapping, doc }: Transaction): Change[] {
  const all: Change[] = [];
  for (const [index, step] of steps.entries()) {
    const back = mapping.slice(0, index).invert();
    const after = docs[index + 1] ?? doc;
    step.getMap().forEach((oldFrom, oldTo, start, end) => {
      const put: Node[] = [];
      after.nodesBetween(start, end, (node) => {
        if (node.isInline) put.push(node);
      });
      const [from, to] = [back.map(oldFrom, -1), back.map(oldTo, 1)];
      all.push({ from, to, isPut: put.length > 0 });
    });
  }
  return all;
}

/** Whether something of what was selected was taken out. A note that is put after it takes none. */
export const isTakenOut = (tr: Transaction, { selection }: EditorState): boolean =>
  changesIn(tr).some(({ from, to }) => from < to && from < selection.to && to > selection.from);

/**
 * Whether words were put in the place of what was selected with the keys, and not by a paste. A
 * note that is put after them leaves them there. The browser may tell only of the letters that are
 * different, but whatever it tells of was typed over all that was selected.
 */
export function isTypedOver(tr: Transaction, before: EditorState, state: EditorState): boolean {
  const { from, to, empty } = before.selection;
  const { $head, empty: isCursor } = state.selection;
  const event = tr.getMeta("uiEvent") as string | undefined;
  if (empty || !isCursor || $head.pos <= from || !$head.parent.isTextblock) return false;
  if (tr.getMeta(RIGHT) === true) return false;
  if (["paste", "drop", "cut"].includes(event ?? "")) return false;
  return changesIn(tr).some(
    (put) =>
      put.isPut &&
      (event === "input" ? put.from >= from && put.to <= to : put.from <= from && put.to >= to),
  );
}

/** Takes from what was typed over other words what was only on some of those. */
function overSelected(before: EditorState, state: EditorState, tr: Transaction): void {
  const { from, to } = before.selection;
  const { $head } = state.selection;
  const start = Math.max(from, $head.start());
  if (start >= $head.pos) return;
  const kept = keptOver(before.doc, from, to);
  const were: Mark[] = [];
  before.doc.nodesBetween(from, to, (node) => {
    were.push(...ownOn(node));
  });
  for (const mark of were) if (!mark.isInSet(kept)) tr.removeMark(start, $head.pos, mark);
  for (const mark of kept) tr.addMark(start, $head.pos, mark);
}

/**
 * What comes to stand within a tagged word is in the tag, and so is what is put in the place of a
 * part of one, also when the cursor stands after the word, where what is typed is not. What a
 * browser or keyboard puts right keeps the tag, even if it is all of it, and private marks too.
 */
function within(
  done: readonly Transaction[],
  before: EditorState,
  { doc }: EditorState,
  tr: Transaction,
) {
  for (const [index, one] of done.entries()) {
    const { mapping, docs } = one;
    const isRight = one.getMeta(RIGHT) === true;
    const isPutRight = before.selection.empty || isRight;
    mapping.maps.forEach((map, at) => {
      map.forEach((oldFrom, oldTo, start, end) => {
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
        const all = tagMarks($from.nodeBefore).filter(
          (mark) => after !== null && mark.isInSet(after.marks),
        );
        const old = docs[at];
        if (oldTo > oldFrom && old?.resolve(oldFrom).parent.isTextblock === true) {
          const isInLine = old.resolve(oldFrom).sameParent(old.resolve(oldTo));
          if (isInLine) all.push(...putRight(old, oldFrom, oldTo, isPutRight));
        }
        if (isRight && old !== undefined) {
          const word = wordAt(old, oldFrom, oldTo);
          if (word !== null) all.push(...putRight(old, ...word, true));
        }
        doc.nodesBetween(from, to, (node, pos) => {
          if (!node.isInline) return;
          const more = all.filter((mark) => !mark.isInSet(node.marks));
          if (tagMarks(node).length + more.filter(isTag).length > MAX_TAGS) return;
          for (const mark of more)
            tr.addMark(Math.max(from, pos), Math.min(to, pos + node.nodeSize), mark);
        });
      });
    });
  }
}

/** All of the word that was put right, of which the browser tells only the letters that differ. */
function wordAt(doc: Node, from: number, to: number): [number, number] | null {
  const [$from, $to] = [doc.resolve(from), doc.resolve(to)];
  if (!$from.sameParent($to) || !$from.parent.isTextblock) return null;
  // Every other sign in the line has one place too.
  const line = $from.parent.textBetween(0, $from.parent.content.size, null, "\ufffc");
  const before = /[\p{L}\p{M}\p{N}'’]*$/u.exec(line.slice(0, $from.parentOffset))?.[0] ?? "";
  const after = /^[\p{L}\p{M}\p{N}'’]*/u.exec(line.slice($to.parentOffset))?.[0] ?? "";
  return [from - before.length, to + after.length];
}

function putRight(old: Node, from: number, to: number, isPutRight: boolean): Mark[] {
  if (!isPutRight) return keptOver(old, from, to).filter(isTag);
  const words: Node[] = [];
  old.nodesBetween(from, to, (node) => {
    if (node.isText) words.push(node);
  });
  return ownOn(words[0] ?? null).filter((mark) => words.every((node) => mark.isInSet(node.marks)));
}

/**
 * The editors in which the browser has said that it puts a word right, and has not done it yet.
 * What else is done there comes first with one of these signs that it is something else.
 */
const puttingRight = new WeakSet<EditorView>();
const other = (view: EditorView) => {
  puttingRight.delete(view);
  return false;
};

export const written = new Plugin({
  props: {
    handleDOMEvents: {
      ...{ keydown: other, mousedown: other, paste: other, drop: other, compositionstart: other },
      beforeinput: (view, { inputType }) => {
        if (inputType === "insertReplacementText") puttingRight.add(view);
        else puttingRight.delete(view);
        return false;
      },
    },
    handleTextInput: (view, _from, _to, _text, usual) => {
      if (!puttingRight.delete(view)) return false;
      view.dispatch(usual().setMeta(RIGHT, true));
      return true;
    },
  },
  appendTransaction: (done, before, state) => {
    if (!done.some((one) => one.docChanged) || done.some(isHistoryTransaction)) return null;
    if (done.some((one) => one.getMeta(DECIDED) === true)) return null;
    const { tr } = state;
    within(done, before, state, tr);
    const [first] = done;
    if (first !== undefined && isTypedOver(first, before, state)) overSelected(before, state, tr);
    return tr.docChanged ? tr : null;
  },
});

// --- plain words from the clipboard

/** What plain words have that are put here: as if they were typed, and never of a line beside. */
function marksHere({ doc, selection, storedMarks }: EditorState, $at: ResolvedPos, lines: number) {
  const { from, to, empty } = selection;
  const looks = $at.marks().filter((mark) => !isOwn(mark));
  // Dropped by another program, it is not where the cursor is.
  if ($at.pos === from && !empty) return [...looks, ...keptOver(doc, from, to)];
  if ($at.pos === from && lines === 1) return storedMarks ?? $at.marks();
  const inside = ownOn($at.nodeBefore).filter(
    (mark) => $at.nodeAfter !== null && mark.isInSet($at.nodeAfter.marks),
  );
  return [...looks, ...inside];
}

/**
 * For words with no look of their own. The editor would give them all that is on the letter
 * before the cursor. `isPlain` is asked about what is pasted right after it was read.
 */
export function plainPaste() {
  let wasRead = false;
  const props: Pick<EditorProps, "clipboardTextParser"> = {
    clipboardTextParser: (text, $context, _isPlain, { state }) => {
      wasRead = true;
      const lines = text.split(/(?:\r\n?|\n)+/);
      const { schema } = state;
      const marks = marksHere(state, $context, lines.length);
      const all = lines.map((line) =>
        schema.node(
          "paragraph",
          null,
          line === ""
            ? undefined
            : schema.text(
                line,
                marks.reduce<readonly Mark[]>((set, mark) => mark.addToSet(set), []),
              ),
        ),
      );
      return Slice.maxOpen(Fragment.from(all));
    },
  };
  return {
    props,
    isPlain: () => {
      const was = wasRead;
      wasRead = false;
      return was;
    },
  };
}
