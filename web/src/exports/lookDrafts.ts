/**
 * What was changed of the look and not saved, for whom it belongs to. It is here for as long as the
 * page is open: when someone else signs in the page is not loaded anew, and only its screens go.
 * Only what was changed is kept, so that it takes nothing back that the other one has saved.
 */

import type { BookLook } from "./types";

const looks = new Map<string, Partial<BookLook>>();

/** Whether anything of anybody would be gone if the page were loaded again. */
export const holdsLooks = (): boolean => looks.size > 0;

/** Its own page asks too, but may have gone meanwhile. */
const askToStay = (event: BeforeUnloadEvent) => {
  if (holdsLooks()) event.preventDefault();
};

export const lookOf = (user: string): Partial<BookLook> | null => looks.get(user) ?? null;
export const keepLook = (user: string, look: Partial<BookLook>): void => {
  looks.set(user, look);
  window.addEventListener("beforeunload", askToStay); // and it stays there
};
/** What is saved now is not waiting any more, and the rest still is. */
export const settleLook = (user: string, saved: BookLook): void => {
  const waiting = Object.entries(looks.get(user) ?? {}).filter(
    ([name, value]) => saved[name as keyof BookLook] !== value,
  );
  if (waiting.length > 0) looks.set(user, Object.fromEntries(waiting));
  else looks.delete(user);
};
export const dropLook = (user: string): void => {
  looks.delete(user);
};
export const forgetLooks = (): void => {
  looks.clear();
};
