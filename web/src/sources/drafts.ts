/**
 * What someone has typed for a source and not saved, kept in this browser for them. Each form that
 * is typed in keeps its own, also if another window has the same source open.
 */

import { recall, remember } from "../stored";
import { newId } from "../writing/ids";
import type { Form } from "./form";
import { kinds } from "./kinds";

export interface Draft {
  /**
   * What it is kept under. For a new source it is also sent along: the same again means the same
   * source, so that it is made only once.
   */
  key: string;
  /** The id of the source, or null for a new one. */
  source: number | null;
  form: Form;
  /** The revision that was on the screen when it was typed. Null for a new source. */
  revision: number | null;
  /** When it was last typed in. */
  at: number;
}

const nameOf = (key: string) => `source-draft.${key}`;

/** What the browser would not keep, by person and key, for as long as the page is open. */
const onlyHere = new Map<string, Draft>();
const placeOf = (user: string, key: string) => `${user} ${key}`;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isNumberOrNull = (value: unknown) => value === null || typeof value === "number";

/** Whether it is what this file wrote, and not of an older version of it, or cut off. */
function isDraft(value: unknown): value is Draft {
  if (!isObject(value) || !isObject(value.form) || typeof value.key !== "string") return false;
  const { kind, text, names, dates, note, always_listed } = value.form;
  return (
    isNumberOrNull(value.revision) &&
    isNumberOrNull(value.source) &&
    typeof value.at === "number" &&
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

export function draftBy(user: string, key: string): Draft | null {
  const stored = recall(nameOf(key), user);
  return onlyHere.get(placeOf(user, key)) ?? (isDraft(stored) ? stored : null);
}

/** Keeps it in place of the one before. Returns whether the browser has kept it. */
export function keepDraft(user: string, draft: Draft): boolean {
  const { key } = draft;
  remember(nameOf(key), user, draft);
  // Asked for again, as remember() says nothing about a browser that keeps nothing.
  const isKept = JSON.stringify(recall(nameOf(key), user)) === JSON.stringify(draft);
  if (isKept) onlyHere.delete(placeOf(user, key));
  else onlyHere.set(placeOf(user, key), draft);
  return isKept;
}

export function dropDraft(user: string, key: string): void {
  remember(nameOf(key), user, null);
  onlyHere.delete(placeOf(user, key));
}

function storedNames(): string[] {
  try {
    return Object.keys(localStorage);
  } catch {
    return []; // blocked
  }
}

/** Everything that this person has typed and not saved, in any window, the last one first. */
export function draftsOf(user: string): Draft[] {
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
}

/** Whether some of it would be lost with this window. */
export const isOnlyHere = (user?: string): boolean =>
  [...onlyHere.keys()].some((place) => user === undefined || place.startsWith(placeOf(user, "")));

export const forgetHere = (): void => {
  onlyHere.clear();
};

export const newKey = newId;
