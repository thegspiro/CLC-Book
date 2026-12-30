/**
 * What each person has chosen for the names of a Word file, for as long as the page is open: so it
 * is still there for whoever goes into the text to look at a place, and comes back.
 */

import { newId } from "../writing/ids";
import type { Choice } from "./indexMarks";

export interface Kept {
  choices: ReadonlyMap<string, Choice>;
  /** The places, by their number, that somebody ticked or did not want. */
  ticks: ReadonlyMap<string, ReadonlyMap<number, boolean>>;
  /** The records that somebody said some names are, and that was done. */
  said: ReadonlyMap<string, number>;
  /** The names whose places are shown. */
  shown: ReadonlySet<string>;
  /** The place that was opened last. */
  opened: string | null;
}

const none: Kept = {
  ...{ choices: new Map(), ticks: new Map(), said: new Map() },
  ...{ shown: new Set(), opened: null },
};
const all = new Map<string, Kept>();
const keys = new Map<string, string>();

export const keptFor = (user: string, file: number): Kept => all.get(`${user} ${file}`) ?? none;
export const keep = (user: string, file: number, kept: Kept) => {
  all.set(`${user} ${file}`, kept);
};

/**
 * With this key a new record is made. The same choice has the same one until it is known to be
 * done, so that an answer that was lost makes nothing twice.
 */
export function keyFor(user: string, file: number, name: string, choice: Choice): string {
  const about = JSON.stringify([user, file, name, choice]);
  const key = keys.get(about) ?? newId();
  keys.set(about, key);
  return key;
}
export const forgetKeys = () => {
  keys.clear();
};

/** For the tests. */
export function forgetChoices() {
  all.clear();
  keys.clear();
}
