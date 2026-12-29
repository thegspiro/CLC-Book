/** What someone has typed for a source and not saved, kept in this browser for them. */

import { recall, remember } from "../stored";
import { newId } from "../writing/ids";
import type { Form } from "./form";
import { kinds } from "./kinds";

export interface Draft {
  form: Form;
  /** The revision that was on the screen when it was typed. Null for a new source. */
  revision: number | null;
  /** For a new source: the same again for the same source, so that it is made only once. */
  key: string;
}

/** A source by its id, or the one that is being added. */
export type Slot = number | "new";

const STORE = "source-drafts";
type Kept = Record<string, Draft>;

/** What the browser would not keep, by person and slot, for as long as the page is open. */
const onlyHere = new Map<string, Draft>();
const nameOf = (user: string, slot: Slot) => `${user} ${slot}`;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether it is what this file wrote, and not of an older version of it, or cut off. */
function isDraft(value: unknown): value is Draft {
  if (!isObject(value) || !isObject(value.form) || typeof value.key !== "string") return false;
  const { kind, text, names, dates, note, always_listed } = value.form;
  return (
    (value.revision === null || typeof value.revision === "number") &&
    typeof kind === "string" &&
    Object.hasOwn(kinds, kind) &&
    [text, dates].every(
      (part) => isObject(part) && Object.values(part).every((one) => typeof one === "string"),
    ) &&
    isObject(names) &&
    Object.values(names).every(
      (list) =>
        Array.isArray(list) &&
        list.every(
          (name) =>
            isObject(name) &&
            [name.id, name.first, name.last, name.whole].every((one) => typeof one === "string"),
        ),
    ) &&
    typeof note === "string" &&
    typeof always_listed === "boolean"
  );
}

function read(user: string): Kept {
  const stored = recall(STORE, user);
  if (!isObject(stored)) return {};
  return Object.fromEntries(
    Object.entries(stored).filter((entry): entry is [string, Draft] => isDraft(entry[1])),
  );
}

export function draftFor(user: string, slot: Slot): Draft | null {
  return onlyHere.get(nameOf(user, slot)) ?? read(user)[slot] ?? null;
}

/** Keeps it, or with null forgets it. Returns whether the browser has kept it. */
export function keepDraft(user: string, slot: Slot, draft: Draft | null): boolean {
  const others = Object.entries(read(user)).filter(([name]) => name !== `${slot}`);
  const all = draft === null ? others : [...others, [slot, draft]];
  remember(STORE, user, all.length === 0 ? null : Object.fromEntries(all));
  // Asked for again, as remember() says nothing about a browser that keeps nothing.
  const isKept = isAsKept(user, slot, draft);
  if (draft === null || isKept) onlyHere.delete(nameOf(user, slot));
  else onlyHere.set(nameOf(user, slot), draft);
  return isKept;
}

/** Whether the browser has just this. Another window may have put something else in its place. */
export const isAsKept = (user: string, slot: Slot, draft: Draft | null): boolean =>
  JSON.stringify(read(user)[slot] ?? null) === JSON.stringify(draft);

/** Everything that this person has typed and not saved. */
export function draftSlots(user: string): Slot[] {
  const here = [...onlyHere.keys()]
    .filter((name) => name.startsWith(`${user} `))
    .map((name) => name.slice(user.length + 1));
  return [...new Set([...Object.keys(read(user)), ...here])].map((slot) =>
    slot === "new" ? slot : Number(slot),
  );
}

/** Whether some of it would be lost with this window. */
export const isOnlyHere = (user?: string): boolean =>
  [...onlyHere.keys()].some((name) => user === undefined || name.startsWith(`${user} `));

export const forgetHere = (): void => {
  onlyHere.clear();
};

export const newKey = newId;
