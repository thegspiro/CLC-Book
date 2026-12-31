/** The outline with what is shared of it. Nothing here asks the server. */

import { groupsOf } from "../exports/WhatToInclude";
import type { Audience } from "../reading/types";
import { findPiece, flat, isPart, keyOf, numbered, titled } from "../writing/tree";
import type { Item, OutlineData, Piece } from "../writing/types";
import type { Shared } from "./types";

/** A published part that has another one in it, which can be read there too. */
export interface Around {
  audience: Audience;
  by: "chapter" | "section";
  /** The outline says how it is now, and readers have a copy: it may be from before that. */
  isSure: boolean;
}

/** A chapter or page, or a section of one. */
export interface Line {
  key: string;
  item: Item;
  title: string;
  /** Null if it is private. */
  shared: Shared | null;
  around: Around | null;
}

export interface Chapter extends Line {
  sections: Line[];
}

export interface Group {
  name: string;
  chapters: Chapter[];
}

export const itemOfShared = ({ piece_id, heading_id }: Shared): Item | null =>
  piece_id === null ? null : heading_id === null ? { piece_id } : { piece_id, heading_id };

/** The page on which it is looked at and published. */
export const previewPath = ({ piece_id, heading_id }: Item, audience: Audience) =>
  `/sharing/${piece_id}${heading_id === undefined ? "" : `/${heading_id}`}?for=${audience}`;

/**
 * Where it can be read by more people than `own` lets in, which is null if it is private. Of
 * several places it is the one that is open to the most, for certain if possible.
 */
export function aroundOf(
  outline: OutlineData | null,
  shared: readonly Shared[],
  { piece_id, heading_id }: Item,
  own: Audience | null,
): Around | null {
  if (heading_id === undefined || own === "public") return null;
  const piece = outline === null ? undefined : findPiece(outline, piece_id)?.entry;
  const section =
    piece === undefined || isPart(piece)
      ? undefined
      : piece.sections.find(({ topics }) => topics.some(({ id }) => id === heading_id));
  const found = shared.flatMap((one): Around[] => {
    const isChapter = one.heading_id === null;
    if (one.is_there !== "yes" || one.piece_id !== piece_id) return [];
    if (one.audience === own || (!isChapter && one.heading_id !== section?.id)) return [];
    const by = isChapter ? "chapter" : "section";
    return [{ audience: one.audience, by, isSure: !one.text_changed }];
  });
  const rank = ({ audience, isSure, by }: Around) =>
    (audience === "public" ? 4 : 0) + (isSure ? 2 : 0) + (by === "chapter" ? 1 : 0);
  return found.toSorted((a, b) => rank(b) - rank(a))[0] ?? null;
}

/**
 * All that can be shared, in the order of the outline, and what is shared but is not in it. A
 * topic is there only if it is shared, as a section can become one afterwards.
 */
export function arrange(
  outline: OutlineData | null,
  shared: readonly Shared[],
): { groups: Group[]; others: Shared[] } {
  const left = new Set(shared);
  /** Each is shown once, also if two are in the same place by now. */
  const take = (key: string): Shared | null => {
    for (const one of left) {
      const item = itemOfShared(one);
      if (one.is_there === "yes" && item !== null && keyOf(item) === key) {
        left.delete(one);
        return one;
      }
    }
    return null;
  };
  const line = (item: Item, title: string): Line => {
    const key = keyOf(item);
    const own = take(key);
    return {
      ...{ key, item, title, shared: own },
      around: aroundOf(outline, shared, item, own?.audience ?? null),
    };
  };
  const chapter = (piece: Piece): Chapter => ({
    ...line({ piece_id: piece.id }, numbered(piece)),
    sections: flat(piece).flatMap((heading) => {
      const item = { piece_id: piece.id, heading_id: heading.id };
      const section = line(item, titled(heading.title));
      return heading.level === 1 || section.shared !== null ? [section] : [];
    }),
  });
  const groups =
    outline === null
      ? []
      : [
          ...groupsOf(outline),
          ...(outline.aside.length > 0 ? [{ name: "Set aside", pieces: outline.aside }] : []),
        ].map(({ name, pieces }) => ({ name, chapters: pieces.map(chapter) }));
  return { groups, others: [...left] };
}
