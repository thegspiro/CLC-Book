/** The records of people, places, and things, as the server sends them. */

import type { SourceDate } from "../sources/types";

export const kinds = ["person", "place", "thing"] as const;
export const things = [
  ...(["organization", "event", "ministry", "publication", "subject", "other"] as const),
] as const;

export type Kind = (typeof kinds)[number];
export type Thing = (typeof things)[number];

export interface OtherName {
  name: string;
  /** Whether the index prints it, with "see" and the name of the record. */
  points: boolean;
  /** Of a person: what a book with published names prints instead of it. */
  published?: string;
}

export type FactKind =
  "born" | "died" | "role" | "address" | "in_use" | "used_for" | "date" | "place_now" | "other";

/** Something that is known of it. One without any words, date, or source is none. */
export interface Fact {
  id: string;
  kind: FactKind;
  words: string;
  from: SourceDate | null;
  to: SourceDate | null;
  /** The source that says so, and where in it. */
  source_id: number | null;
  pages: string;
}

/** Both are left out if nothing is known. */
export interface Facts {
  /** The long text: a biography, a history, or a description. */
  story?: string;
  rows?: Fact[];
}

/** What of a record is written by hand, and kept at every change. */
export interface Content {
  kind: Kind;
  /** What kind of thing. Null for a person or a place. */
  thing: Thing | null;
  /** In one line, as the index prints it: "Avery, Thomas". */
  name: string;
  /** What a book with published names calls this person. Left out like the facts: see below. */
  published?: string;
  others: OtherName[];
  /** Never printed. */
  note: string;
  /** Left out by whoever says nothing of them. Saving then leaves them as they are. */
  facts?: Facts;
}

export interface Subject extends Content {
  id: number;
  revision: number;
  updated_at: string;
  removed: boolean;
  /** The record that took this one up, which may itself be merged into another: see endOf. */
  merged_into: number | null;
}

/** `from_id` is this to `to_id`: their parent, or what the words say, as "godmother of". */
export interface FamilyLink {
  id: number;
  from_id: number;
  to_id: number;
  kind: "parent" | "spouse" | "sibling" | "other";
  /** Only for "other". */
  words: string;
}

/** A link as it was made. One of the two may be merged into another since. */
export type StoredLink = Omit<FamilyLink, "id">;

/** The tags of one text, in its order. */
export interface TaggedPiece {
  piece_id: number;
  tags: {
    id: string;
    subject_id: number;
    /** False for a passing mention. */
    listed: boolean;
    /** The words that are tagged. */
    excerpt: string;
    section_id: string | null;
    /** The footnote in which it is, if it is in one. */
    note_id: string | null;
  }[];
}

/** How a record was before a change. */
export interface Version extends Content {
  revision: number;
  created_at: string;
  by: string | null;
}
