/** What a restore does to sections that went from one chapter to another since that version. */

import { everyPiece, flat, numbered, titled } from "./tree";
import type { Doc, OutlineData } from "./types";

export interface Displaced {
  /**
   * In the version, and in another piece by now: it would be in the book twice. It is not sure if
   * only the title is the same.
   */
  twice: { title: string; where: string; sure: boolean }[];
  /** Only in the text now: it would be in the book no more. */
  gone: string[];
}

interface Block {
  type: string;
  attrs?: { id: string; level: number };
  content?: { text?: string }[];
}
interface Head {
  id: string;
  level: number;
  title: string;
}

const headsOf = (text: Doc): Head[] =>
  ((text as { content?: Block[] }).content ?? []).flatMap(({ type, attrs, content = [] }) =>
    type !== "heading" || attrs === undefined
      ? []
      : [{ ...attrs, title: content.map(({ text = "" }) => text).join("") }],
  );

/** Without the topics of a section that is itself among them. */
function chosen(heads: Head[], is: (one: Head) => boolean): Head[] {
  let isIn = false;
  return heads.filter((one) => {
    if (one.level === 1) isIn = is(one);
    else if (isIn) return false;
    return is(one);
  });
}

export function displaced(id: number, version: Doc, now: Doc, outline: OutlineData): Displaced {
  const others = everyPiece(outline)
    .map(({ entry }) => entry)
    .filter((piece) => piece.id !== id);
  const homes = new Map(
    others.flatMap((piece) => flat(piece).map((one) => [one.id, piece] as const)),
  );
  // A section that became a piece has no id there, but mostly its title.
  const named = new Map(others.map((piece) => [piece.title.trim(), piece]));
  const homeOf = ({ id, title }: Head) =>
    homes.get(id) ?? (title.trim() === "" ? undefined : named.get(title.trim()));
  const [old, present] = [headsOf(version), headsOf(now)];
  const inOld = new Set(old.map((one) => one.id));
  const inNow = new Set(present.map((one) => one.id));
  return {
    twice: chosen(old, (one) => !inNow.has(one.id) && homeOf(one) !== undefined).flatMap((one) => {
      const home = homeOf(one);
      return home === undefined
        ? []
        : [{ title: titled(one.title), where: numbered(home), sure: homes.has(one.id) }];
    }),
    gone: chosen(present, (one) => !inOld.has(one.id) && !homes.has(one.id)).map((one) =>
      titled(one.title),
    ),
  };
}
