import { useEffect, useState } from "react";
import { browser } from "../writing/browser";
import { newId } from "../writing/ids";
import type { Release } from "../writing/locks";
import type { Begun, DraftStore } from "./drafts";

/** How long a window that has just been closed or reloaded has to let go of its words. */
const GONE_MS = 300;

/**
 * What a form keeps its words under. Another window takes any words whose lock is free, so a key is
 * given out only once its lock is held here, and the lock is held for as long as the form is there.
 */
export interface Keys {
  /** For words that have no key yet. The same one until it is spent. */
  next: () => string;
  /** Before this one is sent to the server. After that it can stand for no other record. */
  spend: (key: string) => Promise<void>;
}

interface Found<Draft> {
  /** What was typed here before, or in a window that is gone. */
  draft: Draft | null;
  /** The keys of such words that another window has open. They stay with it. */
  elsewhere: string[];
  keys: Keys;
}

/**
 * The unsaved words that a form begins with: those that the address names, or else, for a record
 * that is there, the last ones typed for it. Null until it is known whose they are, and until the
 * form has a key of its own, so that nothing can be typed before.
 */
export function useDraft<Draft extends Begun<unknown>>(from: {
  user: string;
  /** Not another one at each render. */
  store: DraftStore<Draft>;
  /** Before the key in the name of the lock, as the window that has these words open holds it. */
  lock: string;
  /** Which unsaved words are for this record. */
  isIts: (draft: Draft) => boolean;
  isNew: boolean;
  /** The key that the address names. */
  wanted: string | null;
  /** Words to begin with if there are no others, such as those that were looked for. */
  first?: ((key: string) => Draft) | undefined;
}) {
  const { user, store, lock, isIts, isNew, wanted } = from;
  const [first] = useState(() => from.first);
  const { draftBy } = store;
  const [candidates] = useState(() => {
    const named = wanted === null ? null : draftBy(user, wanted);
    const first = named !== null && isIts(named) ? [named] : [];
    const others = isNew ? [] : store.draftsOf(user).filter(isIts);
    return [...new Set([...first, ...others].map(({ key }) => key))];
  });
  const [found, setFound] = useState<Found<Draft> | null>(null);

  useEffect(() => {
    let isGone = false;
    const held: Release[] = [];
    const keep = (release: Release) => {
      if (isGone) release();
      else held.push(release);
    };
    const locks = browser.locks();
    let next = "";
    const renew = async () => {
      const key = newId();
      keep(await locks.hold(`${lock}-${key}`));
      next = key;
    };
    const keys: Keys = {
      next: () => next,
      spend: async (key) => {
        if (key === next) await renew();
      },
    };
    const look = async () => {
      const elsewhere: string[] = [];
      let draft: Draft | null = null;
      for (const key of candidates) {
        const release = await locks.claim(`${lock}-${key}`, GONE_MS);
        if (release === null) {
          elsewhere.push(key);
          continue;
        }
        keep(release);
        draft = draftBy(user, key); // as it is by now
        if (draft !== null) break;
      }
      return { draft, elsewhere };
    };
    void Promise.all([look(), renew()]).then(([found]) => {
      if (isGone) return;
      let { draft } = found;
      if (draft === null && first !== undefined) {
        draft = first(next);
        store.keepDraft(user, draft);
      }
      setFound({ ...found, draft, keys });
    });
    // Saved or discarded there, they are not elsewhere any more.
    const lookAgain = () => {
      setFound((found) => {
        if (found === null) return null;
        const left = found.elsewhere.filter((key) => draftBy(user, key) !== null);
        return left.length === found.elsewhere.length ? found : { ...found, elsewhere: left };
      });
    };
    window.addEventListener("storage", lookAgain);
    return () => {
      isGone = true;
      window.removeEventListener("storage", lookAgain);
      for (const release of held) release();
    };
  }, [user, lock, store, draftBy, candidates, first]);

  return found;
}
