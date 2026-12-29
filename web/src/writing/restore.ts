/** Bringing an earlier version back, or naming the present text, with no word of it left behind. */

import { ApiError, apiFor } from "../api";
import { messageFor } from "../messages";
import { codeOf } from "../session";
import { NOT_SAVED, type Desks } from "./desks";
import type { PieceText, Version } from "./types";

/** So long the last words may take to be saved before it is given up. */
const SAVE_MS = 10_000;

/** Waits until what was written here is on the server, in the text or as a version, or throws. */
export async function settled(desks: Desks, id: number): Promise<void> {
  const open = desks.here(id);
  if (open === undefined) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // It is not shown any more, and goes when its words are safe.
  await Promise.race([
    desks.close(open),
    new Promise((resolve) => (timer = setTimeout(resolve, SAVE_MS))),
  ]);
  clearTimeout(timer);
  // It can still be there with nothing left to send, as closing it takes a while too.
  if (desks.here(id) === open && !open.saver.isSent()) throw new ApiError(0, NOT_SAVED);
}

/** The server was asked, and nobody can tell whether it did it. */
export class Unsure extends ApiError {}

export interface Restored {
  /** The text that was there before, or null if it was the same already. */
  kept: Version | null;
}

/**
 * The piece is opened for it, as for writing. So whatever this device still has of it goes into
 * the text first, and is in the version that the server keeps. No other window can save meanwhile,
 * and an older text that is sent later is refused, and becomes a version too.
 *
 * It is done for `userKey`, also if someone else has signed in meanwhile: the server then refuses.
 * Throws `open_elsewhere` if it is open in another place and `take` is false.
 */
export async function restore(
  desks: Desks,
  userKey: string,
  id: number,
  version_id: number,
  take: boolean,
): Promise<Restored> {
  let isAsked = false as boolean; // changed in a function, which the types do not see
  try {
    return await desks.replaceText(id, take, async (token) => {
      isAsked = true;
      const { kept } = await apiFor(userKey).post<PieceText & Restored>(`/pieces/${id}/restore`, {
        version_id,
        token,
      });
      return { kept };
    });
  } catch (cause) {
    const code = codeOf(cause);
    const status = cause instanceof ApiError ? cause.status : 500;
    if (isAsked && (status === 0 || (status >= 500 && code !== "busy")))
      throw new Unsure(status, code);
    throw cause;
  }
}

/** `what` is the version, or the piece, as the beginning of a sentence. */
export function notRestored(what: string, cause: unknown): string {
  const code = codeOf(cause);
  if (code === NOT_SAVED)
    return "Your last words in this text are not saved yet, so nothing was restored. They are kept, and are sent as soon as the server can be reached. Then try again.";
  const why = ["open_elsewhere", "moved_elsewhere"].includes(code)
    ? "It is open in another place. Try again to take over from there."
    : messageFor(code);
  return `${what} ${cause instanceof Unsure ? "may not have been" : "was not"} restored. ${why}`;
}
