/** Sources as the server sends them. The names of the fields are those of CSL, as in Zotero. */

export type Edition = "18" | "17";

export type Kind =
  | "book"
  | "chapter"
  | "journal"
  | "magazine"
  | "newspaper"
  | "letter"
  | "sermon"
  | "interview"
  | "church_record"
  | "archive"
  | "website"
  | "other";

export const textFields = [
  ...(["title", "container-title", "collection-title", "publisher", "publisher-place"] as const),
  ...(["edition", "volume", "issue", "page", "number", "number-of-volumes", "genre"] as const),
  ...(["medium", "event-title", "event-place", "archive", "archive_collection"] as const),
  ...(["archive_location", "archive-place", "DOI", "ISBN", "URL"] as const),
] as const;
export const nameFields = ["author", "editor", "translator", "recipient", "interviewer"] as const;
export const dateFields = ["issued", "accessed"] as const;

export type TextField = (typeof textFields)[number];
export type NameField = (typeof nameFields)[number];
export type DateField = (typeof dateFields)[number];
export type FieldName = TextField | NameField | DateField;

/** A person, or in `literal` a group. */
export interface Name {
  family?: string;
  given?: string;
  suffix?: string;
  "non-dropping-particle"?: string;
  "dropping-particle"?: string;
  literal?: string;
}

/** A day, a month, a year, or from one to another; or words that are none of these. */
export type SourceDate =
  | {
      "date-parts": number[][];
      /** 1 to 4, with spring first. */
      season?: number;
      circa?: boolean;
    }
  | { literal: string };

export type Fields = { [F in TextField]?: string } & { [F in NameField]?: Name[] } & {
  [F in DateField]?: SourceDate;
};

/** What of a source is written by hand, and kept at every change. */
export interface Content {
  kind: Kind;
  fields: Fields;
  /** Never printed. Null for a reviewer, who is not shown it. */
  note: string | null;
  /** In the bibliography even if nothing cites it. */
  always_listed: boolean;
}

export interface Source extends Content {
  id: number;
  revision: number;
  updated_at: string;
  removed: boolean;
}

/** How a source was before a change. */
export interface Version extends Content {
  revision: number;
  created_at: string;
  by: string | null;
}

/** Of GET /notes: what the text of a chapter or page cites, and where it still needs a source. */
export interface PieceNotes {
  id: number;
  revision: number;
  cited: {
    source_id: number;
    /** Of the footnotes that cite it under this heading. */
    count: number;
    /** Null before the first heading. */
    heading_id: string | null;
  }[];
  needed: {
    id: string;
    note: string;
    /** The end of the sentence before the place. */
    excerpt: string;
    heading_id: string | null;
  }[];
}
