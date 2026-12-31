/** Made-up comments for the tests. */

import type { GuestComment } from "./types";

export const HALL = { id: 1, piece_id: 11, heading_id: null, title: "A rented hall" };
export const HOME = { id: 2, piece_id: 11, heading_id: "findingahome", title: "Finding a home" };

export const comment = (id: number, more: Partial<GuestComment> = {}): GuestComment => ({
  ...{ id, part: HALL, part_title: "A rented hall", place: 10, is_whole: false, is_gone: false },
  ...{ words: "folding chairs", before: "eleven people carried ", after: " into a hall." },
  ...{ name: "Ann Lee", said: `Comment ${id}`, written_at: "2026-12-28T12:00:00Z" },
  ...{ dealt_with_at: null, replies: [] },
  ...more,
});
