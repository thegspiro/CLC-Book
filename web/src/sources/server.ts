/** What the Sources screens ask of the server, for the one person whose screens they are. */

import { apiFor } from "../api";
import type { Content, Edition, PieceNotes, Source, Version } from "./types";
import type { FoundItem, NewSource } from "./zotero";

export function sourcesServer(userKey: string) {
  const api = apiFor(userKey);
  return {
    read: () => api.get<{ edition: Edition; sources: Source[] }>("/sources"),
    /** The same key again answers with the source that was made with it. */
    make: (key: string, content: Content) => api.post<Source>("/sources", { key, ...content }),
    /** The same for many: all of them, or none. */
    makeAll: (sources: NewSource[]) =>
      api.post<{ sources: Source[] }>("/sources/many", { sources }),
    /** What entries of a file from Zotero would be as sources. It changes nothing. */
    lookAt: (items: unknown[]) => api.post<{ found: FoundItem[] }>("/sources/zotero", { items }),
    save: (id: number, revision: number, content: Content) =>
      api.put<Source>(`/sources/${id}`, { revision, ...content }),
    versions: (id: number) => api.get<Version[]>(`/sources/${id}/versions`),
    remove: (id: number) => api.post<Source>(`/sources/${id}/remove`),
    putBack: (id: number) => api.post<Source>(`/sources/${id}/put-back`),
    /** Of every text. Only for those who may work in a chapter. */
    notes: () => api.get<{ pieces: PieceNotes[] }>("/notes"),
    setEdition: (edition: Edition) =>
      api.put<{ edition: Edition }>("/sources/edition", { edition }),
  };
}
