/** What the outline looks like, and what a change makes of it. Nothing here asks the server. */

import type { Heading, Item, OutlineData, Part, Piece, Shelf, Status, Target } from "./types";

type Entry = Part | Piece;

/** One line of the outline. */
export interface Row {
  key: string;
  item: Item;
  type: "part" | "piece" | "section" | "topic";
  depth: number;
  title: string;
  number: number | null;
  status: Status;
  note: string;
  words: number;
  /** Places to come back to that no other visible row counts too. */
  comeBack: number;
  shelf: Shelf;
  partId: number | null;
  /** How many sections it can hide, and whether it does. */
  sections: number;
  folded: boolean;
  /** The last visible row of all that belongs to it. */
  last: string;
}

export const shelves: readonly Shelf[] = ["front", "body", "back", "loose", "aside"];

export const keyOf = (item: Item) =>
  item.heading_id === undefined ? `${item.piece_id}` : `${item.piece_id}.${item.heading_id}`;
export const itemOf = (key: string): Item => {
  const [piece, heading] = key.split(".");
  return { piece_id: Number(piece), ...(heading === undefined ? {} : { heading_id: heading }) };
};

/** Where a piece is written in, at that section. */
export const addressOf = (item: Item) =>
  `/write/${item.piece_id}${item.heading_id === undefined ? "" : `#${item.heading_id}`}`;

const total = <T>(all: T[], of: (one: T) => number) => all.reduce((sum, one) => sum + of(one), 0);
const words = (one: { words: number }) => one.words;
const comeBack = (one: { come_back: number }) => one.come_back;
const photos = (one: { photos: number }) => one.photos;

export const isPart = (entry: Entry): entry is Part => entry.kind === "part";

/** Every heading in order, each with only its own words. */
export function flat(piece: Piece): Heading[] {
  return piece.sections.flatMap((section) => [
    {
      ...section,
      topics: [],
      words: section.words - total(section.topics, words),
      come_back: section.come_back - total(section.topics, comeBack),
      photos: section.photos - total(section.topics, photos),
    },
    ...section.topics,
  ]);
}

/** Topics in the sections they follow. */
export function nested(headings: Heading[]): Heading[] {
  const result: Heading[] = [];
  let section: Heading | undefined;
  for (const heading of headings) {
    if (heading.level === 2 && section !== undefined) {
      section.topics.push(heading);
      section.words += heading.words;
      section.come_back += heading.come_back;
      section.photos += heading.photos;
      continue;
    }
    const own = { ...heading, topics: [] };
    result.push(own);
    if (heading.level === 1) section = own;
  }
  return result;
}

function withHeadings(piece: Piece, headings: Heading[]): Piece {
  return {
    ...piece,
    sections: nested(headings),
    words: piece.words - total(piece.sections, words) + total(headings, words),
    come_back: piece.come_back - total(piece.sections, comeBack) + total(headings, comeBack),
    photos: piece.photos - total(piece.sections, photos) + total(headings, photos),
  };
}

// --- finding

interface Found {
  entry: Entry;
  shelf: Shelf;
  partId: number | null;
}

export function everyPiece(outline: OutlineData): (Found & { entry: Piece })[] {
  return shelves.flatMap((shelf) =>
    outline[shelf].flatMap((entry): (Found & { entry: Piece })[] =>
      isPart(entry)
        ? entry.chapters.map((chapter) => ({ entry: chapter, shelf, partId: entry.id }))
        : [{ entry, shelf, partId: null }],
    ),
  );
}

export function findPiece(outline: OutlineData, id: number): Found | null {
  const part = outline.body.find((entry) => isPart(entry) && entry.id === id);
  if (part !== undefined) return { entry: part, shelf: "body", partId: null };
  return everyPiece(outline).find((found) => found.entry.id === id) ?? null;
}

export function findHeading(outline: OutlineData, item: Item): Heading | undefined {
  const piece = findPiece(outline, item.piece_id)?.entry;
  if (piece === undefined || isPart(piece)) return undefined;
  return flat(piece).find((heading) => heading.id === item.heading_id);
}

/** One list of the outline. Parts and chapters without one share a list. */
export function listOf(outline: OutlineData, shelf: Shelf, partId: number | null): Entry[] {
  if (partId === null) return outline[shelf];
  const part = outline.body.find((entry) => entry.id === partId);
  return part !== undefined && isPart(part) ? part.chapters : [];
}

// --- changing

/** The numbers and sums, after something else has changed. */
function settled(outline: OutlineData): OutlineData {
  let number = 0;
  const numbered = (piece: Piece): Piece => ({ ...piece, kind: "chapter", number: ++number });
  const body = outline.body.map((entry) => {
    if (!isPart(entry)) return numbered(entry);
    const chapters = entry.chapters.map(numbered);
    return {
      ...entry,
      chapters,
      words: total(chapters, words),
      come_back: total(chapters, comeBack),
    };
  });
  return {
    ...outline,
    body,
    totals: { words: total(body, words), chapters: number, come_back: total(body, comeBack) },
  };
}

function mapEntries(outline: OutlineData, change: (entry: Entry) => Entry | null): OutlineData {
  const pieces = (list: Piece[]) =>
    list.map(change).filter((entry): entry is Piece => entry !== null);
  const body = outline.body.flatMap((entry) => {
    const changed = change(entry);
    if (changed === null) return [];
    return [isPart(changed) ? { ...changed, chapters: pieces(changed.chapters) } : changed];
  });
  return settled({
    ...outline,
    front: pieces(outline.front),
    body,
    back: pieces(outline.back),
    loose: pieces(outline.loose),
    aside: pieces(outline.aside),
  });
}

/** Another title, status, or note. */
export function changed(
  outline: OutlineData,
  item: Item,
  change: { title?: string; status?: Status; note?: string },
): OutlineData {
  return mapEntries(outline, (entry) => {
    if (entry.id !== item.piece_id) return entry;
    if (item.heading_id === undefined) return { ...entry, ...change };
    if (isPart(entry)) return entry;
    return withHeadings(
      entry,
      flat(entry).map((heading) =>
        heading.id === item.heading_id ? { ...heading, ...change } : heading,
      ),
    );
  });
}

/** How many headings go along with this one: itself, and the topics of a section. */
function blockLength(headings: Heading[], index: number): number {
  if (headings[index]?.level !== 1) return 1;
  const next = headings.findIndex((heading, at) => at > index && heading.level === 1);
  return (next === -1 ? headings.length : next) - index;
}

/**
 * Where a heading of this level would land, or null where it would change what is around it: a
 * section before a topic would take that topic, and a topic needs a section, or other topics.
 */
function spot(headings: Heading[], level: 1 | 2, before: string | undefined): number | null {
  const index =
    before === undefined ? headings.length : headings.findIndex((heading) => heading.id === before);
  if (index === -1) return null;
  const beforeTopic = headings[index]?.level === 2;
  if (level === 1 ? beforeTopic : index === 0 && !beforeTopic) return null;
  return index;
}

/** The outline without it: without its topics too, but a part leaves its chapters. */
export function without(outline: OutlineData, item: Item): OutlineData {
  const { piece_id, heading_id } = item;
  if (heading_id !== undefined)
    return mapEntries(outline, (entry) => {
      if (entry.id !== piece_id || isPart(entry)) return entry;
      const headings = flat(entry);
      const index = headings.findIndex((heading) => heading.id === heading_id);
      if (index !== -1) headings.splice(index, blockLength(headings, index));
      return withHeadings(entry, headings);
    });
  const at = outline.body.findIndex((entry) => entry.id === piece_id);
  const part = outline.body[at];
  if (part !== undefined && isPart(part))
    return settled({ ...outline, body: outline.body.toSpliced(at, 1, ...part.chapters) });
  return mapEntries(outline, (entry) => (entry.id === piece_id ? null : entry));
}

/** In the trash. The section that becomes a piece of its own there gets its row from the server. */
export function trashed(outline: OutlineData, item: Item, now: Date): OutlineData {
  const found = findPiece(outline, item.piece_id);
  const rest = without(outline, item);
  if (found === null || item.heading_id !== undefined) return rest;
  const { entry, shelf, partId } = found;
  const part = partId === null ? undefined : findPiece(outline, partId)?.entry;
  const removed = new Date(now);
  removed.setUTCDate(removed.getUTCDate() + 30);
  const row = {
    ...(isPart(entry)
      ? { ...entry, revision: 0, updated_at: now.toISOString(), sections: [], words: 0, photos: 0 }
      : entry),
    number: null,
    trashed_at: now.toISOString(),
    removed_at: removed.toISOString(),
    came_from: { piece_id: null, place: shelf, part_id: partId, title: part?.title ?? null },
  };
  return { ...rest, trash: [row, ...outline.trash] };
}

function moveHeading(
  outline: OutlineData,
  item: Item,
  to: { piece_id: number; before?: string },
): OutlineData | null {
  const source = findPiece(outline, item.piece_id)?.entry;
  const target = findPiece(outline, to.piece_id)?.entry;
  if (source === undefined || target === undefined || isPart(source) || isPart(target)) return null;
  const rest = flat(source);
  const from = rest.findIndex((heading) => heading.id === item.heading_id);
  const moving = rest[from];
  if (moving === undefined) return null;
  if (source === target && to.before === moving.id) return outline;
  const block = rest.splice(from, blockLength(rest, from));
  const onto = source === target ? rest : flat(target);
  const index = spot(onto, moving.level, to.before);
  if (index === null) return null;
  if (source === target && index === from) return outline;
  onto.splice(index, 0, ...block);
  return mapEntries(outline, (entry) => {
    if (entry === target) return withHeadings(target, onto);
    return entry === source ? withHeadings(source, rest) : entry;
  });
}

function movePiece(
  outline: OutlineData,
  id: number,
  shelf: Shelf,
  partId: number | null,
  before: number | undefined,
): OutlineData | null {
  const found = findPiece(outline, id);
  if (found === null) return null;
  const { entry } = found;
  if (isPart(entry) && (shelf !== "body" || partId !== null)) return null;
  if (partId !== null && !outline.body.some((other) => other.id === partId && isPart(other)))
    return null;
  const same = found.shelf === shelf && found.partId === partId;
  if (before === id) return same ? outline : null;
  const cleared = isPart(entry)
    ? { ...outline, body: outline.body.filter((other) => other !== entry) }
    : without(outline, { piece_id: id });
  const list = listOf(cleared, shelf, partId);
  const index = before === undefined ? list.length : list.findIndex((other) => other.id === before);
  if (index === -1) return null;
  if (same && index === listOf(outline, shelf, partId).indexOf(entry)) return outline;
  const moving: Entry = isPart(entry) ? entry : { ...entry, kind: "page", number: null };
  const placed = list.toSpliced(index, 0, moving);
  if (partId === null) return settled({ ...cleared, [shelf]: placed });
  return settled({
    ...cleared,
    body: cleared.body.map((other) =>
      other.id === partId && isPart(other) ? { ...other, chapters: placed as Piece[] } : other,
    ),
  });
}

/** Whether the move turns a section into a piece or a piece into a section. */
export const changesKind = (item: Item, to: Target) =>
  (item.heading_id === undefined) === "piece_id" in to;

/**
 * The outline after a move, the same object if that changes nothing, or null if it cannot be.
 * Where the move changes the kind, the row is left out, since the server has yet to name it.
 */
export function moved(outline: OutlineData, item: Item, to: Target): OutlineData | null {
  if ("piece_id" in to) {
    if (item.heading_id !== undefined) return moveHeading(outline, item, to);
    const target = findPiece(outline, to.piece_id)?.entry;
    const moving = findPiece(outline, item.piece_id)?.entry;
    if (target === undefined || moving === undefined || isPart(target) || isPart(moving))
      return null;
    if (target === moving || spot(flat(target), 1, to.before) === null) return null;
    return without(outline, item);
  }
  const shelf = "place" in to ? to.place : "body";
  const partId = "part_id" in to ? to.part_id : null;
  if (item.heading_id === undefined)
    return movePiece(outline, item.piece_id, shelf, partId, to.before);
  const there = listOf(outline, shelf, partId);
  if (to.before !== undefined && !there.some((entry) => entry.id === to.before)) return null;
  return without(outline, item);
}

// --- the rows

function pieceRows(found: Found & { entry: Piece }, depth: number, hidden: ReadonlySet<number>) {
  const { entry: piece, shelf, partId } = found;
  const headings = flat(piece);
  const folded = headings.length > 0 && hidden.has(piece.id);
  const row = (
    of: Piece | Heading,
    item: Item,
    type: Row["type"],
    at: number,
    counted: { come_back: number }[],
  ): Row => ({
    key: keyOf(item),
    item,
    type,
    depth: at,
    title: of.title,
    number: "number" in of ? of.number : null,
    status: of.status,
    note: of.note,
    words: of.words,
    comeBack: of.come_back - total(counted, comeBack),
    shelf,
    partId,
    sections: "sections" in of ? of.sections.length : 0,
    folded: type === "piece" && folded,
    last: keyOf(item),
  });
  const own = { piece_id: piece.id };
  const result = [row(piece, own, "piece", depth, folded ? [] : piece.sections)];
  if (!folded)
    for (const section of piece.sections) {
      const item = { ...own, heading_id: section.id };
      // A topic with no section stands where a topic of one would.
      if (section.level === 2) {
        result.push(row(section, item, "topic", depth + 2, []));
        continue;
      }
      const block = [row(section, item, "section", depth + 1, section.topics)];
      for (const topic of section.topics)
        block.push(row(topic, { ...own, heading_id: topic.id }, "topic", depth + 2, []));
      endAt(block);
      result.push(...block);
    }
  endAt(result);
  return result;
}

function endAt(block: Row[]): void {
  const [first] = block;
  const last = block.at(-1);
  if (first !== undefined && last !== undefined) first.last = last.key;
}

/** The rows of these lists, without the sections of what is folded. */
export function rowsOf(
  outline: OutlineData,
  which: readonly Shelf[],
  folded: ReadonlySet<number> = new Set(),
): Row[] {
  return which.flatMap((shelf) =>
    outline[shelf].flatMap((entry) => {
      if (!isPart(entry)) return pieceRows({ entry, shelf, partId: null }, 0, folded);
      const block: Row[] = [
        {
          key: keyOf({ piece_id: entry.id }),
          item: { piece_id: entry.id },
          type: "part",
          depth: 0,
          title: entry.title,
          number: null,
          status: entry.status,
          note: entry.note,
          words: entry.words,
          comeBack: 0, // its chapters say it
          shelf,
          partId: null,
          sections: 0,
          folded: false,
          last: "",
        },
        ...entry.chapters.flatMap((chapter) =>
          pieceRows({ entry: chapter, shelf, partId: entry.id }, 1, folded),
        ),
      ];
      endAt(block);
      return block;
    }),
  );
}

export const keyOfMade = ({ piece_id, heading_id }: NonNullable<OutlineData["made"]>) =>
  keyOf(heading_id === null ? { piece_id } : { piece_id, heading_id });

/** The outline just before and just after a change, both as the server had it. */
export interface Outcome {
  before: OutlineData;
  after: OutlineData;
  /**
   * The key of what was added, or of what became something else, as the server said it. Null if
   * it said that there is none, and undefined if its answer was lost.
   */
  made?: string | null | undefined;
}

/**
 * Where to look after a change: at the same row if it is still there, or else at what it became.
 */
export function landed(outcome: Outcome, item: Item): string | null {
  const now = rowsOf(outcome.after, shelves).map((row) => row.key);
  if (now.includes(keyOf(item))) return keyOf(item);
  // A section mostly keeps its own id when it goes to another chapter.
  const itself = now.filter((key) => itemOf(key).heading_id === item.heading_id);
  if (outcome.made === undefined && item.heading_id !== undefined && itself.length === 1)
    return itself[0] ?? null;
  return madeBy(outcome);
}

/**
 * What a change made. If its answer was lost, it is the one new row, unless others have added
 * something too: it is better not known than wrong.
 */
export function madeBy({ before, after, made }: Outcome): string | null {
  if (made !== undefined) return made;
  const old = new Set(rowsOf(before, shelves).map((row) => row.key));
  const rows = rowsOf(after, shelves);
  const fresh = rows.filter((row) => !old.has(row.key));
  const [first] = fresh;
  if (first === undefined) return null;
  const end = rows.findIndex((row) => row.key === first.last);
  const isIn = rows.slice(rows.indexOf(first), end + 1);
  return fresh.every((row) => isIn.includes(row)) ? first.key : null;
}

// --- names

export const titled = (title: string) => (title.trim() === "" ? "Untitled" : title);

/** "1. A rented hall" */
export const numbered = (one: { title: string; number: number | null }) =>
  one.number === null ? titled(one.title) : `${one.number}. ${titled(one.title)}`;

const shelfNames: Record<Shelf, string> = {
  front: "the pages before the chapters",
  body: "the chapters",
  back: "the pages after the chapters",
  loose: "Loose pieces",
  aside: "Set aside",
};

/** What something is in now, as in "to chapter 2". */
export function holderName(outline: OutlineData, item: Item): string {
  const found = findPiece(outline, item.piece_id);
  if (found === null) return "the outline";
  if (item.heading_id !== undefined && !isPart(found.entry))
    return found.entry.number === null
      ? titled(found.entry.title)
      : `chapter ${found.entry.number}`;
  if (found.partId === null) return shelfNames[found.shelf];
  return titled(findPiece(outline, found.partId)?.entry.title ?? "");
}

/** "Moved Finding a home to chapter 2", or what it is after now, if it stayed in the same place. */
export function moveWords(before: OutlineData, after: OutlineData, was: Item, now: Item): string {
  const row = rowsOf(after, shelves).find((other) => other.key === keyOf(now));
  if (row === undefined) return "Moved";
  const holder = holderName(after, now);
  const start = `Moved ${titled(row.title)}`;
  const sameKind = (was.heading_id === undefined) === (now.heading_id === undefined);
  const oldHome = findPiece(before, was.piece_id);
  const newHome = findPiece(after, now.piece_id);
  const stayed =
    sameKind &&
    (now.heading_id === undefined
      ? oldHome?.shelf === newHome?.shelf && oldHome?.partId === newHome?.partId
      : was.piece_id === now.piece_id);
  if (!stayed) return `${start} to ${holder}`;
  let beside: { title: string }[] = [];
  let at = -1;
  if (now.heading_id === undefined && newHome !== null) {
    const list = listOf(after, newHome.shelf, newHome.partId);
    beside = list;
    at = list.findIndex((entry) => entry.id === now.piece_id);
  } else if (newHome !== null && !isPart(newHome.entry)) {
    const headings = flat(newHome.entry);
    beside = headings;
    at = headings.findIndex((heading) => heading.id === now.heading_id);
    if (row.type === "section") {
      const sections = headings.filter((heading) => heading.level === 1);
      beside = sections;
      at = sections.findIndex((heading) => heading.id === now.heading_id);
    }
  }
  const previous = beside[at - 1];
  return previous === undefined
    ? `${start} to the start of ${holder}`
    : `${start}. It is now after ${titled(previous.title)}`;
}
