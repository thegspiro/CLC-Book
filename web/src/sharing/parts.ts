/** The outline with what is shared of it. Nothing here asks the server. */

import { groupsOf } from "../exports/WhatToInclude";
import type { Audience } from "../reading/types";
import { flat, keyOf, numbered, titled } from "../writing/tree";
import type { Item, OutlineData, Piece } from "../writing/types";
import type { Shared } from "./types";

/** A chapter or page, or a section of one. */
export interface Line {
  key: string;
  item: Item;
  title: string;
  /** Null if it is private. */
  shared: Shared | null;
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
    return { key, item, title, shared: take(key) };
  };
  const chapter = (piece: Piece): Chapter => ({
    ...line({ piece_id: piece.id }, numbered(piece)),
    sections: flat(piece).flatMap(({ id, level, title }) => {
      const section = line({ piece_id: piece.id, heading_id: id }, titled(title));
      return level === 1 || section.shared !== null ? [section] : [];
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
