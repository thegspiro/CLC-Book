/** What the texts and recordings ask of the server, for the one person whose screens they are. */

import { apiFor } from "../api";
import type { FileKind, Found, Part, SourceFile } from "./types";

export interface NewFile {
  /** The same key again answers with what was attached with it. */
  key: string;
  source_id: number;
  kind: FileKind;
  upload_id: number;
  recording_id: number | null;
}

/** Where to look. Without either, in all of them. */
export interface Where {
  source_id?: number;
  file_id?: number;
}

/** The file as it was sent, under /api. */
export const pathOf = (id: number) => `/source-files/${id}/file`;

/** A picture of a page, counted from 0. */
export const pictureOf = (id: number, n: number) => `/api/source-files/${id}/pages/${n}?width=1200`;

export function attachedServer(userKey: string) {
  const api = apiFor(userKey);
  return {
    read: () => api.get<{ files: SourceFile[] }>("/source-files"),
    attach: (file: NewFile) => api.post<SourceFile>("/source-files", file),
    change: (id: number, to: { first_page: number; recording_id: number | null }) =>
      api.put<SourceFile>(`/source-files/${id}`, to),
    remove: (id: number) => api.post<SourceFile>(`/source-files/${id}/remove`),
    putBack: (id: number) => api.post<SourceFile>(`/source-files/${id}/put-back`),
    readAgain: (id: number) => api.post<SourceFile>(`/source-files/${id}/read-again`),
    parts: async (id: number, first = 0, count?: number) =>
      (
        await api.get<{ parts: Part[] }>(
          `/source-files/${id}/parts?first=${first}${count === undefined ? "" : `&count=${count}`}`,
        )
      ).parts,
    /** `before` are the words that were shown. If they are others by now, it is refused. */
    correct: (id: number, n: number, before: string, words: string) =>
      api.put<Part>(`/source-files/${id}/parts/${n}`, { before, words }),
    find: (words: string, where: Where, signal: AbortSignal) =>
      api.post<Found>("/source-files/find", { words, ...where }, { signal }),
  };
}
export type AttachedServer = ReturnType<typeof attachedServer>;
