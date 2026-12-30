/**
 * The private marks of a text: where they are, and what can be done with them. Like the server,
 * it takes all that has one id for one mark, however many places it stands on.
 */

import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Mark, Node } from "@tiptap/pm/model";
import { TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { askFor } from "./asked";
import { newId } from "./ids";
import { isKind, type PrivateKind } from "./kinds";
import { MARK_NOTE_LENGTH, noteOf } from "./notes";
import { allNotes, isNote } from "./notes/numbers";
import { positionOf } from "./reading";
import { tagSpots } from "./tags/reading";
import { inVisit } from "./visits";

/** What a mark stands on: words, a place with no words selected, or a whole section. */
type On = "words" | "place" | "section";

export interface MarkPlace {
  id: string;
  kind: PrivateKind;
  note: string;
  on: On;
  /** The marked words, the title of a section, or the words beside a place. */
  excerpt: string;
  /** The section or topic in which it begins. */
  heading_id: string | null;
}

/** A mark on a heading, as it is stored there. */
export interface SectionMark {
  id: string;
  kind: PrivateKind;
  note: string;
}

const EXCERPT_LENGTH = 80;

export const sectionMarks = (heading: Node) => heading.attrs.marks as SectionMark[];
const isStop = (node: Node | null | undefined): node is Node => node?.type.name === "stop";
export const kindOf = (mark: Mark): PrivateKind | null =>
  isKind(mark.type.name) ? mark.type.name : null;
const of = (node: Node | null | undefined, kind: PrivateKind) =>
  node?.marks.find((mark) => mark.type.name === kind);

/** Whether there is anything but stops and footnotes in it, and all of that has this mark. */
export function isWhole(line: Node, kind: PrivateKind): boolean {
  const words = line.children.filter((node) => !isStop(node) && !isNote(node));
  return words.length > 0 && words.every((node) => of(node, kind) !== undefined);
}

// --- reading

interface Found {
  id: string;
  kind: PrivateKind;
  note: string;
  on: On;
  words: string;
  /** For what has no words of its own. */
  around: string;
}

/** A paragraph or heading with marks in it. */
export interface MarkedLine {
  node: Node;
  /** From the start of the block at the top of the text that it is in, or is. */
  offset: number;
  marks: Found[];
}

const plain = (nodes: readonly Node[]) =>
  nodes.map((node) => (node.type.name === "hardBreak" ? " " : (node.text ?? ""))).join("");

function marksIn(line: Node): Found[] {
  const found = new Map<string, Found & { end: number }>();
  const add = (id: string, kind: PrivateKind, note: string, on: On, around: string) => {
    let one = found.get(id);
    if (one === undefined) found.set(id, (one = { id, kind, note, on, words: "", around, end: 0 }));
    return one;
  };
  if (line.type.name === "heading")
    for (const { id, kind, note } of sectionMarks(line))
      add(id, kind, note, "section", plain(line.children));
  line.children.forEach((node, index) => {
    const before = () => {
      const words = plain(line.children.slice(0, index));
      return words.trim() === "" ? plain(line.children) : words.slice(-EXCERPT_LENGTH);
    };
    if (isStop(node))
      add(node.attrs.id as string, "comeBack", node.attrs.note as string, "place", before());
    for (const mark of node.marks) {
      const kind = kindOf(mark);
      if (kind === null) continue;
      const own = add(mark.attrs.id as string, kind, mark.attrs.note as string, "words", "");
      if (node.isText) {
        own.words += `${own.words !== "" && own.end !== index ? " " : ""}${node.text ?? ""}`;
        own.end = index + 1;
      } else {
        own.around ||= before();
        if (isStop(node) && own.end === index) own.end += 1;
      }
    }
  });
  return [...found.values()];
}

// A block that was not changed stays the same object, so each is looked through once.
const known = new WeakMap<Node, MarkedLine[]>();

export function markedLines(block: Node): MarkedLine[] {
  const before = known.get(block);
  if (before !== undefined) return before;
  const lines: MarkedLine[] = [];
  const look = (node: Node, offset: number) => {
    if (!node.isTextblock) return true;
    const marks = marksIn(node);
    if (marks.length > 0) lines.push({ node, offset, marks });
    return false;
  };
  if (look(block, 0)) block.descendants((node, pos) => look(node, pos + 1));
  known.set(block, lines);
  return lines;
}

/** All marks, in the order in which they first stand in the text. */
export function marksOf(doc: Node): MarkPlace[] {
  const found = new Map<string, MarkPlace & { words: string }>();
  let heading_id: string | null = null;
  doc.forEach((block) => {
    if (block.type.name === "heading") heading_id = block.attrs.id as string;
    for (const { marks } of markedLines(block))
      for (const { id, kind, note, on, words, around } of marks) {
        let one = found.get(id);
        if (one === undefined)
          found.set(id, (one = { id, kind, note, on, excerpt: around, heading_id, words: "" }));
        if (words !== "" && one.words.length < EXCERPT_LENGTH)
          one.words += (one.words === "" ? "" : " ") + words;
      }
  });
  return [...found.values()].map(({ words, excerpt, ...one }) => ({
    ...one,
    excerpt: noteOf(words === "" ? excerpt : words, EXCERPT_LENGTH),
  }));
}

interface Spot {
  pos: number;
  node: Node;
  on: On;
}

/** Not a tag, which is no private mark, and may have the same id. */
const markOn = (node: Node, id: string) =>
  node.marks.find((mark) => kindOf(mark) !== null && mark.attrs.id === id);

/** Every node that a mark is on, or is. */
export function spotsOf(doc: Node, id: string): Spot[] {
  const found: Spot[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "heading" && sectionMarks(node).some((one) => one.id === id))
      found.push({ pos, node, on: "section" });
    if (isStop(node) && node.attrs.id === id) found.push({ pos, node, on: "place" });
    if (markOn(node, id) !== undefined) found.push({ pos, node, on: "words" });
  });
  return found;
}

/** Where the cursor goes to be at a mark or tag, or after a note, or null if it is not there. */
export function placeOf(doc: Node, id: string): number | null {
  const [first] = spotsOf(doc, id);
  if (first === undefined) {
    const note = allNotes(doc).find(({ node }) => node.attrs.id === id);
    if (note !== undefined) return note.pos + 1;
    // One in the words of a footnote is where that is.
    const [tag] = tagSpots(doc, id);
    return tag === undefined ? null : tag.isIn ? tag.pos + 1 : tag.pos;
  }
  return first.on === "words" ? first.pos : first.pos + 1;
}

// --- where the cursor is

/** What is selected, without spaces at its ends. Null if there are no words in it. */
export function selectedWords({
  doc,
  selection,
}: EditorState): { from: number; to: number } | null {
  let from = -1;
  let to = -1;
  doc.nodesBetween(selection.from, selection.to, (node, pos) => {
    if (!node.isText) return;
    const start = Math.max(0, selection.from - pos);
    const words = (node.text ?? "").slice(start, selection.to - pos);
    const first = words.search(/\S/u);
    if (first === -1) return;
    if (from === -1) from = pos + start + first;
    to = pos + start + words.trimEnd().length;
  });
  return from === -1 ? null : { from, to };
}

/** What a mark would go on now. */
type Target =
  { on: "words"; from: number; to: number } | { on: "section"; heading: Node } | { on: "place" };

function targetOf(state: EditorState): Target {
  const words = selectedWords(state);
  if (words !== null) return { on: "words", ...words };
  const { $head } = state.selection;
  const { parent } = $head;
  if (!parent.isTextblock) return { on: "place" };
  if (parent.type.name === "heading") return { on: "section", heading: parent };
  if (plain(parent.children).trim() === "") return { on: "place" };
  return { on: "words", from: $head.start(), to: $head.end() };
}

/** Whether there is something here that a mark of this kind can go on. */
export const canMark = (state: EditorState, kind: PrivateKind) =>
  kind === "comeBack" || targetOf(state).on !== "place";

/** The marks of this kind on both sides of the cursor. */
function besides(state: EditorState, kind: PrivateKind): string[] {
  const { nodeBefore, nodeAfter } = state.selection.$head;
  return [nodeBefore, nodeAfter].flatMap((node) => {
    const id = of(node, kind)?.attrs.id as string | undefined;
    const stop = kind === "comeBack" && isStop(node) ? [node.attrs.id as string] : [];
    return id === undefined ? stop : [id, ...stop];
  });
}

/** Whether all that is selected has this mark, or the cursor is at one. */
export function isMarked(state: EditorState, kind: PrivateKind): boolean {
  const target = targetOf(state);
  if (state.selection.empty || target.on === "place") {
    if (besides(state, kind).length > 0) return true;
    return target.on === "section" && sectionMarks(target.heading).some((one) => one.kind === kind);
  }
  if (target.on === "section") return false;
  let all = true;
  state.doc.nodesBetween(target.from, target.to, (node) => {
    if (node.isText && of(node, kind) === undefined) all = false;
  });
  return all;
}

// --- changing

/** A step of its own to undo, and not one with the typing around it. */
const send = (editor: Editor, tr: Transaction) => {
  editor.view.dispatch(closeHistory(tr));
  return true;
};

/**
 * Puts the mark on these words. Any of the same kind that they touch become one with it, with all
 * their notes. One whose note has no room left there stays by itself. `own` is a mark that was on
 * something else until now. Its id.
 */
export function markWords(
  tr: Transaction,
  kind: PrivateKind,
  from: number,
  to: number,
  own?: SectionMark,
): string | null {
  const { doc } = tr;
  const type = doc.type.schema.marks[kind];
  if (type === undefined) return null;
  const there = new Map<string, Mark>();
  doc.nodesBetween(from, to, (node) => {
    const mark = of(node, kind);
    if (mark !== undefined) there.set(mark.attrs.id as string, mark);
  });
  let note = own?.note ?? "";
  const joined = own === undefined ? [] : [own.id];
  const apart: { from: number; to: number; mark: Mark }[] = [];
  for (const [id, mark] of there) {
    const its = mark.attrs.note as string;
    const both = [note, its].filter((one) => one !== "").join("\n");
    if (both.length <= MARK_NOTE_LENGTH) {
      note = both;
      joined.push(id);
    } else
      for (const { pos, node } of spotsOf(doc, id))
        apart.push({ from: pos, to: pos + node.nodeSize, mark });
  }
  const made = type.create({ id: joined[0] ?? newId(), note });
  for (const id of joined)
    for (const { pos, node } of spotsOf(doc, id)) tr.addMark(pos, pos + node.nodeSize, made);
  tr.addMark(from, to, made);
  for (const one of apart) tr.addMark(one.from, one.to, one.mark);
  return made.attrs.id as string;
}

/**
 * The marks of a section that is only a paragraph now, here. They go on its words. One that has
 * no place there, as there are no words, or they have a mark of its kind and the two notes are too
 * long for one, becomes a place to come back to, so that its note is never lost.
 */
export function keepMarks(tr: Transaction, section: Node, pos: number): void {
  const from = pos + 1;
  const hasWords = plain(section.children).trim() !== "";
  const marks = sectionMarks(section);
  if (hasWords)
    for (const mark of marks) markWords(tr, mark.kind, from, from + section.content.size, mark);
  // After the others, so that these do not move the words from under them.
  keepNotes(tr, marks, from);
}

/**
 * For marks that may stand on nothing any more: each becomes a place to come back to, here, if it
 * is one already or has a note, which is never lost.
 */
export function keepNotes(tr: Transaction, marks: readonly SectionMark[], at: number): void {
  const { stop } = tr.doc.type.schema.nodes;
  const homeless = marks.filter(
    ({ kind, id, note }) =>
      (kind === "comeBack" || note !== "") && spotsOf(tr.doc, id).length === 0,
  );
  if (stop !== undefined)
    tr.insert(
      at,
      homeless.map(({ id, note }) => stop.create({ id, note })),
    );
}

/** Puts a mark on a whole section or topic, or takes it off. */
export function markSection(editor: Editor, heading_id: string, kind: PrivateKind): boolean {
  const { doc, tr } = editor.state;
  const at = positionOf(doc, heading_id);
  const heading = at === null ? null : doc.nodeAt(at);
  if (at === null || heading === null) return false;
  const own = sectionMarks(heading);
  const rest = own.filter((one) => one.kind !== kind);
  if (rest.length === own.length) {
    const id = newId();
    rest.push({ kind, id, note: "" });
    askFor(tr, id);
  }
  return send(editor, tr.setNodeAttribute(at, "marks", rest));
}

/** On what is selected, or else on the paragraph or section the cursor is in. Off, if it is on. */
export function toggleMark(editor: Editor, kind: PrivateKind): boolean {
  const { state } = editor;
  const target = targetOf(state);
  if (!canMark(state, kind)) return false;
  if (isMarked(state, kind)) {
    const { tr, selection, schema } = state;
    if (!selection.empty && target.on === "words")
      return send(editor, tr.removeMark(target.from, target.to, schema.marks[kind]));
    const ids = besides(state, kind);
    if (ids.length > 0) return ids.map((id) => removeMark(editor, id)).includes(true);
  }
  if (target.on === "section") return markSection(editor, target.heading.attrs.id as string, kind);
  if (target.on === "place") return stopHere(editor) !== null;
  const { tr } = state;
  const id = markWords(tr, kind, target.from, target.to);
  if (id !== null) askFor(tr, id);
  return send(editor, tr);
}

/** Come back at the cursor, with no words selected. Its id, also if there was one already. */
export function stopHere(editor: Editor): string | null {
  const { tr, selection, schema } = editor.state;
  const { stop, paragraph } = schema.nodes;
  if (stop === undefined || paragraph === undefined) return null;
  const { $to, empty } = selection;
  const there = empty ? [$to.nodeBefore, $to.nodeAfter].find(isStop) : undefined;
  if (there !== undefined) return there.attrs.id as string;
  const id = newId();
  const made = stop.create({ id, note: "" });
  if ($to.parent.isTextblock) tr.insert($to.pos, made);
  else tr.insert($to.pos, paragraph.create(null, made));
  const after = $to.pos + ($to.parent.isTextblock ? 1 : 2);
  tr.setSelection(TextSelection.create(tr.doc, after)).scrollIntoView();
  send(editor, askFor(tr, id));
  return id;
}

/** Writes the note of a mark, on all its places. For `visit` see setHeading. */
export function setNote(editor: Editor, id: string, words: string, visit?: number): boolean {
  const { doc, tr, schema } = editor.state;
  const note = noteOf(words, MARK_NOTE_LENGTH);
  const spots = spotsOf(doc, id);
  if (spots.length === 0) return false;
  for (const { pos, node, on } of spots) {
    if (on === "section") {
      const marks = sectionMarks(node).map((one) => (one.id === id ? { ...one, note } : one));
      tr.setNodeAttribute(pos, "marks", marks);
    } else if (on === "place") tr.setNodeAttribute(pos, "note", note);
    const mark = on === "words" ? markOn(node, id) : undefined;
    if (mark !== undefined)
      tr.addMark(pos, pos + node.nodeSize, schema.mark(mark.type, { id, note }));
  }
  inVisit(editor, tr, visit);
  editor.view.dispatch(tr);
  return true;
}

export function removeMark(editor: Editor, id: string): boolean {
  const { doc, tr } = editor.state;
  const spots = spotsOf(doc, id);
  if (spots.length === 0) return false;
  for (const { pos, node, on } of spots.toReversed()) {
    if (on === "section")
      tr.setNodeAttribute(
        pos,
        "marks",
        sectionMarks(node).filter((one) => one.id !== id),
      );
    else if (on === "place") tr.delete(pos, pos + 1);
    else tr.removeMark(pos, pos + node.nodeSize, markOn(node, id));
  }
  return send(editor, tr);
}
