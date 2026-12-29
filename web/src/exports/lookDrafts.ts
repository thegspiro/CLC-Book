/**
 * What was changed of the look and not saved, for whom it belongs to. It is here for as long as the
 * page is open: when someone else signs in the page is not loaded anew, and only its screens go.
 * Only what was changed is kept, so that it takes nothing back that the other one has saved.
 */

import type { BookLook } from "./types";

const looks = new Map<string, Partial<BookLook>>();

export const lookOf = (user: string): Partial<BookLook> | null => looks.get(user) ?? null;
export const keepLook = (user: string, look: Partial<BookLook>): void => {
  looks.set(user, look);
};
export const dropLook = (user: string): void => {
  looks.delete(user);
};
export const forgetLooks = (): void => {
  looks.clear();
};
