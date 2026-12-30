/** Accepting and rejecting: each call is one step to undo, for however many it is. */

import type { Editor } from "@tiptap/core";
import type { Mark, ResolvedPos } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { isWhole, keepNotes, kindOf, markWords, spotsOf } from "../marking";
import { send } from "../notes/commands";
import { cleanParts, type Part } from "../notes/shape";
import type { NoteRun } from "../notes/words";
import { wordsOf } from "../notes/words";
import { ownOn } from "../put";
import { partsOf } from "../tags/reading";
import { TAG } from "../tags/shape";
import { DECIDED, joined, SUGGESTION, suggestionOn, withSuggestion } from "./shape";
import { suggestionsIn, type Suggestion } from "./suggestion";

type How = "accept" | "reject";

/** The bold and italic of new words, by their names. */
const looksOf = ({ bold, italic }: NoteRun) => [
  ...(bold === true ? ["bold"] : []),
  ...(italic === true ? ["italic"] : []),
];

// --- what the new words have of those they replace

interface Kept<One> {
  own: One;
  from: number;
  to: number;
}

/**
 * On which of the new words each private mark and tag goes that is on what they replace. One that
 * is on all of that is on all of them. One that is only on some of it is on the same words again,
 * or on all if they are not there: it may have a note, which must not be lost.
 */
function kept<One>(
  going: readonly { text: string; own: readonly One[] }[],
  words: string,
  isSame: (one: One, other: One) => boolean,
): Kept<One>[] {
  const each: One[] = [];
  for (const { own } of going)
    for (const one of own) if (!each.some((other) => isSame(one, other))) each.push(one);
  const [from, to] = [words.length - words.trimStart().length, words.trimEnd().length];
  return each.map((own) => {
    const on = going.filter((one) => one.own.some((other) => isSame(own, other)));
    if (on.length === going.length || from >= to) return { own, from: 0, to: words.length };
    const same = on
      .map(({ text }) => text)
      .join("")
      .trim();
    const at = same === "" ? -1 : words.indexOf(same);
    return at === -1 ? { own, from, to } : { own, from: at, to: at + same.length };
  });
}

/**
 * What words have that come between others: what is on both sides, and what is on the word that
 * they are a part of.
 */
const between = <One>(
  [left, right]: [readonly One[], readonly One[]],
  { before, after }: Suggestion,
  isSame: (one: One, other: One) => boolean,
): One[] => {
  const isIn = (one: One, all: readonly One[]) => all.some((other) => isSame(one, other));
  return [
    ...left.filter((one) => before !== "" || isIn(one, right)),
    ...right.filter((one) => after !== "" && !(before !== "" && isIn(one, left))),
  ].filter((one, index, all) => all.findIndex((other) => isSame(one, other)) === index);
};

// --- in the text

const isMark = (one: Mark, other: Mark) => one.eq(other);

const privateOf = (marks: readonly Mark[]) =>
  marks.flatMap((mark) => {
    const kind = kindOf(mark);
    const { id, note } = mark.attrs as { id: string; note: string };
    return kind === null ? [] : [{ kind, id, note }];
  });

/** In a paragraph that is marked whole, new words are marked too. */
const ofAll = ($at: ResolvedPos) =>
  [...ownOn($at.nodeBefore), ...ownOn($at.nodeAfter)].filter((mark) => {
    const kind = kindOf(mark);
    return kind !== null && isWhole($at.parent, kind);
  });

/** Takes out what goes, and puts in the new words. Notes, stops, and all else between stay. */
function putIn(tr: Transaction, suggestion: Suggestion): void {
  const { words, place } = suggestion;
  const { doc } = tr;
  const { schema } = doc.type;
  const text = wordsOf(words);
  const at = place.start + place.at;
  const going = place.going.map(([from, to]) => [place.start + from, place.start + to] as const);
  const gone: { text: string; own: Mark[] }[] = [];
  for (const [from, to] of going)
    doc.nodesBetween(from, to, (node, pos) => {
      const own = (node.text ?? "").slice(Math.max(0, from - pos), to - pos);
      if (node.isText) gone.push({ text: own, own: ownOn(node) });
    });
  const $at = doc.resolve(at);
  const own: Kept<Mark>[] =
    gone.length > 0
      ? kept(gone, text, isMark)
      : [
          ...between([ownOn($at.nodeBefore), ownOn($at.nodeAfter)], suggestion, isMark),
          ...ofAll($at),
        ].map((own) => ({ own, from: 0, to: text.length }));

  // From the last to the first, so that none moves the others.
  const isAfter = ([from]: readonly [number, number]) => from >= at;
  for (const [from, to] of going.filter(isAfter).toReversed()) tr.delete(from, to);
  if (text !== "")
    tr.insert(
      at,
      words.map((run) =>
        schema.text(
          run.text,
          looksOf(run).map((name) => schema.mark(name)),
        ),
      ),
    );
  const earlier = going.filter((range) => !isAfter(range));
  for (const [from, to] of earlier.toReversed()) tr.delete(from, to);
  const start = earlier.reduce((sum, [from, to]) => sum - (to - from), at);
  /** Those that are one with another now, which has their notes. */
  const merged = new Set<string>();
  for (const { own: mark, from, to } of text === "" ? [] : own.toReversed()) {
    const kind = kindOf(mark);
    const range = [start + from, start + to] as const;
    const there: Mark[] = [];
    tr.doc.nodesBetween(...range, (node) => void there.push(...node.marks));
    const isTaken = there.some((other) => other.type === mark.type && !other.eq(mark));
    // Of two of one kind only one can be on them. It has the notes of both.
    if (kind !== null && isTaken) {
      const { id, note } = mark.attrs as { id: string; note: string };
      markWords(tr, kind, ...range, { id, kind, note });
      for (const { type, attrs } of there) {
        const other = attrs.id as string;
        if (type === mark.type && spotsOf(tr.doc, other).length === 0) merged.add(other);
      }
    } else tr.addMark(...range, mark);
  }
  // One may have been only on what went, or on words that have no room for its note.
  const single = privateOf(own.map((one) => one.own)).filter(({ id }) => !merged.has(id));
  keepNotes(tr, single, start + text.length);
}

/**
 * Takes out a paragraph in which nothing is left, and the list item, list, or quotation that had
 * nothing else in it. The last one of the text stays, to write in.
 */
function takeOutEmpty(tr: Transaction, start: number): void {
  const $start = tr.doc.resolve(start);
  const { parent } = $start;
  if (parent.type.name !== "paragraph" || parent.content.size > 0) return;
  let { depth } = $start;
  while (depth > 1 && $start.node(depth - 1).childCount === 1) depth -= 1;
  const index = $start.index(depth - 1);
  if (!$start.node(depth - 1).canReplace(index, index + 1)) return;
  const [from, to] = [$start.before(depth), $start.after(depth)];
  let others = 0;
  tr.doc.descendants((node, pos) => {
    if (node.isTextblock && (pos < from || pos >= to)) others += 1;
    return others === 0 && !node.isTextblock;
  });
  if (others === 0) return;
  tr.delete(from, to);
  // The item that it was in may have had an empty line before it.
  const around = tr.doc.resolve(from);
  if (around.depth > 0 && around.parent.childCount === 1) takeOutEmpty(tr, around.start() + 1);
}

// --- in the words of a footnote

type Words = Extract<Part, { type: "words" }>["content"];
type Word = Words[number];
type Tag = NonNullable<Word["marks"]>[number];
const tagsOf = (word: Word | undefined) => word?.marks?.filter(({ type }) => type === TAG) ?? [];
const isTag = (one: Tag, other: Tag) => JSON.stringify(one) === JSON.stringify(other);

function cut(words: Words, from: number, to = Infinity): Words {
  let at = 0;
  return words.flatMap((word) => {
    const text = word.text.slice(Math.max(0, from - at), Math.max(0, to - at));
    at += word.text.length;
    return text === "" ? [] : [{ ...word, text }];
  });
}

function decidedWords(content: Words, suggestion: Suggestion, how: How): Words {
  const { id, words, place } = suggestion;
  let all = content;
  if (how === "accept") {
    const [from, to] = place.going[0] ?? [place.at, place.at];
    const [before, gone, after] = [cut(all, 0, from), cut(all, from, to), cut(all, to)];
    const text = wordsOf(words);
    const own =
      gone.length > 0
        ? kept(
            gone.map((word) => ({ text: word.text, own: tagsOf(word) })),
            text,
            isTag,
          )
        : between([tagsOf(before.at(-1)), tagsOf(after[0])], suggestion, isTag).map((own) => ({
            ...{ own, from: 0, to: text.length },
          }));
    let coming: Words = words.map((run) => {
      const marks = looksOf(run).map((type) => ({ type }));
      return { type: "text", text: run.text, ...(marks.length > 0 ? { marks } : {}) };
    });
    for (const { own: tag, from, to } of own)
      coming = [
        ...cut(coming, 0, from),
        ...cut(coming, from, to).map((one) => ({ ...one, marks: [...(one.marks ?? []), tag] })),
        ...cut(coming, to),
      ];
    all = [...before, ...coming, ...after];
  }
  return joined(all.map((one) => (suggestionOn(one)?.id === id ? withSuggestion(one, null) : one)));
}

const isEmpty = (parts: readonly Part[]) =>
  parts.every(
    ({ type, ...rest }) =>
      type === "words" && wordsOf((rest as { content: Words }).content).trim() === "",
  );

/** Whether nothing would be left of its footnote, so that this goes with it. */
export function takesNote(editor: Editor, suggestion: Suggestion): boolean {
  const { note, place } = suggestion;
  const node = note === null ? null : editor.state.doc.nodeAt(place.start);
  return node !== null && isEmpty(decidedParts(partsOf(node), suggestion, "accept"));
}

const decidedParts = (parts: readonly Part[], suggestion: Suggestion, how: How): Part[] =>
  parts.map((part, index) =>
    index === suggestion.place.part && part.type === "words"
      ? { ...part, content: decidedWords(part.content, suggestion, how) }
      : part,
  );

// --- all of it

/** How many were decided. One for which its footnote has no room stays. */
function decide(editor: Editor, chosen: readonly Suggestion[], how: How): number {
  const { tr, schema } = editor.state;
  const type = schema.marks[SUGGESTION];
  if (!editor.isEditable || type === undefined) return 0;
  let count = 0;
  const notes = new Map<number, Suggestion[]>();
  for (const one of chosen)
    if (one.place.part !== null)
      notes.set(one.place.start, [...(notes.get(one.place.start) ?? []), one]);
  const emptied: number[] = [];
  for (const [pos, own] of notes) {
    const node = tr.doc.nodeAt(pos);
    if (node === null) continue;
    let parts: readonly Part[] = partsOf(node);
    for (const one of own.toReversed()) {
      const next = decidedParts(parts, one, how);
      if (!isEmpty(next) && cleanParts(next) === null) continue;
      parts = next;
      count += 1;
    }
    if (isEmpty(parts)) emptied.push(pos);
    else tr.setNodeAttribute(pos, "parts", cleanParts(parts));
  }
  for (const one of chosen.toReversed()) {
    const { start, part, on } = one.place;
    if (part !== null) continue;
    tr.removeMark(start + on[0], start + on[1], type);
    if (how === "accept") putIn(tr, one);
    takeOutEmpty(tr, start);
    count += 1;
  }
  // A footnote says something, or there is none.
  for (const pos of emptied) {
    const at = tr.mapping.map(pos);
    const own = privateOf(ownOn(tr.doc.nodeAt(at)));
    tr.delete(at, at + 1);
    keepNotes(tr, own, at);
    takeOutEmpty(tr, tr.doc.resolve(at).start());
  }
  if (count > 0) send(editor, tr.setMeta(DECIDED, true));
  return count;
}

const only = (editor: Editor, id: string) =>
  suggestionsIn(editor.state.doc).filter((one) => one.id === id);

/** False, and nothing is changed, if it is not there, or if its footnote has no room for it. */
export const accept = (editor: Editor, id: string) =>
  decide(editor, only(editor, id), "accept") > 0;
export const reject = (editor: Editor, id: string) =>
  decide(editor, only(editor, id), "reject") > 0;

/** How many it was. */
export const acceptAll = (editor: Editor) =>
  decide(editor, suggestionsIn(editor.state.doc), "accept");
export const rejectAll = (editor: Editor) =>
  decide(editor, suggestionsIn(editor.state.doc), "reject");
