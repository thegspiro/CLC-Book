/** The pictures of a Word file on their way into the library and into the texts. */

import { isSmall } from "../writing/photos/shape";
import { titled } from "../writing/tree";
import type { OpenPiece } from "../mentions/types";
import type { ImportServer } from "./server";
import type { WordFile } from "./indexMarks";

/** Why one gets no place in a text, or none in the library: server/clcbook/transfer/photos.py. */
type Why = "note" | "trash" | "gone" | "removed" | "kind" | "file";

export interface WordPhoto {
  n: number;
  /** What its chapter was called in Word. */
  was_in: string;
  /** Words of the lines beside it in Word. */
  before: string;
  after: string;
  caption: string;
  credit: string;
  /** By a browser, from the file of the import. */
  can_be_shown: boolean;
  is_cropped: boolean;
  /** How large it stands in the text. */
  size: "half" | "text";
  /** Of the file that its photo has now, or else of the one in Word. */
  width: number | null;
  height: number | null;
  photo_id: number | null;
  file: string | null;
  /** Where it is or would be. */
  piece: { id: number; title: string; chapter: number | null } | null;
  why: Why | null;
  is_there: boolean;
  was_taken_out: boolean;
}

export interface WordPhotos extends WordFile {
  pictures: WordPhoto[];
  /** That wait for some, and are open for writing. */
  open: OpenPiece[];
  /** That have some in their text already, and are open for writing. */
  open_with_photos: OpenPiece[];
}

/** As many as the server copies for one request: MOST_FILES in server/clcbook/transfer/routes.py. */
const AT_ONCE = 20;

/** Which of them it could not take. What is done stays done if a later group fails. */
export async function intoLibrary(
  server: ImportServer,
  file: number,
  numbers: readonly number[],
  onDone: (done: number) => void,
): Promise<Set<number>> {
  const without = new Set<number>();
  for (let at = 0; at < numbers.length; at += AT_ONCE) {
    const some = numbers.slice(at, at + AT_ONCE);
    for (const n of (await server.intoLibrary(file, some)).without) without.add(n);
    onDone(at + some.length);
  }
  return without;
}

/** Whether there is anything left to do with it. */
export function canGo({ is_there, why, photo_id }: WordPhoto): boolean {
  if (is_there || why === "removed" || why === "kind" || why === "file") return false;
  return why === null || photo_id === null;
}

/** Null if nobody knows. */
export const isSharp = ({ size, width, height }: Pick<WordPhoto, "size" | "width" | "height">) =>
  width === null || height === null ? null : !isSmall(size, width, height);

export const nameOf = ({ caption, n }: WordPhoto) =>
  caption === "" ? `Picture ${n + 1}, no caption` : caption;

export const chapterOf = ({ title, chapter }: NonNullable<WordPhoto["piece"]>) =>
  chapter === null ? titled(title) : `${chapter}. ${titled(title)}`;

/** Why it is not put where it stood, and what can be done. */
export function whyWords(one: WordPhoto): string | null {
  const only =
    one.photo_id === null ? "So it goes into the library only." : "It is in the library.";
  const byHand = "You can put it into a chapter yourself.";
  switch (one.why) {
    case "note":
      return `It stood in a footnote, where no photo can be. ${only} ${byHand}`;
    case "trash":
      return `“${titled(one.was_in)}” is in the trash. ${only} Put the chapter back first, and it finds its place.`;
    case "gone":
      return `The lines beside it were changed or are gone, so its place cannot be found. ${only} ${byHand}`;
    case "removed":
      return "This photo was removed from the library. Put it back there first.";
    case "kind":
      return "It is a kind of drawing that cannot be a photo. It stays with the Word file.";
    case "file":
      return "Its file is not on the server any more.";
    case null:
      return one.was_taken_out && !one.is_there
        ? "It was taken out of the text. Choose it if you want it there again."
        : null;
  }
}
