import { browserDrafts } from "./drafts";
import { browserLocks } from "./locks";

/** Where unsent words are kept. The tests put something else here. */
export const browser = { drafts: browserDrafts, locks: browserLocks };
