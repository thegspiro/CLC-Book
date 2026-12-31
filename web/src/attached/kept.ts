/** What somebody typed to correct a page or a line and has not saved, for when they come back. */

import { recall, remember } from "../stored";

interface Kept {
  file: number;
  n: number;
  /** The words that were shown when it was begun. */
  before: string;
  words: string;
}

const NAME = "attached.correcting";

function all(userKey: string): Kept[] {
  const kept = recall(NAME, userKey);
  if (!Array.isArray(kept)) return [];
  return kept.filter(
    (one): one is Kept =>
      typeof one === "object" &&
      one !== null &&
      ["file", "n"].every((name) => typeof (one as Record<string, unknown>)[name] === "number") &&
      ["before", "words"].every(
        (name) => typeof (one as Record<string, unknown>)[name] === "string",
      ),
  );
}

export const keptFor = (userKey: string, file: number, n: number): Kept | null =>
  all(userKey).find((one) => one.file === file && one.n === n) ?? null;

/** With null, it is saved or not wanted. */
export function keep(
  userKey: string,
  file: number,
  n: number,
  what: { before: string; words: string } | null,
): void {
  const others = all(userKey).filter((one) => one.file !== file || one.n !== n);
  const now = what === null ? others : [...others, { file, n, ...what }];
  remember(NAME, userKey, now.length === 0 ? null : now);
}

/** Which parts of this file somebody has begun to correct. */
export const begunIn = (userKey: string, file: number): number[] =>
  all(userKey)
    .filter((one) => one.file === file)
    .map(({ n }) => n)
    .sort((a, b) => a - b);
