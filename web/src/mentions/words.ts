import { counted } from "../writing/words";
import type { Spot } from "./types";

/** "3 places in 2 chapters", or in pieces if some are none. */
export function placesIn(spots: Spot[], total = spots.length): string {
  const pieces = new Map(spots.map(({ piece }) => [piece.id, piece.place]));
  const areChapters = [...pieces.values()].every((place) => place === "body");
  return `${counted(total, "place")} in ${counted(pieces.size, areChapters ? "chapter" : "piece")}`;
}
