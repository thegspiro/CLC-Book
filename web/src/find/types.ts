/** What the server finds in the book, as it sends it. */

import type { Shelf } from "../writing/types";

export interface Match {
  /** Which of the matches of its piece. */
  number: number;
  where: "title" | "text" | "footnote";
  heading_id: string | null;
  heading: string | null;
  note_id: string | null;
  /** In the text: which of its paragraphs and headings, and where in the words of that one. */
  block: number | null;
  start: number;
  end: number;
  before: string;
  words: string;
  after: string;
  /** What it would be, if other words were asked for. */
  becomes: string | null;
  /**
   * The tags and private marks that come off if this place is replaced, by their ids. One that
   * other places have here too comes off only with all of these.
   */
  tags: string[];
  marks: string[];
}

export interface PieceFound {
  id: number;
  kind: "part" | "chapter" | "page";
  place: Shelf;
  title: string;
  chapter: number | null;
  /** Goes back with what is to be replaced, so that nothing is if the piece is another now. */
  state: string;
  /** Of all its matches, also those that are not sent. */
  count: number;
  matches: Match[];
}

export interface Found {
  total: number;
  shown: number;
  pieces: PieceFound[];
}

export interface Query {
  words: string;
  match_case: boolean;
  whole_words: boolean;
}
