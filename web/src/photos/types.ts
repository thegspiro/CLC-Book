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
  /** The code of why it cannot be shown. If it waits, of why it could not be done yet. */
  problem: string | null;
  removed: boolean;
  /** Which file it has now, for the address of its picture. */
  file: string;
}

/** A file that a photo had before it was given another one. */
export interface FormerFile {
  id: number;
  file_name: string;
  width: number | null;
  height: number | null;
  bytes: number;
  replaced_at: string;
  by: string | null;
  /** The photo that is put back if this file is used again. */
  hidden_photo_id: number | null;
}

/** One that was sent, that of another photo, or one that it had before. */
export type OtherFile = { upload_id: number } | { photo_id: number } | { file_id: number };

/** What the server found in a file before a photo gets it. */
export interface Look extends Pick<About, "state" | "problem" | "width" | "height" | "file"> {
  id: number;
  file_name: string;
  /** The photo of its own that has this file, and is hidden if this one gets it. */
  hides: number | null;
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
  /** Whether anything is written there, also a date without a year. */
  dated: boolean;
  permitted: boolean;
  place_id: number | null;
  people: number[];
}

/** What stands in the folder for photos on the server. Sizes are in bytes. */
export interface Folder {
  /** As it is called on the server. */
  folder: string;
  photos: number;
  /** Those that were not taken in yet, and their size. */
  new: number;
  bytes: number;
  /** With the smaller copies. */
  needed: number;
  free: number;
  fits: boolean;
}

/** One time that they were taken in. */
export interface FolderRun {
  state: "running" | "ended" | "stopped" | "failed";
  /** The code of why it failed. */
  problem: string | null;
  /** Null until they were counted. */
  files: number | null;
  done: number;
  new: number;
  there: number;
  not_taken: number;
  /** Those that are in, but end too early. */
  early: number;
  /** The first of those that were not taken in, and of these. */
  troubles: { name: string; problem: string }[];
  /** The damaged photos of files that came whole now. */
  replaced: { photo_id: number; name: string }[];
  started_at: string;
}

export interface Revised {
  id: number;
  revision: number;
}

/** The same for many photos at once. Only what is there is changed. */
export interface Fill {
  /** The same key again is the same change, and is not made twice. */
  key: string;
  photos: Revised[];
  set: Partial<Pick<Content, "credit" | "taken" | "place_id" | "permission">>;
  add_people?: number[];
  remove_people?: number[];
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
