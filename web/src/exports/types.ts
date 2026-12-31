/** What the server says about PDFs, Word files, and the file of everything: see server/clcbook/exports/routes.py. */

/** What can be made of the whole book instead of all of it. */
export type Only = "bibliography" | "index" | "photos";

/** What can be made of what is chosen. The editing draft and the reading copy are PDFs. */
export type Kind = "draft" | "reading" | "word";

/** What the people in it are called, if any of them has a published name. */
export type Names = "published" | "real";

/** A PDF, a Word file, or one zip file with everything, which only an admin gets to see. */
export interface Pdf {
  id: number;
  layout: Kind | "everything";
  state: "waiting" | "running" | "done" | "failed";
  error: string | null;
  created_at: string;
  by: string | null;
  /** The book's, when it was asked for. */
  title: string;
  /** Null for the whole book, and for what `only` names. */
  pieces: { id: number; title: string }[] | null;
  only: Only | null;
  /** Of everything: the originals of the photos were left out. */
  without_photos?: boolean;
  /** Null if nobody had a published name then, or it was made before there were any. */
  names: Names | null;
  /** Of a PDF only: those of a Word file only Word knows. */
  pages: number | null;
  bytes: number | null;
  notices: string[];
  may_delete: boolean;
}

/** About how large the file of everything will be, in bytes. */
export interface SizeOfAll {
  bytes: number;
  photos: number;
  /** How much of it their originals are. */
  photo_bytes: number;
  /** What the drive has for it. */
  room: number;
}

export interface PdfList {
  exports: Pdf[];
  /** One waits, and nothing seems to make it. For a moment this can be so between two of them. */
  stalled: boolean;
}

export interface CheckPlace {
  /** Null for what is only in the bibliography or the index, and for the title page. */
  piece_id: number | null;
  heading_id: string | null;
  /** The source it is about, if it is about one. */
  source_id: number | null;
  /** The person, place, or thing it is about, if it is about one. */
  subject_id: number | null;
  /** The photo to be changed in the library, if it is not the text that has to be. */
  photo_id?: number | null;
  /** The piece's, or without a piece that of what it is about. */
  title: string;
  excerpt: string;
}

export interface Check {
  code: string;
  /** Of all places. `places` has at most the first 50. */
  count: number;
  places: CheckPlace[];
}

export interface Looked {
  checks: Check[];
  /** Something in the book is tagged for the index, whatever was chosen. */
  has_index: boolean;
  /** A photo is in the book. */
  has_photos: boolean;
  /** How many people have a published name. */
  published: number;
}

/** What can be changed of how the book looks. */
export interface BookLook {
  look: string;
  page_size: string;
  title: string;
  subtitle: string;
  author: string;
  /** At the front of a whole book in which names were changed. */
  names_note: string;
}

export interface BookLayout extends BookLook {
  looks: string[];
  page_sizes: string[];
}

/** The pieces a file is made of. Null is the whole book. */
export type Scope = readonly number[] | null;

/** What the server is asked for. `only` goes with the whole book, and is left out without it.
 * Without `names`, the server takes the published ones. */
export const askedFor = (scope: Scope, only: Only | null, names: Names) => ({
  piece_ids: scope,
  ...(only === null ? {} : { only }),
  ...(names === "published" ? {} : { names }),
});
