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
  photos: number;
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
  photos: number;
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
  | "put_back"
  | "import"
  | "take_out"
  | "replace"
  | "tag"
  | "photos";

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
  /** In the answer to undoing tags: how many stay, because somebody has changed them since. */
  tags_left?: number | null;
  /** The same for the photos of a Word file. */
  photos_left?: number | null;
  /** In the answer to a change that added something, or gave it a new id: the id it has now. */
  made?: { piece_id: number; heading_id: string | null } | null;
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

/** A text as it is stored: see server/clcbook/writing/document.py. */
export type Doc = object;

/** A piece as it is opened. */
export interface PieceText {
  id: number;
  kind: "chapter" | "page";
  place: Shelf | "trash";
  number: number | null;
  title: string;
  status: Status;
  note: string;
  text: Doc;
  words: number;
  revision: number;
  updated_at: string;
  /** Who has it open elsewhere, or null if it can be opened here. */
  editing: null | {
    device: string | null;
    name: string | null;
    mine: boolean;
    idle_seconds: number;
  };
}

/** An earlier version of a text, as it is listed. */
export interface Version {
  id: number;
  created_at: string;
  by: string | null;
  words: number;
  reason: "writing" | "outline" | "restore" | "unsent" | "named";
  name: string | null;
  device: string | null;
  from_title: string | null;
  /** In the browser only, of words that were just kept: the piece that has theirs in it now. */
  into?: number;
}

/** One earlier version with its text. `piece_id` is the piece in whose list it is. */
export interface VersionText extends Version {
  piece_id: number;
  title: string;
  text: Doc;
}
