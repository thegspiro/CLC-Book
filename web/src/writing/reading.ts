/** What a text says about itself: its words, its sections, and what stands where the cursor is. */

import type { Node } from "@tiptap/pm/model";
import type { Selection } from "@tiptap/pm/state";
import { noteAt } from "./notes/numbers";
import { tagsAt } from "./tags/reading";
import { nested } from "./tree";
import { PHOTO } from "./photos/shape";
import type { Heading, Status } from "./types";
import { wordsIn } from "./words";

/** The words of a paragraph or heading, without its marks and stops. */
const plainText = (block: Node, lineBreak: string) =>
  block.textBetween(0, block.content.size, "", (leaf) =>
    leaf.type.name === "hardBreak" ? lineBreak : "",
  );

interface Counted {
  words: number;
  comeBack: string[];
}
// A block that was not changed stays the same object, so each is counted once.
const counts = new WeakMap<Node, Counted>();

function countedIn(block: Node): Counted {
  const known = counts.get(block);
  if (known !== undefined) return known;
  const result: Counted = { words: 0, comeBack: [] };
  const look = (node: Node) => {
    if (node.isTextblock) result.words += wordsIn(plainText(node, "\n"));
    if (node.type.name === "stop") result.comeBack.push(node.attrs.id as string);
    if (node.type.name === "heading")
      for (const { kind, id } of node.attrs.marks as { kind: string; id: string }[])
        if (kind === "comeBack") result.comeBack.push(id);
    for (const mark of node.marks)
      if (mark.type.name === "comeBack") result.comeBack.push(mark.attrs.id as string);
  };
  look(block);
  block.descendants(look);
  counts.set(block, result);
  return result;
}

export function countWords(doc: Node): number {
  let words = 0;
  doc.forEach((block) => (words += countedIn(block).words));
  return words;
}

/** The sections with their topics, as the outline has them. */
export function headingsOf(doc: Node): Heading[] {
  const all: Heading[] = [];
  const seen = new Set<string>();
  doc.forEach((block) => {
    if (block.type.name === "heading") {
      const { id, level, status, note } = block.attrs;
      all.push({
        ...{ id: id as string, level: level as 1 | 2, status: status as Status },
        ...{ title: plainText(block, " "), note: note as string, topics: [] },
        ...{ words: 0, come_back: 0, photos: 0 },
      });
    }
    const { words, comeBack } = countedIn(block);
    const last = all.at(-1);
    if (last !== undefined) last.words += words;
    if (last !== undefined && block.type.name === PHOTO) last.photos += 1;
    // A mark counts where it starts.
    for (const id of comeBack) {
      if (!seen.has(id) && last !== undefined) last.come_back += 1;
      seen.add(id);
    }
  });
  return nested(all);
}

/** Where in the text the person is. */
export interface Place {
  /** The section or topic, or null before the first. */
  heading_id: string | null;
  /** The private marks there, by their ids. Those of a whole section are not among them. */
  marks: string[];
  /** The tags there, by their ids. */
  tags: string[];
  /** Whether it is in the title of that section. */
  in_title: boolean;
  /** The footnote, or the source that is needed, that it is right after. */
  note: string | null;
  /** The place of the photo that is selected, by its id. */
  photo: string | null;
}

export function placeAt(doc: Node, selection: Selection): Place {
  const { $head } = selection;
  let heading_id: string | null = null;
  for (let index = Math.min($head.index(0), doc.childCount - 1); index >= 0; index--) {
    const block = doc.child(index);
    if (block.type.name !== "heading") continue;
    heading_id = block.attrs.id as string;
    break;
  }
  // On either side of the cursor, so that it is at a mark as soon as it touches it.
  const marks = [$head.nodeBefore, $head.nodeAfter].flatMap((node) => {
    if (node === null) return [];
    const stop = node.type.name === "stop" ? [node.attrs.id as string] : [];
    const own = node.marks.filter((mark) => "note" in mark.attrs);
    return [...stop, ...own.map((mark) => mark.attrs.id as string)];
  });
  const in_title = $head.parent.type.name === "heading";
  const note = noteAt({ doc, selection })?.attrs.id ?? null;
  // Only a selected node has one.
  const { node } = selection as { node?: Node };
  const photo = node?.type.name === PHOTO ? (node.attrs.id as string) : null;
  return {
    ...{ heading_id, marks: [...new Set(marks)], tags: tagsAt(selection), in_title, note, photo },
  };
}

/** Where a section or topic begins, or null if it is not there. */
export function positionOf(doc: Node, heading_id: string): number | null {
  let found: number | null = null;
  doc.forEach((block, pos) => {
    if (block.type.name === "heading" && block.attrs.id === heading_id) found = pos;
  });
  return found;
}
