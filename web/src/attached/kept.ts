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

const NOTES = "attached.notes";

interface KeptNote {
  passage: number;
  before: string;
  note: string;
}

function notes(userKey: string): KeptNote[] {
  const kept = recall(NOTES, userKey);
  if (!Array.isArray(kept)) return [];
  return kept.filter(
    (one): one is KeptNote =>
      typeof one === "object" &&
      one !== null &&
      typeof (one as Record<string, unknown>).passage === "number" &&
      typeof (one as Record<string, unknown>).before === "string" &&
      typeof (one as Record<string, unknown>).note === "string",
  );
}

/** Notes about a passage that were typed and not saved. */
export const keptNote = (userKey: string, passage: number): KeptNote | null =>
  notes(userKey).find((one) => one.passage === passage) ?? null;

export function keepNote(
  userKey: string,
  passage: number,
  what: { before: string; note: string } | null,
): void {
  const others = notes(userKey).filter((one) => one.passage !== passage);
  const now = what === null ? others : [...others, { passage, ...what }];
  remember(NOTES, userKey, now.length === 0 ? null : now);
}

/** Which parts of this file somebody has begun to correct. */
export const begunIn = (userKey: string, file: number): number[] =>
  all(userKey)
    .filter((one) => one.file === file)
    .map(({ n }) => n)
    .sort((a, b) => a - b);
