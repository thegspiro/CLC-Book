/** The texts, recordings, and transcripts of the sources, as the server tells of them. */

export type FileKind = "text" | "recording" | "transcript";

export interface SourceFile {
  id: number;
  source_id: number;
  kind: FileKind;
  /** Of a transcript: what it is the transcript of. That may have been removed since. */
  recording_id: number | null;
  file_name: string;
  extension: string;
  bytes: number;
  /** The number that is printed on the first of its pages. It can be below 1. */
  first_page: number;
  has_pages: boolean;
  /** Whether its words are here. */
  is_ready: boolean;
  error: string | null;
  /** How many pages, or lines, it has. */
  parts: number;
  /** How many of its pages are pictures of words that are still to be read. */
  waiting: number;
  /** How many of those could not be read. */
  failed: number;
  created_at: string;
  removed: boolean;
}

/** A page of a text, a stretch of one without pages, or a line of a transcript. */
export interface Part {
  /** From 0. */
  n: number;
  words: string;
  /** What was read, if somebody has corrected it. */
  was: string | null;
  starts_ms: number | null;
  ends_ms: number | null;
  scan: "waiting" | "read" | "failed" | null;
}

/** `start` and `end` are in the words of part `n`. What goes on after it ends in part `last`. */
export interface Match {
  n: number;
  last: number;
  start: number;
  end: number;
  starts_ms: number | null;
  /** Of the line that it ends in. */
  ends_ms: number | null;
  before: string;
  words: string;
  after: string;
}

export interface InFile {
  file_id: number;
  count: number;
  matches: Match[];
}

export interface Found {
  total: number;
  files: InFile[];
}

/** From one time in a recording to another, in whole seconds, as a footnote says them. */
export interface Range {
  starts: number;
  ends: number;
}

/** What was kept of a passage: a copy of the words, and private notes. */
export interface Passage extends Range {
  id: number;
  /** The recording, or the transcript if that was all there was. */
  file_id: number;
  words: string;
  words_at: string;
  /** What the transcript says there today, or null if that is the same. */
  now: string | null;
  note: string;
  removed: boolean;
  can_remove: boolean;
}
