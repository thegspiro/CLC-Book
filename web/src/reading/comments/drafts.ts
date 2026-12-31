/**
 * A comment that is not sent yet, one for each part. This browser keeps it, so that it is still
 * there after a new password or the next day.
 */

import { useRef, useState } from "react";
import type { About } from "./places";

export interface Draft {
  /** The same each time it is sent, so that the server keeps it once. */
  key: string;
  /** Null for the whole page. */
  about: About | null;
  said: string;
  /** Null as long as the name given last stands there unchanged. */
  name: string | null;
  isOpen: boolean;
  /** It was sent, and no answer said that it was refused. So the server may have it. */
  mayHaveArrived: boolean;
}

const nameOf = (slug: string) => `clc.comment.${slug}`;
/** What the browser would not keep, until the page is closed. */
const onlyHere = new Map<string, Draft>();

export function readDraft(slug: string): Draft | null {
  const here = onlyHere.get(slug);
  if (here !== undefined) return here;
  try {
    const kept = JSON.parse(localStorage.getItem(nameOf(slug)) ?? "null") as unknown;
    return isDraft(kept) ? kept : null;
  } catch {
    return null;
  }
}

function keep(slug: string, draft: Draft | null): void {
  onlyHere.delete(slug);
  try {
    // Nothing typed is nothing to keep, and the words were only chosen.
    if (draft === null || (draft.said.trim() === "" && !draft.name?.trim()))
      localStorage.removeItem(nameOf(slug));
    else localStorage.setItem(nameOf(slug), JSON.stringify(draft));
  } catch {
    if (draft !== null) onlyHere.set(slug, draft);
  }
}

/** Once the server has it. Another one that was begun since stays. */
export function forgetDraft(slug: string, key: string): void {
  if (readDraft(slug)?.key === key) keep(slug, null);
}

function isDraft(kept: unknown): kept is Draft {
  if (typeof kept !== "object" || kept === null) return false;
  const { key, about, said, name, isOpen, mayHaveArrived } = kept as Partial<
    Record<keyof Draft, unknown>
  >;
  return (
    typeof key === "string" &&
    typeof said === "string" &&
    (name === null || typeof name === "string") &&
    typeof isOpen === "boolean" &&
    typeof mayHaveArrived === "boolean" &&
    (about === null || isAbout(about))
  );
}

function isAbout(kept: unknown): kept is About {
  if (typeof kept !== "object" || kept === null) return false;
  const { words, before, after, place } = kept as Partial<Record<keyof About, unknown>>;
  return [words, before, after].every((one) => typeof one === "string") && Number.isInteger(place);
}

type Change = Partial<Pick<Draft, "about" | "said" | "name" | "isOpen" | "mayHaveArrived">>;

const newDraft = (): Draft => ({
  ...{ key: crypto.randomUUID(), about: null, said: "", name: null },
  ...{ isOpen: false, mayHaveArrived: false },
});

/** The draft for a part, and how it changes. */
export function useDraft(slug: string) {
  const [draft, setDraft] = useState(() => readDraft(slug) ?? newDraft());
  // As it is now, also for what goes on after an answer of the server.
  const latest = useRef(draft);
  const set = (next: Draft) => {
    latest.current = next;
    setDraft(next);
  };
  const change = (what: Change): Draft => {
    const last = latest.current;
    const next = { ...last, ...what };
    // The server may have it as it was, and would not take another text for the same comment.
    const isAnother = "about" in what || "said" in what || "name" in what;
    if (last.mayHaveArrived && isAnother) {
      next.key = crypto.randomUUID();
      next.mayHaveArrived = false;
    }
    set(next);
    keep(slug, next);
    return next;
  };
  return {
    draft,
    change,
    /** Begins anew. What was kept is forgotten with forgetDraft. */
    renew: () => {
      set(newDraft());
    },
  };
}
