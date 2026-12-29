import { browserDrafts, type Draft } from "./drafts";
import { browserLocks } from "./locks";

/** Where unsent words are kept. The tests put something else here. */
export const browser = { drafts: browserDrafts, locks: browserLocks };

/**
 * What the drafts did not take, of whoever has written in this window. It is here, and not with
 * the page, so that signing out or another person signing in does not lose it.
 */
export const onlyHere = new Map<string, Draft>();
