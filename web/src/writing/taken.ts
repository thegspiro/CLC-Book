/**
 * What was cut or copied here, beside the words. Any program can read the clipboard, so the notes
 * are not in it, but only the ids they belong to. This browser keeps the notes, also for its other
 * tabs and for when the page is loaded again, until the person signs out.
 */

import { recall, remember } from "../stored";

export interface Taken {
  /** Of each section and mark in it, by its id. */
  notes: Record<string, string>;
  /** The marks that a cut took along, and how much of the text each is on. */
  cut: Record<string, number>;
  /**
   * Those of them that were pasted: where, and how much they were on there without it. Once a mark
   * is on no more than that it is taken out, and the next paste has it again. Later ones of a mark
   * that is still here are copies, without it.
   */
  pasted: Record<string, { at: string; rest: number }>;
}
interface Kept {
  changed: number;
  /** The newest first. */
  all: Taken[];
}

const NAME = "taken";
const MOST = 5;

let owner = "";
let kept: Kept = { changed: 0, all: [] };

/** Whose they are. Another person on this device gets none of them. */
export function takeFor(userKey: string): void {
  if (owner === userKey) return;
  owner = userKey;
  kept = { changed: 0, all: [] };
}

/** When they sign out. The other tabs are told of it by the empty list. */
export function forgetTaken(userKey: string): void {
  takeFor(userKey);
  if (now().all.length > 0) keep([]);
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

export const take = (one: Taken) => {
  keep([one, ...now().all]);
};

export const noteTaken = (id: string): string | undefined =>
  now().all.find(({ notes }) => Object.hasOwn(notes, id))?.notes[id];

/** The newest cut with any of these marks. */
export const cutWith = (ids: ReadonlySet<string>): Taken | undefined =>
  now().all.find(({ cut }) => Object.keys(cut).some((id) => ids.has(id)));

export const cuts = () => now().all.filter(({ cut }) => Object.keys(cut).length > 0);

/** With what was written in the notes since, if there are any. */
export function setPasted(
  one: Taken,
  pasted: Taken["pasted"],
  since: ReadonlyMap<string, string> = new Map(),
): void {
  const notes = Object.fromEntries(
    Object.entries(one.notes).map(([id, note]) => [id, since.get(id) ?? note]),
  );
  keep(now().all.map((other) => (other === one ? { ...one, notes, pasted } : other)));
}
