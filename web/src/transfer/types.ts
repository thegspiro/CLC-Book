/** What the server says of a Word file that is brought in. See server/clcbook/transfer/view.py. */

import type { Locator, TextNode } from "../../../citations/src/types.ts";
import type { Fields, Kind } from "../sources/types";

export type { Locator, TextNode };

export type State = "sending" | "reading" | "ready" | "failed" | "brought_in";

export interface Import {
  id: number;
  file_name: string;
  bytes: number;
  /** How many of them are there. The next piece begins here. */
  received: number;
  state: State;
  error: string | null;
  created_at: string;
  brought_in_at: string | null;
  /** What was left when it was taken out, and is still in the outline. */
  stayed: Stayed[];
}

export interface Piece {
  index: number;
  place: "front" | "body" | "back";
  number: number | null;
  title: string;
  words: number;
  counts: {
    footnotes: number;
    sources_needed: number;
    signs: number;
    pictures: number;
    suggestions: number;
  };
  first_words: string;
}

export interface Work {
  key: string;
  /** It is in the library already. */
  source_id: number | null;
  kind: Kind;
  fields: Fields;
  origin: "bibliography" | "footnote";
  words: string;
  sure: boolean;
}

export type Group = "matched" | "probable" | "unmatched" | "own_words";

export interface Note {
  id: string;
  piece: number;
  number: number;
  before: string;
  content: TextNode[];
  /** Its words after the changes that are suggested in it. Null if there are none. */
  suggested: string | null;
  proposal: {
    group: Group;
    work: string | null;
    locator: Locator | null;
    left_over: string;
  } | null;
}

export interface Sign {
  mark_id: string;
  piece: number;
  before: string;
  was: string;
}

export interface Picture {
  n: number;
  piece: number;
  caption: string;
  credit: string;
  can_be_shown: boolean;
  is_sharp: boolean | null;
}

export interface Found {
  pieces: Piece[];
  works: Work[];
  notes: Note[];
  signs: Sign[];
  pictures: Picture[];
  doubts: { kind: string; words: string; piece: number | null }[];
  left_out: { kind: string; title: string; words: string }[];
  kept: { index_marks: number; links: number };
  answers: Answer[];
}

export type WorkValue =
  { kind: Kind; fields: Fields } | { same_as: string } | { source_id: number } | { skip: true };
export type NoteValue =
  { as: "words" } | { as: "source"; work: string; locator: Locator | null; suffix: string };

/** What a person decided. Null takes it back. */
export type Answer =
  | { kind: "title"; item: string; value: { title: string } | null }
  | { kind: "work"; item: string; value: WorkValue | null }
  | { kind: "note"; item: string; value: NoteValue | null }
  | { kind: "sign"; item: string; value: { keep: boolean } | null };

export interface BroughtIn {
  id: number;
  title: string;
}
export interface Stayed extends BroughtIn {
  in_trash: boolean;
}
