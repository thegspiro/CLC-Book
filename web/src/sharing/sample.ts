/** Made-up answers of the server for the tests. */

import type { GuestPassword, PreviewData, Problem, Shared } from "./types";

export const shared = (
  id: number,
  piece_id: number | null,
  more: Partial<Shared> = {},
): Shared => ({
  ...{ id, slug: `slug-${id}`, piece_id, heading_id: null, audience: "public" },
  ...{ title: "A rented hall", published_at: "2026-12-20T12:00:00Z" },
  ...{ text_changed: false, names_changed: false, is_there: "yes", open_comments: 0 },
  ...more,
});

export const password = (id: number, more: Partial<GuestPassword> = {}): GuestPassword => ({
  ...{ id, label: "Reading group", created_at: "2026-12-01T12:00:00Z", canceled_at: null },
  ...{ entered: 0, devices: 0, last_used_at: null },
  ...more,
});

export const problem = (key: string, kind: string, more: Partial<Problem> = {}): Problem => ({
  ...{ key, kind, name: "Thomas Avery", words: "Nobody asked Thomas Avery who had paid." },
  ...{ subject_id: 7, source_id: null, heading_id: null, other: null, fine: false },
  ...more,
});

export const preview = (more: Partial<PreviewData> = {}): PreviewData => ({
  title: "A rented hall",
  blocks: [{ t: "p", runs: [{ t: "text", s: "Bert brought the piano." }] }],
  ...{ problems: [], warnings: [], real_names: [], digest: "d1" },
  ...more,
});
