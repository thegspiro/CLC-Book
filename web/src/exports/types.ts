/** What the server says about PDFs: see server/clcbook/exports/routes.py. */

export interface Pdf {
  id: number;
  layout: "draft";
  state: "waiting" | "running" | "done" | "failed";
  error: string | null;
  created_at: string;
  by: string | null;
  /** The book's, when it was asked for. */
  title: string;
  /** Null for the whole book. */
  pieces: { id: number; title: string }[] | null;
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
  /** Null for the title page. */
  piece_id: number | null;
  heading_id: string | null;
  title: string;
  excerpt: string;
}

export interface Check {
  code: string;
  /** Of all places. `places` has at most the first 50. */
  count: number;
  places: CheckPlace[];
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

/** The pieces a PDF is made of. Null is the whole book. */
export type Scope = readonly number[] | null;
