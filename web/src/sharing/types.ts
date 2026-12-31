/** What the server says about what is shared: see server/clcbook/sharing/routes.py. */

import type { Audience, Block } from "../reading/types";

/** A chapter, or a section of one, that is not private. */
export interface Shared {
  id: number;
  /** The end of its address for readers. */
  slug: string;
  /** Where it is now, or null if its chapter was deleted for good. */
  piece_id: number | null;
  /** Null for a whole chapter. */
  heading_id: string | null;
  audience: Audience;
  /** As it was when it was published. */
  title: string;
  published_at: string | null;
  /** Since it was published. */
  text_changed: boolean;
  names_changed: boolean;
  /** Readers can open it only if "yes". What is "gone" is in no text any more. */
  is_there: "yes" | "trash" | "gone";
  /** How many comments of guests on it are not dealt with. */
  open_comments: number;
}

export interface GuestPassword {
  id: number;
  label: string;
  created_at: string;
  canceled_at: string | null;
  /** How many times, and on about how many devices. */
  entered: number;
  devices: number;
  last_used_at: string | null;
}

export interface SharingData {
  parts: Shared[];
  passwords: GuestPassword[];
  /** How many comments of guests are not dealt with, also of those whose part is gone. */
  comments_waiting: number;
  /** Whether there are any at all. */
  has_comments: boolean;
}

/** What has to be fixed, or ticked as fine, before anything is published. */
export interface Problem {
  /** The same for as long as it is about the same words. */
  key: string;
  kind: string;
  /** Whose real name it is, or the title of the section. */
  name: string;
  /** With some around them. */
  words: string;
  subject_id: number | null;
  source_id: number | null;
  heading_id: string | null;
  /** For a name in words that are tagged for another: who that is, if it is in the list. */
  other: string | null;
  /** It was ticked when this was published before. */
  fine: boolean;
}

/** What is sent to publish a part: which one, for whom, and what was looked at. */
export interface Release {
  piece_id: number;
  heading_id: string | null;
  audience: Audience;
  digest: string;
  /** The keys of what was ticked. */
  fine: string[];
}

export interface Warning {
  code: string;
  count: number;
}

export interface PreviewData {
  title: string;
  blocks: Block[];
  problems: Problem[];
  warnings: Warning[];
  /** Of people in it who have no published name. */
  real_names: string[];
  digest: string;
}
