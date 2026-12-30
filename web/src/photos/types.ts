/** Photos as the server sends them. */

import type { SourceDate } from "../sources/types";
import type { Caption } from "../writing/photos/shape";

export type { Caption };

/** What is written about a photo by hand, and kept at every change. */
export interface Content {
  caption: Caption;
  credit: string;
  taken: SourceDate | null;
  place_id: number | null;
  people: number[];
  permission: string;
  /** Never printed. */
  note: string;
}

interface About {
  id: number;
  revision: number;
  file_name: string;
  /** In pixels, upright. Null until the server has read the file. */
  width: number | null;
  height: number | null;
  /** Its smaller copies are still to be made, are there, or cannot be made. */
  state: "waits" | "ready" | "faulty";
  /** The code of why it cannot be shown. */
  problem: string | null;
  removed: boolean;
}

export interface Photo extends Content, About {
  updated_at: string;
}

/** What the list has of a photo. */
export interface Short extends About {
  /** The beginning of its caption, without looks. */
  words: string;
  credit: string;
  year: number | null;
  place_id: number | null;
  people: number[];
}

export interface Added {
  photo: Photo;
  /** The same file was in the library already. */
  was_there: boolean;
}

/** How a photo was before a change. */
export interface Version extends Content {
  revision: number;
  created_at: string;
  by: string | null;
}

/** By the number of each photo, where it stands in the texts. */
export type Used = Record<
  number,
  { piece_id: number; block_id: string; section_id: string | null }[]
>;
