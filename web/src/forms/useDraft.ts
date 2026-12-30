import { useEffect, useRef, useState } from "react";
import { browser } from "../writing/browser";
import type { Release } from "../writing/locks";
import type { Begun, DraftStore } from "./drafts";

/** How long a window that has just been closed or reloaded has to let go of its words. */
const GONE_MS = 300;

interface Found<Draft> {
  /** What was typed here before, or in a window that is gone. */
  draft: Draft | null;
  /** The keys of such words that another window has open. They stay with it. */
  elsewhere: string[];
}

/**
 * The unsaved words that a form begins with: those that the address names, or else, for a record
 * that is there, the last ones typed for it. Null until it is known whose they are.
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
}) {
  const { user, store, lock, isIts, isNew, wanted } = from;
  const { draftBy } = store;
  const [candidates] = useState(() => {
    const named = wanted === null ? null : draftBy(user, wanted);
    const first = named !== null && isIts(named) ? [named] : [];
    const others = isNew ? [] : store.draftsOf(user).filter(isIts);
    return [...new Set([...first, ...others].map(({ key }) => key))];
  });
  const [found, setFound] = useState<Found<Draft> | null>(
    candidates.length === 0 ? { draft: null, elsewhere: [] } : null,
  );
  /** Tells the other windows that these words are in use here, for as long as the form is. */
  const own = useRef<(key: string) => void>(() => undefined);

  useEffect(() => {
    let isGone = false;
    const held = new Map<string, Release>();
    const keep = (key: string, release: Release) => {
      if (isGone) release();
      else held.set(key, release);
    };
    const locks = browser.locks();
    own.current = (key) => {
      if (held.has(key)) return;
      void locks.hold(`${lock}-${key}`).then((release) => {
        keep(key, release);
      });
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
        keep(key, release);
        draft = draftBy(user, key); // as it is by now
        if (draft !== null) break;
      }
      if (!isGone) setFound({ draft, elsewhere });
    };
    if (candidates.length > 0) void look();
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
      for (const release of held.values()) release();
    };
  }, [user, lock, draftBy, candidates]);

  return { found, own };
}
