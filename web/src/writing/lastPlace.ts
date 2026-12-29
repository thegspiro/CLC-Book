import { recall, remember } from "../stored";

/** The piece that was written in last on this device, and where in it the cursor was. */
export interface LastPlace {
  piece: number;
  position: number;
}

const NAME = "write.last";

export function lastPlace(userKey: string): LastPlace | null {
  const stored = recall(NAME, userKey);
  if (typeof stored !== "object" || stored === null) return null;
  const { piece, position } = stored as Record<string, unknown>;
  if (!Number.isSafeInteger(piece) || !Number.isSafeInteger(position)) return null;
  return { piece: piece as number, position: Math.max(0, position as number) };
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
