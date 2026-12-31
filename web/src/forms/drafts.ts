/**
 * What someone has typed in a form and not saved, kept in this browser for them. Each form that is
 * typed in keeps its own, also if another window has the same record open.
 */

import { recall, remember } from "../stored";

/** What every draft has, whatever its form is. */
export interface Begun<Form> {
  /**
   * What it is kept under. For something new it is also sent along: the same again means the same
   * record, so that it is made only once.
   */
  key: string;
  form: Form;
  /** The revision that was on the screen when it was typed. Null for something new. */
  revision: number | null;
  /** When it was last typed in. */
  at: number;
}

export interface DraftStore<Draft> {
  draftBy: (user: string, key: string) => Draft | null;
  /** Keeps it in place of the one before. Returns whether the browser has kept it. */
  keepDraft: (user: string, draft: Draft) => boolean;
  dropDraft: (user: string, key: string) => void;
  /** Tells when this window has dropped one. Of the others the browser tells. */
  onDropped: (listener: () => void) => () => void;
  /** Everything that this person has typed and not saved, in any window, the last one first. */
  draftsOf: (user: string) => Draft[];
  /** Whether some of it would be lost with this window. */
  isOnlyHere: (user?: string) => boolean;
  forgetHere: () => void;
}

const placeOf = (user: string, key: string) => `${user} ${key}`;

function storedNames(): string[] {
  try {
    return Object.keys(localStorage);
  } catch {
    return []; // blocked
  }
}

/**
 * Those of one kind of form, under names that begin with this one. `isDraft` tells what such a
 * form wrote from what is of an older version of it, or cut off.
 */
export function draftsIn<Draft extends Begun<unknown>>(
  name: string,
  isDraft: (value: unknown) => value is Draft,
): DraftStore<Draft> {
  const nameOf = (key: string) => `${name}.${key}`;
  /** What the browser would not keep, by person and key, for as long as the page is open. */
  const onlyHere = new Map<string, Draft>();

  const listeners = new Set<() => void>();

  const draftBy = (user: string, key: string): Draft | null => {
    const stored = recall(nameOf(key), user);
    return onlyHere.get(placeOf(user, key)) ?? (isDraft(stored) ? stored : null);
  };
  return {
    draftBy,
    keepDraft(user, draft) {
      const { key } = draft;
      remember(nameOf(key), user, draft);
      // Asked for again, as remember() says nothing about a browser that keeps nothing.
      const isKept = JSON.stringify(recall(nameOf(key), user)) === JSON.stringify(draft);
      if (isKept) onlyHere.delete(placeOf(user, key));
      else onlyHere.set(placeOf(user, key), draft);
      return isKept;
    },
    dropDraft(user, key) {
      remember(nameOf(key), user, null);
      onlyHere.delete(placeOf(user, key));
      for (const listener of listeners) listener();
    },
    onDropped(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    draftsOf(user) {
      const [start, end] = [`clc.${nameOf("")}`, `.${user}`];
      const keys = storedNames()
        .filter((name) => name.startsWith(start) && name.endsWith(end))
        .map((name) => name.slice(start.length, -end.length));
      const here = [...onlyHere.keys()]
        .filter((place) => place.startsWith(placeOf(user, "")))
        .map((place) => place.slice(user.length + 1));
      return [...new Set([...keys, ...here])]
        .map((key) => draftBy(user, key))
        .filter((draft) => draft !== null)
        .sort((a, b) => b.at - a.at);
    },
    isOnlyHere: (user) =>
      [...onlyHere.keys()].some(
        (place) => user === undefined || place.startsWith(placeOf(user, "")),
      ),
    forgetHere: () => {
      onlyHere.clear();
    },
  };
}

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export const isNumberOrNull = (value: unknown) => value === null || typeof value === "number";
