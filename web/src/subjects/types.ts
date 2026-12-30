/** The records of people, places, and things, as the server sends them. */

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
}

/** What of a record is written by hand, and kept at every change. */
export interface Content {
  kind: Kind;
  /** What kind of thing. Null for a person or a place. */
  thing: Thing | null;
  /** In one line, as the index prints it: "Avery, Thomas". */
  name: string;
  others: OtherName[];
  /** Never printed. */
  note: string;
}

export interface Subject extends Content {
  id: number;
  revision: number;
  updated_at: string;
  removed: boolean;
  /** The record that took this one up, which may itself be merged into another: see endOf. */
  merged_into: number | null;
}

/** How a record was before a change. */
export interface Version extends Content {
  revision: number;
  created_at: string;
  by: string | null;
}
