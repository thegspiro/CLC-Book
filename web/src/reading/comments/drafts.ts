/**
 * Comments that are not sent yet. This browser keeps them, so that they are still there after a
 * new password or the next day, until they are sent or the guest leaves.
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

/** With when it was typed, as one of several is opened. */
interface Kept {
  at: number;
  draft: Draft;
}

const DRAFTS = "clc.comment.";
/** Each tab keeps its own, so that none writes over another's. */
const newName = (slug: string) => `${DRAFTS}${slug}.${crypto.randomUUID()}`;
/** This device has comments of its own at the server. */
const COMMENTED = "clc.commented";
/** When a guest left, which the other tabs hear of. */
const LEFT = "clc.guest-left";

/** What the browser would not keep, by the same names, until the page is closed. */
const onlyHere = new Map<string, string>();
/** Goes up when the guest leaves. What was opened before writes nothing any more. */
let visit = 0;

const askToStay = (event: BeforeUnloadEvent) => {
  if ([...onlyHere.values()].some((one) => hasText(parsed(one)?.draft))) event.preventDefault();
};
window.addEventListener("beforeunload", askToStay);

/** Blocked storage is empty storage. */
function entries(): [string, string][] {
  const found = new Map<string, string>();
  try {
    for (let at = 0; at < localStorage.length; at++) {
      const name = localStorage.key(at);
      const value = name?.startsWith(DRAFTS) ? localStorage.getItem(name) : null;
      if (name !== null && value !== null) found.set(name, value);
    }
  } catch {
    // Only what is here.
  }
  for (const [name, value] of onlyHere) found.set(name, value);
  return [...found];
}

function store(name: string, value: string): boolean {
  onlyHere.delete(name);
  try {
    localStorage.setItem(name, value);
    return true;
  } catch {
    onlyHere.set(name, value);
    return false;
  }
}

function remove(name: string): void {
  onlyHere.delete(name);
  try {
    localStorage.removeItem(name);
  } catch {
    // It is not there either.
  }
}

function parsed(value: string): Kept | null {
  try {
    const kept = JSON.parse(value) as Partial<Record<keyof Kept, unknown>> | null;
    const { at, draft } = kept ?? {};
    return typeof at === "number" && isDraft(draft) ? { at, draft } : null;
  } catch {
    return null;
  }
}

export const hasText = (draft: Draft | null | undefined): boolean => Boolean(draft?.said.trim());

/** The one to go on with: with a comment in it if there is one, and of those the newest. */
function newest(slug: string): { name: string; value: string; draft: Draft } | null {
  const found = entries()
    .filter(([name]) => name.startsWith(`${DRAFTS}${slug}.`))
    .flatMap(([name, value]) => {
      const kept = parsed(value);
      return kept === null ? [] : [{ name, value, ...kept }];
    });
  found.sort(
    (one, other) => Number(hasText(other.draft)) - Number(hasText(one.draft)) || other.at - one.at,
  );
  return found[0] ?? null;
}

export const readDraft = (slug: string): Draft | null => newest(slug)?.draft ?? null;

/** The guest does not want it any more. */
export function deleteDraft(slug: string): void {
  const found = newest(slug);
  if (found !== null) remove(found.name);
}

// --- for whoever leaves

/** Whether a comment on any part is not sent. */
export const hasDrafts = (): boolean =>
  entries().some(([, value]) => hasText(parsed(value)?.draft));

export function hasCommented(): boolean {
  if (onlyHere.has(COMMENTED)) return true;
  try {
    return localStorage.getItem(COMMENTED) !== null;
  } catch {
    return false;
  }
}

export const noteCommented = (): void => {
  store(COMMENTED, "1");
};

/** Of all parts, so that the next guest on this device finds nothing. */
export function forgetComments(): void {
  visit += 1;
  for (const [name] of entries()) remove(name);
  remove(COMMENTED);
  store(LEFT, String(Date.now()));
  onlyHere.clear();
}

/** Tells of a guest who left in another tab. Returns the way to stop. */
export function onLeftElsewhere(tell: () => void): () => void {
  const hear = ({ key, newValue }: StorageEvent) => {
    if (key !== LEFT || newValue === null) return;
    visit += 1;
    onlyHere.clear();
    tell();
  };
  window.addEventListener("storage", hear);
  return () => {
    window.removeEventListener("storage", hear);
  };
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

type Change = Partial<Omit<Draft, "key">>;

const newDraft = (): Draft => ({
  ...{ key: crypto.randomUUID(), about: null, said: "", name: null },
  ...{ isOpen: false, mayHaveArrived: false },
});

/** The draft for a part, and how it changes. */
export function useDraft(slug: string) {
  const [began] = useState(() => ({ visit, name: newName(slug), from: newest(slug) }));
  const [draft, setDraft] = useState(() => began.from?.draft ?? newDraft());
  const [isKept, setKept] = useState(() => began.from === null || !onlyHere.has(began.from.name));
  // As it is now, also for what goes on after an answer of the server.
  const latest = useRef(draft);

  /** It has taken the place of the one it was opened from, unless another tab went on with that. */
  const removeFormer = () => {
    const { from } = began;
    if (
      from !== null &&
      entries().some(([name, value]) => name === from.name && value === from.value)
    )
      remove(from.name);
  };
  const set = (next: Draft): Draft => {
    latest.current = next;
    setDraft(next);
    if (began.visit !== visit) return next;
    // Nothing typed is nothing to keep, and the words were only chosen.
    const isEmpty = !hasText(next) && !next.name?.trim();
    if (isEmpty) remove(began.name);
    const isStored = isEmpty || store(began.name, JSON.stringify({ at: Date.now(), draft: next }));
    setKept(isStored);
    // One that the browser kept stays there as long as this one is not.
    if (isStored || (began.from !== null && onlyHere.has(began.from.name))) removeFormer();
    return next;
  };
  const change = (what: Change): Draft => {
    const last = latest.current;
    // The server may have it as it was, and would not take another text for the same comment.
    const isAnother = "about" in what || "said" in what || "name" in what;
    return set(
      last.mayHaveArrived && isAnother
        ? { ...last, ...what, key: crypto.randomUUID(), mayHaveArrived: false }
        : { ...last, ...what },
    );
  };
  return {
    draft,
    /** False if it is lost when the page is closed. */
    isKept,
    change,
    /** The server has its key with another text. This one is a comment of its own. */
    renewKey: () => set({ ...latest.current, key: crypto.randomUUID() }),
    /** The server has it, and the next one begins. */
    sent: () => {
      if (began.visit === visit) noteCommented();
      set(newDraft());
    },
  };
}
