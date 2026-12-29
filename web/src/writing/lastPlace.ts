import { recall, remember } from "../stored";

/** The piece that was written in last on this device, and where in it the cursor was. */
export interface LastPlace {
  piece: number;
  position: number;
  /** Of the text that the position is in, as the server had it last, and how long that text was. */
  revision: number;
  size: number;
}

const NAME = "write.last";

const isWhole = (one: unknown): one is number => Number.isSafeInteger(one);

/** One without a position is from before there was a revision with it, and leads to the piece. */
export function lastPlace(
  userKey: string,
): LastPlace | (Pick<LastPlace, "piece"> & { position?: never }) | null {
  const stored = recall(NAME, userKey);
  if (typeof stored !== "object" || stored === null) return null;
  const { piece, position, revision, size } = stored as Record<string, unknown>;
  if (!isWhole(piece)) return null;
  if (!isWhole(position) || !isWhole(revision) || !isWhole(size)) return { piece };
  return { piece, position: Math.max(0, position), revision, size };
}

/**
 * Where the cursor was in this text, or null if that was in another one. The last words may have
 * been saved after the place was noted, which makes the revision one more, but not the text longer.
 */
export function placeIn(
  userKey: string,
  { piece, revision, size }: Omit<LastPlace, "position">,
): number | null {
  const last = lastPlace(userKey);
  if (last?.piece !== piece || last.position === undefined || last.size !== size) return null;
  const isSame = last.revision === revision || last.revision === revision - 1;
  return isSame && last.position <= size ? last.position : null;
}

export const keepPlace = (userKey: string, place: LastPlace) => {
  remember(NAME, userKey, place);
};

/** Where "/" and "/write" lead to now. */
export function lastPath(userKey: string): string {
  const last = lastPlace(userKey);
  return last === null ? "/outline" : `/write/${last.piece}`;
}

/** When the piece is no longer there. */
export function forgetPlace(userKey: string, piece: number): void {
  if (lastPlace(userKey)?.piece === piece) remember(NAME, userKey, null);
}
