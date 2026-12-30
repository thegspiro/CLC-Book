/** What the server says about PDFs, Word files, and the file of everything: see server/clcbook/exports/routes.py. */

/** What can be made of the whole book instead of all of it. */
export type Only = "bibliography" | "index";

/** What can be made of what is chosen. The editing draft is a PDF. */
export type Kind = "draft" | "word";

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
  /** Of a PDF only: those of a Word file only Word knows. */
  pages: number | null;
  bytes: number | null;
  notices: string[];
  may_delete: boolean;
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
}

/** What can be changed of how the book looks. */
export interface BookLook {
  look: string;
  page_size: string;
  title: string;
  subtitle: string;
  author: string;
}

export interface BookLayout extends BookLook {
  looks: string[];
  page_sizes: string[];
}

/** The pieces a file is made of. Null is the whole book. */
export type Scope = readonly number[] | null;

/** What the server is asked for. `only` goes with the whole book, and is left out without it. */
export const askedFor = (scope: Scope, only: Only | null) => ({
  piece_ids: scope,
  ...(only === null ? {} : { only }),
});
