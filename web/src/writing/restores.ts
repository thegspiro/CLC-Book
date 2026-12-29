/** What came of restoring on a page that was left meanwhile. */

import type { Version } from "./types";

export interface Outcome {
  user: string;
  piece: number;
  /** Of the piece. */
  title: string;
  /** When the version is from. */
  from: string;
  kept: Version | null;
  /** What went wrong, in words. */
  error: string | null;
}

let outcomes: readonly Outcome[] = [];
const watchers = new Set<() => void>();
const set = (now: readonly Outcome[]) => {
  outcomes = now;
  for (const tell of watchers) tell();
};
/** Told on every screen until it is closed. Of a piece only the last. */
export const restores = {
  all: () => outcomes,
  tell: (one: Outcome) => {
    set([...outcomes.filter(({ piece, user }) => piece !== one.piece || user !== one.user), one]);
  },
  close: (one: Outcome) => {
    set(outcomes.filter((other) => other !== one));
  },
  watch: (tell: () => void) => {
    watchers.add(tell);
    return () => {
      watchers.delete(tell);
    };
  },
};
