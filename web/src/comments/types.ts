/** What guests wrote, as the author gets it: see server/clcbook/sharing/routes.py. */

export interface Reply {
  id: number;
  said: string;
  written_at: string;
}

export interface GuestComment {
  id: number;
  /** Null once the part is off the list for good. */
  part: {
    id: number;
    piece_id: number | null;
    /** Null for a whole chapter. */
    heading_id: string | null;
    title: string;
  } | null;
  /** What the part was called when this was written. */
  part_title: string;
  /** Where the words stand in the copy that readers have. Null for the whole part, if they are
   * gone, and while there is no copy. */
  place: number | null;
  /** It is about the whole part, and not about words in it. */
  is_whole: boolean;
  /** The words are not in the copy that readers have now. */
  is_gone: boolean;
  words: string;
  /** What stood on each side of them. */
  before: string;
  after: string;
  name: string;
  said: string;
  written_at: string;
  dealt_with_at: string | null;
  replies: Reply[];
  /** Made here: it was deleted elsewhere, and stays for the sake of a reply that is not sent. */
  isDeleted?: true;
}

/** A reply that is not sent yet. */
export interface Draft {
  /** The same each time it is sent, so that the server keeps it once. */
  key: string;
  said: string;
  isOpen: boolean;
  /** Of the guest, for when the comment is gone. Those from before this was kept have none. */
  name?: string;
  /** The server may have it, so other words are another reply. */
  wasSent: boolean;
}
