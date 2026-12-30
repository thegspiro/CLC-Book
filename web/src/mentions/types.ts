/** What the server finds of the names in the list, as it sends it. */

import type { Shelf } from "../writing/types";

export interface Mention {
  /** Which line of the piece. It goes back with a yes, as `start` and `end` do. */
  line: number;
  where: "title" | "text" | "footnote";
  heading_id: string | null;
  heading: string | null;
  note_id: string | null;
  /** In the text: which of its paragraphs and headings. */
  block: number | null;
  start: number;
  end: number;
  before: string;
  words: string;
  after: string;
  /** Stands for the words here and around. It goes back with a no. */
  key: string;
  /** Whom or what it can be about. */
  subject_ids: number[];
}

export interface PieceMentions {
  id: number;
  place: Shelf;
  title: string;
  chapter: number | null;
  /** Goes back with a yes, so that nothing is tagged if the piece is another now. */
  state: string;
  /** Of all its places, also those that are not sent. */
  count: number;
  mentions: Mention[];
}

/** A chapter that is open for writing, in another window of one's own or by somebody else. */
export interface OpenPiece {
  id: number;
  title: string;
  chapter: number | null;
  mine: boolean;
}

export interface Mentions {
  total: number;
  shown: number;
  /** For one record: its places that are part of a longer name of another one. */
  waiting: number;
  pieces: PieceMentions[];
  open: OpenPiece[];
}

/** One place, with the piece that it is in. */
export interface Spot {
  /** The same for as long as the words there and around stay, and where they are. */
  id: string;
  piece: PieceMentions;
  mention: Mention;
}

export const spotsOf = ({ pieces }: Mentions): Spot[] =>
  pieces.flatMap((piece) =>
    piece.mentions.map((mention) => ({
      ...{ piece, mention },
      id: [piece.id, mention.line, mention.start, mention.key].join("."),
    })),
  );

export type Answer =
  | { say: "yes"; spot: Spot; subject_id: number }
  /** To these of its records, or that no taken back. */
  | { say: "no" | "again"; spot: Spot; subject_ids: number[] };
