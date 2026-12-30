/** The way through the photos that have no caption, one after another, in the order of the wall. */

import type { Short } from "./types";
import { hasCaption } from "./words";

/** With words, only through those that have them. */
export const toCaptions = (words = "") =>
  `/photos/captions${words.trim() === "" ? "" : `?words=${encodeURIComponent(words.trim())}`}`;

/** Those that can be looked at, and wait for one. */
export const withoutCaption = (photos: readonly Short[]) =>
  photos.filter((photo) => !photo.removed && photo.state === "ready" && !hasCaption(photo));

// The wall has the newest first, so that what comes after a photo has a lower number. That holds
// also for one that has its caption by now, or is gone.

/** Where to begin: at the one where the person was, or at the first after it, or at the first. */
export const firstFrom = (left: readonly Short[], last: number | null): number | null =>
  (last === null ? undefined : left.find(({ id }) => id <= last))?.id ?? left[0]?.id ?? null;

export const nextAfter = (left: readonly Short[], at: number): number | null =>
  left.find(({ id }) => id < at)?.id ?? null;

/** Also one that was seen on this way, and may have its caption since. */
export const beforeIt = (
  photos: readonly Short[],
  left: readonly Short[],
  seen: ReadonlySet<number>,
  at: number,
): number | null => {
  const its = new Set(left.map(({ id }) => id));
  return photos.findLast(({ id }) => id > at && (its.has(id) || seen.has(id)))?.id ?? null;
};

/** The people to offer: of the last one seen with any, or else of the nearest before it. */
export function peopleBefore(
  photos: readonly Short[],
  trail: readonly number[],
  at: number,
): number[] {
  const known = new Map(photos.map((one) => [one.id, one.people]));
  const seen = trail.findLast((id) => id !== at && (known.get(id)?.length ?? 0) > 0);
  if (seen !== undefined) return known.get(seen) ?? [];
  return photos.findLast(({ id, people }) => id > at && people.length > 0)?.people ?? [];
}
