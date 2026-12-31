/** What is said of a photo. */

import { yearWords } from "../sources/words";
import type { Caption, Photo, Short } from "./types";

export const captionWords = (caption: Caption) => caption.map(({ text }) => text).join("");

/** As many of the caption as the list has: WORDS_LENGTH in server/clcbook/photos/store.py. */
const WORDS_LENGTH = 200;

/** A photo as the list has it, so that it need not be read again after each change. */
export function shortOf(photo: Photo): Short {
  const { id, revision, credit, place_id, people, state, problem, removed } = photo;
  const { width, height, file_name, file, taken, caption } = photo;
  const year = /\d{4}/.exec(yearWords(taken ?? undefined))?.[0];
  return {
    ...{ id, revision, credit, place_id, people, state, problem, removed },
    ...{ width, height, file_name, file },
    words: Array.from(captionWords(caption)).slice(0, WORDS_LENGTH).join(""),
    ...{ dated: taken !== null, permitted: photo.permission !== "" },
    year: year === undefined ? null : Number(year),
  };
}

export const hasCaption = ({ words }: Pick<Short, "words">) => words.trim() !== "";

/** Where the drive or the machine was in the way, and not the photo. */
export const canTryAgain = ({ state, problem }: Pick<Short, "state" | "problem">) =>
  problem !== null &&
  (state === "waits" || problem === "photo_too_large" || problem === "photo_unreadable");

/** In the room that a photo has on the wall. Its own page says more: see photoMessage. */
export function whyNotShown(problem: string | null): string {
  switch (problem) {
    case "photo_damaged":
      return "Its file is damaged";
    case "photo_too_large":
      return "It is too large to be shown";
    case "photo_raw":
      return "It is a raw file from a camera";
    case "no_room":
      return "There is no room left on the server’s drive";
    default:
      return "The server could not read it";
  }
}
