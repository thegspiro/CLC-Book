/** Where a row may go: by dragging, by a step up or down, and in the list of "Move to". */

import {
  everyPiece,
  findPiece,
  flat,
  isPart,
  keyOf,
  listOf,
  moved,
  numbered,
  titled,
  type Row,
} from "./tree";
import type { Heading, Item, OutlineData, Piece, Shelf, Target } from "./types";
import type { Me } from "../session";

/**
 * What a role may do. The server decides; this only keeps what it would refuse off the screen.
 * An admin arranges the book. A contributor works inside a chapter.
 */
export function may(role: Me["role"], what: "arrange the book" | "work in a chapter"): boolean {
  return role === "admin" || (role === "contributor" && what === "work in a chapter");
}

const before = <T>(id: T | undefined) => (id === undefined ? {} : { before: id });

const inList = (shelf: Shelf, partId: number | null, next: number | undefined): Target =>
  partId === null ? { place: shelf, ...before(next) } : { part_id: partId, ...before(next) };

const inPiece = (piece: number, next: string | undefined): Target => ({
  piece_id: piece,
  ...before(next),
});

/** The first section, or the end where there is none: the first place a section can have. */
const firstSection = (headings: Heading[]) => headings.find((heading) => heading.level === 1)?.id;

function pieceOf(outline: OutlineData, id: number): Piece | null {
  const entry = findPiece(outline, id)?.entry;
  return entry === undefined || isPart(entry) ? null : entry;
}

/** The heading after this one and all its topics. */
function afterBlock(headings: Heading[], id: string): string | undefined {
  const at = headings.findIndex((heading) => heading.id === id);
  const level = headings[at]?.level;
  return headings.find((heading, index) => index > at && (level === 2 || heading.level === 1))?.id;
}

// --- one step up or down

export function step(outline: OutlineData, row: Row, way: "up" | "down"): Target | null {
  const to = way === "up" ? stepUp(outline, row) : stepDown(outline, row);
  if (to === null) return null;
  const result = moved(outline, row.item, to);
  return result === null || result === outline ? null : to;
}

function stepUp(outline: OutlineData, row: Row): Target | null {
  const { piece_id, heading_id } = row.item;
  if (heading_id !== undefined) {
    const headings = flat(pieceOf(outline, piece_id) as Piece);
    const at = headings.findIndex((heading) => heading.id === heading_id);
    const above = headings.slice(0, at).findLast((h) => row.type === "topic" || h.level === 1);
    return above === undefined ? null : inPiece(piece_id, above.id);
  }
  const list = listOf(outline, row.shelf, row.partId);
  const above = list[list.findIndex((entry) => entry.id === piece_id) - 1];
  if (above !== undefined) {
    // Into the part above, at its end.
    if (isPart(above) && row.type === "piece") return { part_id: above.id };
    return inList(row.shelf, row.partId, above.id);
  }
  if (row.partId === null) return null;
  const at = outline.body.findIndex((entry) => entry.id === row.partId);
  const other = outline.body[at - 1];
  return other !== undefined && isPart(other)
    ? { part_id: other.id }
    : { place: "body", before: row.partId };
}

function stepDown(outline: OutlineData, row: Row): Target | null {
  const { piece_id, heading_id } = row.item;
  if (heading_id !== undefined) {
    const headings = flat(pieceOf(outline, piece_id) as Piece);
    const below = afterBlock(headings, heading_id);
    if (below === undefined) return null;
    // A topic goes past one heading; a section past the next section and its topics.
    const at = headings.findIndex((heading) => heading.id === below);
    return inPiece(
      piece_id,
      row.type === "topic" ? headings[at + 1]?.id : afterBlock(headings, below),
    );
  }
  const list = listOf(outline, row.shelf, row.partId);
  const at = list.findIndex((entry) => entry.id === piece_id);
  const below = list[at + 1];
  if (below !== undefined) {
    if (isPart(below) && row.type === "piece")
      return { part_id: below.id, ...before(below.chapters[0]?.id) };
    return inList(row.shelf, row.partId, list[at + 2]?.id);
  }
  if (row.partId === null) return null;
  const next = outline.body[outline.body.findIndex((entry) => entry.id === row.partId) + 1];
  return next !== undefined && isPart(next)
    ? { part_id: next.id, ...before(next.chapters[0]?.id) }
    : { place: "body", ...before(next?.id) };
}

// --- dragging

export interface Drop {
  to: Target;
  /** Where to draw the line: at this edge of that row, as far in as what will be there. */
  key: string;
  edge: "above" | "below";
  depth: number;
  /** The row it goes into, if the line can be far from it. */
  into: string | null;
}

/**
 * Where it lands when let go over that row, at this part of its height (0 at the top, 1 at the
 * bottom). Null where it cannot, or would stay where it is.
 */
export function aim(
  outline: OutlineData,
  rows: Row[],
  dragged: Row,
  over: Row,
  height: number,
): Drop | null {
  const drop = candidate(outline, rows, dragged, over, height);
  if (drop === null) return null;
  const result = moved(outline, dragged.item, drop.to);
  return result === null || result === outline ? null : drop;
}

function candidate(
  outline: OutlineData,
  rows: Row[],
  dragged: Row,
  over: Row,
  height: number,
): Drop | null {
  /** The last visible row of all that belongs to this one. */
  const lastOf = (item: Item) => rows.find((row) => row.key === keyOf(item))?.last ?? over.last;
  const upper = height < 0.5;
  const above = (to: Target, depth: number): Drop => ({
    to,
    key: over.key,
    edge: "above",
    depth,
    into: null,
  });
  const below = (to: Target, depth: number, key = over.last, into: string | null = null): Drop => ({
    to,
    key,
    edge: "below",
    depth,
    into,
  });

  if (dragged.type === "part") {
    if (over.shelf !== "body") return null;
    const id = over.partId ?? over.item.piece_id;
    if (upper && over.depth === 0) return above({ place: "body", before: id }, 0);
    const next = outline.body[outline.body.findIndex((entry) => entry.id === id) + 1];
    return below({ place: "body", ...before(next?.id) }, 0, lastOf({ piece_id: id }));
  }

  if (dragged.type === "piece") {
    if (over.type === "part") {
      if (upper) return above({ place: "body", before: over.item.piece_id }, 0);
      const first = listOf(outline, "body", over.item.piece_id)[0];
      return below({ part_id: over.item.piece_id, ...before(first?.id) }, 1, over.key);
    }
    // What is not in the book yet can also go into a chapter, as a section.
    const canJoin =
      (dragged.shelf === "loose" || dragged.shelf === "aside") &&
      over.shelf !== "loose" &&
      over.shelf !== "aside";
    const base = over.partId === null ? 0 : 1;
    if (over.type !== "piece" && canJoin) return besideHeading(1, base);
    if (over.type === "piece" && canJoin && height >= 0.3 && height <= 0.7)
      return below(inPiece(over.item.piece_id, undefined), base + 1, over.last, over.key);
    if (over.type === "piece" && upper)
      return above(inList(over.shelf, over.partId, over.item.piece_id), base);
    const list = listOf(outline, over.shelf, over.partId);
    const next = list[list.findIndex((entry) => entry.id === over.item.piece_id) + 1];
    return below(
      inList(over.shelf, over.partId, next?.id),
      base,
      lastOf({ piece_id: over.item.piece_id }),
    );
  }

  if (over.type === "part") return null;
  return besideHeading(dragged.type === "section" ? 1 : 2, over.partId === null ? 0 : 1);

  function besideHeading(level: 1 | 2, base: number): Drop | null {
    const id = over.item.piece_id;
    const headings = flat(pieceOf(outline, id) as Piece);
    const depth = base + level;
    if (over.type === "piece") {
      // Onto its own chapter: to the start. Onto another one: to the end.
      if (level === 1 && dragged.item.heading_id !== undefined && dragged.item.piece_id === id)
        return below(inPiece(id, firstSection(headings)), depth, over.key);
      return below(inPiece(id, undefined), depth, over.last, over.key);
    }
    const heading = over.item.heading_id as string;
    if (level === 2) {
      if (upper) return above(inPiece(id, heading), depth);
      const at = headings.findIndex((other) => other.id === heading);
      return below(inPiece(id, headings[at + 1]?.id), depth, over.key);
    }
    if (over.type === "section" && upper) return above(inPiece(id, heading), depth);
    const at = headings.findIndex((other) => other.id === heading);
    const next = headings.find((other, index) => index > at && other.level === 1)?.id;
    // Past all the topics of the section that it is over, or that holds what it is over.
    const section = headings.slice(0, at + 1).findLast((other) => other.level === 1)?.id;
    return below(
      inPiece(id, next),
      depth,
      section === undefined ? over.key : lastOf({ piece_id: id, heading_id: section }),
    );
  }
}

// --- the list of "Move to"

/** One line of the list. Without a target it only says what the lines below it are in. */
export interface PlaceLine {
  label: string;
  /** What it is in, for a search, which hides the lines above it. */
  within: string;
  depth: number;
  to: Target | null;
  here: boolean;
}

/** As a section goes among sections. "piece" is a place of its own in the outline. */
export type MoveAs = "itself" | "section";

export function places(outline: OutlineData, row: Row, as: MoveAs, arranges: boolean): PlaceLine[] {
  const isHeading = row.item.heading_id !== undefined;
  if (row.type === "part") return partPlaces(outline, row);
  const inBook = row.shelf !== "loose" && row.shelf !== "aside";
  const lines: PlaceLine[] = [];
  if (!isHeading && as === "itself") lines.push(...pieceLines(outline, row));
  if (isHeading || as === "section" || !inBook) {
    const sections = sectionLines(outline, row, arranges);
    if (!isHeading && as === "itself" && sections.length > 0)
      lines.push(title("As a section in a chapter"));
    lines.push(...sections);
  }
  if (as === "itself" && arranges)
    for (const [shelf, label] of [
      ["loose", "Loose pieces"],
      ["aside", "Set aside"],
    ] as const)
      lines.push({
        label,
        within: "",
        depth: 0,
        to: { place: shelf },
        here: !isHeading && row.shelf === shelf,
      });
  return lines;
}

const title = (label: string, depth = 0): PlaceLine => ({
  label,
  within: "",
  depth,
  to: null,
  here: false,
});

/** A place at the start of a list, and one after each of its entries but the one that moves. */
function spots<T extends { id: number | string }>(
  list: T[],
  moving: number | string,
  add: (previous: T | undefined, next: T | undefined, here: boolean) => void,
): void {
  const others = list.filter((entry) => entry.id !== moving);
  const at = list.findIndex((entry) => entry.id === moving);
  for (let index = 0; index <= others.length; index++)
    add(others[index - 1], others[index], index === at);
}

function partPlaces(outline: OutlineData, row: Row): PlaceLine[] {
  const lines: PlaceLine[] = [];
  spots(outline.body, row.item.piece_id, (previous, next, here) => {
    lines.push({
      label: previous === undefined ? "Before everything else" : `After ${nameOf(previous)}`,
      within: "",
      depth: 0,
      to: { place: "body", ...before(next?.id) },
      here,
    });
  });
  return lines;
}

const nameOf = (entry: { kind: string; title: string; number?: number | null }) =>
  numbered({ title: entry.title, number: entry.number ?? null });

function pieceLines(outline: OutlineData, row: Row): PlaceLine[] {
  const lines: PlaceLine[] = [];
  const id = row.item.piece_id;
  const add = (
    list: { id: number; kind: string; title: string }[],
    shelf: Shelf,
    partId: number | null,
    names: { first: string; only: string; within: string; depth: number },
    after?: (previous: { id: number }) => void,
  ) => {
    spots(list, id, (previous, next, here) => {
      if (previous !== undefined) after?.(previous);
      const alone = previous === undefined && next === undefined;
      lines.push({
        label:
          previous === undefined ? (alone ? names.only : names.first) : `After ${nameOf(previous)}`,
        within: names.within,
        depth: names.depth,
        to: inList(shelf, partId, next?.id),
        here,
      });
    });
  };
  const page = (shelf: "front" | "back", heading: string, only: string) => {
    lines.push(title(heading));
    add(outline[shelf], shelf, null, { first: "First", only, within: heading, depth: 1 });
  };
  page("front", "Before the chapters", "Here, such as for a preface");
  lines.push(title("Chapters"));
  const within = "Chapters";
  add(
    outline.body,
    "body",
    null,
    { first: "First", only: "Here", within, depth: 1 },
    (previous) => {
      const part = outline.body.find((entry) => entry.id === previous.id);
      if (part === undefined || !isPart(part)) return;
      const name = titled(part.title);
      const names = { first: `First in ${name}`, only: `In ${name}`, within: name, depth: 2 };
      add(part.chapters, "body", part.id, names);
    },
  );
  page("back", "After the chapters", "Here, such as for an appendix");
  return lines;
}

function sectionLines(outline: OutlineData, row: Row, arranges: boolean): PlaceLine[] {
  const lines: PlaceLine[] = [];
  const { piece_id, heading_id } = row.item;
  const level = row.type === "topic" ? 2 : 1;
  for (const { entry: piece, shelf } of everyPiece(outline)) {
    if (heading_id === undefined ? piece.id === piece_id : !arranges && piece.id !== piece_id)
      continue;
    const name = numbered(piece);
    const within = shelf === "loose" || shelf === "aside" ? `${name}, ${homes[shelf]}` : name;
    const line = (label: string, depth: number, next: string | undefined, here: boolean) => {
      lines.push({ label, within, depth, to: inPiece(piece.id, next), here });
    };
    const headings = flat(piece);
    if (level === 1) {
      const sections = headings.filter((heading) => heading.level === 1);
      spots(sections, heading_id ?? "", (previous, next, here) => {
        const alone = previous === undefined && next === undefined;
        if (previous === undefined)
          line(`${alone ? "In" : "First in"} ${within}`, 0, next?.id, here);
        else line(`After ${titled(previous.title)}`, 1, next?.id, here);
      });
      continue;
    }
    const others = headings.filter((heading) => heading.id !== heading_id);
    if (others.length === 0) continue;
    lines.push(title(within));
    spots(headings, heading_id ?? "", (previous, next, here) => {
      if (previous === undefined) {
        if (next?.level === 2) line("First", 1, next.id, here);
        return;
      }
      const label = titled(previous.title);
      if (previous.level === 2) line(`After ${label}`, 2, next?.id, here);
      else line(`${next?.level === 2 ? "First in" : "In"} ${label}`, 1, next?.id, here);
    });
  }
  return lines;
}

const homes = { loose: "a loose piece", aside: "set aside" };

// --- what the menu of a row can offer

export interface Possible {
  /** Name, status, and note. */
  edit: boolean;
  moveTo: boolean;
  up: Target | null;
  down: Target | null;
  addInside: "chapter" | "section" | "topic" | null;
  topic: boolean;
  section: boolean;
  /** As a section of a chapter that has yet to be chosen. */
  sectionSomewhere: boolean;
  chapter: boolean;
  split: boolean;
  combine: boolean;
  aside: boolean;
  trash: boolean;
}

export function possible(outline: OutlineData, row: Row, role: Me["role"]): Possible {
  const arranges = may(role, "arrange the book");
  const works = may(role, "work in a chapter");
  const { piece_id, heading_id } = row.item;
  const isHeading = heading_id !== undefined;
  const steps = isHeading ? works : arranges;
  const piece = pieceOf(outline, piece_id);
  const headings = piece === null ? [] : flat(piece);
  const first = headings[0]?.id === heading_id;
  // With nothing before its first section, nothing would be left of the chapter but its title.
  const hasBefore =
    piece !== null &&
    (piece.words > headings.reduce((n, h) => n + h.words, 0) ||
      piece.photos > headings.reduce((n, h) => n + h.photos, 0));
  const inBody = row.shelf === "body";
  const chapters = everyPiece(outline).filter((found) => found.shelf === row.shelf);
  return {
    edit: row.type === "part" ? arranges : works,
    moveTo: canMoveTo(outline, row, role),
    up: steps ? step(outline, row, "up") : null,
    down: steps ? step(outline, row, "down") : null,
    addInside: {
      part: arranges ? ("chapter" as const) : null,
      piece: works ? ("section" as const) : null,
      section: works ? ("topic" as const) : null,
      topic: null,
    }[row.type],
    topic: works && row.type === "section" && !first,
    section: works && row.type === "topic",
    sectionSomewhere: arranges && row.type === "piece" && everyPiece(outline).length > 1,
    chapter: arranges && (isHeading || (row.type === "piece" && !inBody)),
    split: arranges && isHeading && (!first || hasBefore),
    combine:
      row.type === "topic"
        ? works && !first
        : arranges && row.type === "piece" && chapters[0]?.entry.id !== piece_id,
    aside: arranges && row.type !== "part" && (isHeading || row.shelf !== "aside"),
    trash: arranges,
  };
}

/** Quick enough to ask for every row. */
export function canMoveTo(outline: OutlineData, row: Row, role: Me["role"]): boolean {
  if (may(role, "arrange the book")) return row.type !== "part" || outline.body.length > 1;
  if (!may(role, "work in a chapter") || row.item.heading_id === undefined) return false;
  const piece = pieceOf(outline, row.item.piece_id);
  return piece !== null && flat(piece).length > 1;
}
