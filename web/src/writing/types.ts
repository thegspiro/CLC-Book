/** The outline as the server sends it. */

export type Status = "not_started" | "drafting" | "ready" | "done";
/** Where a piece can be put. The trash is reached by deleting. */
export type Shelf = "front" | "body" | "back" | "loose" | "aside";

/** A section, or a topic: in a section's `topics`, or before the first section. */
export interface Heading {
  id: string;
  level: 1 | 2;
  title: string;
  status: Status;
  note: string;
  /** With those of its topics. */
  words: number;
  come_back: number;
  topics: Heading[];
}

export interface Piece {
  id: number;
  kind: "chapter" | "page";
  title: string;
  number: number | null;
  status: Status;
  note: string;
  words: number;
  come_back: number;
  revision: number;
  updated_at: string;
  sections: Heading[];
}

export interface Part {
  id: number;
  kind: "part";
  title: string;
  status: Status;
  note: string;
  words: number;
  come_back: number;
  chapters: Piece[];
}

export interface Trashed extends Omit<Piece, "kind"> {
  kind: "part" | "chapter" | "page";
  trashed_at: string;
  removed_at: string;
  came_from: {
    piece_id: number | null;
    place: Shelf | null;
    part_id: number | null;
    title: string | null;
  };
}

export type StepCode =
  | "add"
  | "rename"
  | "status"
  | "note"
  | "move"
  | "reshape"
  | "combine"
  | "split"
  | "trash"
  | "put_back";

export interface OutlineData {
  front: Piece[];
  body: (Part | Piece)[];
  back: Piece[];
  loose: Piece[];
  aside: Piece[];
  trash: Trashed[];
  can_undo: { id: number; code: StepCode } | null;
  totals: { words: number; chapters: number; come_back: number };
  put_back_in: "loose" | null;
}

/** A piece, or a section or topic in one. */
export interface Item {
  piece_id: number;
  heading_id?: string;
}

/** Where something goes: before that one, or at the end. */
export type Target =
  | { place: Shelf; before?: number }
  | { part_id: number; before?: number }
  | { piece_id: number; before?: string };
