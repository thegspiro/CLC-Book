/** Finding photos: by any words that belong to them, and by what they still lack. */

import { plain } from "../subjects/search";
import type { Subject } from "../subjects/types";
import type { Short, Used } from "./types";
import { hasCaption } from "./words";

export const filters = [
  ...(["all", "no_caption", "in_book", "not_used", "prepared", "faulty", "removed"] as const),
] as const;
export type Filter = (typeof filters)[number];

export const filterLabels: Record<Filter, string> = {
  all: "All photos",
  no_caption: "Missing a caption",
  in_book: "In the book",
  not_used: "Not used yet",
  prepared: "Being prepared",
  faulty: "Cannot be shown",
  removed: "Removed",
};

const fits: Record<Filter, (photo: Short, used: Used) => boolean> = {
  all: () => true,
  no_caption: (photo) => !hasCaption(photo),
  in_book: ({ id }, used) => used[id] !== undefined,
  not_used: ({ id }, used) => used[id] === undefined,
  prepared: ({ state }) => state === "waits",
  faulty: ({ state }) => state === "faulty",
  removed: () => true,
};

/** `used` is null until it is known where they stand. Then none is in the book, or not in it. */
export const filtered = (photos: readonly Short[], filter: Filter, used: Used | null): Short[] =>
  used === null && (filter === "in_book" || filter === "not_used")
    ? []
    : photos.filter(
        (photo) => photo.removed === (filter === "removed") && fits[filter](photo, used ?? {}),
      );

/** All the names that each record can be found by. */
export function namesOf(subjects: readonly Subject[] | null): ReadonlyMap<number, string> {
  return new Map(
    subjects?.map(({ id, name, others }) => [
      id,
      [name, ...others.map((other) => other.name)].join(" "),
    ]),
  );
}

/** What a photo is found by. Made once for all, as it is looked through at every key. */
export function indexed(
  photos: readonly Short[],
  names: ReadonlyMap<number, string>,
): ReadonlyMap<number, string> {
  return new Map(
    photos.map((photo) => {
      const { id, words, credit, year, file_name, people, place_id } = photo;
      const its = [...people, place_id ?? 0].map((one) => names.get(one) ?? "");
      return [id, plain([words, credit, year ?? "", file_name, ...its].join(" "))];
    }),
  );
}

/** Those that have every one of these words somewhere, in the order in which they are given. */
export function searchPhotos(
  photos: readonly Short[],
  words: string,
  index: ReadonlyMap<number, string>,
): Short[] {
  const wanted = plain(words)
    .split(" ")
    .filter((word) => /[\p{L}\p{N}]/u.test(word));
  return photos.filter(({ id }) => wanted.every((word) => index.get(id)?.includes(word)));
}
