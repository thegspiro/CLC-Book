/** Bringing an earlier version back, or naming the present text, with no word of it left behind. */

import { api, ApiError } from "../api";
import { codeOf } from "../session";
import type { Desks } from "./desks";
import type { PieceText, Version } from "./types";

/** The last words are still only in this window or on this device. */
export const NOT_SAVED = "words_not_saved";
/** So long the last words may take to be saved before it is given up. */
const SAVE_MS = 10_000;

const inTime = async <T>(work: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new ApiError(0, NOT_SAVED));
    }, SAVE_MS);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
};

/** Waits until what was written here is on the server, in the text or as a version, or throws. */
export async function settled(desks: Desks, id: number): Promise<void> {
  const open = desks.here(id);
  if (open === undefined) return;
  // It is not shown any more, and goes when its words are safe.
  await inTime(desks.close(open));
  if (desks.here(id) === open) throw new ApiError(0, NOT_SAVED);
}

export interface Restored {
  /** The text that was there before, or null if it was the same already. */
  kept: Version | null;
}

/**
 * The piece is opened for it, as for writing. So whatever this device still has of it goes into
 * the text first, and is in the version that the server keeps. No other window can save meanwhile,
 * and an older text that is sent later is refused, and becomes a version too.
 *
 * Throws `open_elsewhere` if it is open in another place and `take` is false.
 */
export async function restore(
  desks: Desks,
  id: number,
  version_id: number,
  take: boolean,
): Promise<Restored> {
  await settled(desks, id);
  const { desk } = await desks.open(id, take);
  // Or it would be closed as soon as it is saved.
  desk.watcher = () => undefined;
  try {
    if (!(await inTime(desk.saver.flush()))) throw new ApiError(0, NOT_SAVED);
    const { token } = desk;
    const found = await api.post<PieceText & Restored>(`/pieces/${id}/restore`, {
      ...{ version_id, token },
    });
    return { kept: found.kept };
  } finally {
    desk.watcher = null;
    // Waited for, so that it does not say that it is open in this very window.
    await inTime(desks.close(desk)).catch(() => undefined);
  }
}

/** Whether nobody can tell if it was done. */
export const isUnknown = (cause: unknown) =>
  cause instanceof ApiError &&
  codeOf(cause) !== NOT_SAVED &&
  (cause.status === 0 || (cause.status >= 500 && cause.code !== "busy"));
