/**
 * What was cut or copied here, beside the words. Any program can read the clipboard, so the notes
 * are not in it, but only the ids they belong to. This browser keeps the notes, also for its other
 * tabs and for when the page is loaded again.
 */

import { recall, remember } from "../stored";

export interface Taken {
  /** Of each section and mark in it, by its id. */
  notes: Record<string, string>;
  /** The marks that a cut took along. The first paste puts them back, and later ones are copies. */
  cut: string[];
  /** How much of a text they are on. See marksSize in markLook.ts. */
  size: number;
  isPasted: boolean;
}
interface Kept {
  changed: number;
  /** The newest first. */
  all: Taken[];
}

const NAME = "taken";
const MOST = 5;
const LIFE_MS = 86_400_000;

let owner = "";
let kept: Kept = { changed: 0, all: [] };

/** Whose they are. Another person on this device gets none of them. */
export function takeFor(userKey: string): void {
  if (owner === userKey) return;
  owner = userKey;
  kept = { changed: 0, all: [] };
  if (Date.now() - now().changed > LIFE_MS) remember(NAME, owner, null);
}

const isKept = (value: unknown): value is Kept =>
  typeof value === "object" && value !== null && "all" in value && Array.isArray(value.all);

/** Where the browser keeps nothing, what this tab has is all there is. */
function now(): Kept {
  const stored = recall(NAME, owner);
  if (isKept(stored) && stored.changed > kept.changed) kept = stored;
  return kept;
}

function keep(all: Taken[]): void {
  kept = { changed: Math.max(Date.now(), kept.changed + 1), all: all.slice(0, MOST) };
  remember(NAME, owner, kept);
}

export const take = (one: Omit<Taken, "isPasted">) => {
  keep([{ ...one, isPasted: false }, ...now().all]);
};

export const noteTaken = (id: string): string | undefined =>
  now().all.find(({ notes }) => Object.hasOwn(notes, id))?.notes[id];

/** The newest cut with any of these marks. */
export const cutWith = (ids: ReadonlySet<string>): Taken | undefined =>
  now().all.find(({ cut }) => cut.some((id) => ids.has(id)));

export const cuts = () => now().all.filter(({ cut }) => cut.length > 0);

export function setPasted(one: Taken, isPasted: boolean): void {
  if (one.isPasted !== isPasted)
    keep(now().all.map((other) => (other === one ? { ...one, isPasted } : other)));
}
