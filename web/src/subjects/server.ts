/** What the screens ask of the server about people, places, and things, for one person. */

import { apiFor } from "../api";
import type { Content, FamilyLink, StoredLink, Subject, TaggedPiece, Version } from "./types";

interface Links {
  links: FamilyLink[];
}

export function subjectsServer(userKey: string) {
  const api = apiFor(userKey);
  return {
    /** All of them, also those that were removed or merged. */
    read: () => api.get<{ subjects: Subject[] }>("/subjects"),
    /** The same key again answers with the record that was made with it. */
    make: (key: string, content: Content) => api.post<Subject>("/subjects", { key, ...content }),
    save: (id: number, revision: number, content: Content) =>
      api.put<Subject>(`/subjects/${id}`, { revision, ...content }),
    versions: (id: number) => api.get<Version[]>(`/subjects/${id}/versions`),
    remove: (id: number) => api.post<Subject>(`/subjects/${id}/remove`),
    putBack: (id: number) => api.post<Subject>(`/subjects/${id}/put-back`),
    /** Answers with the one that goes. What the other says now is in the list. */
    merge: (id: number, into: number) => api.post<Subject>(`/subjects/${id}/merge`, { into }),
    unmerge: (id: number) => api.post<Subject>(`/subjects/${id}/unmerge`),
    // Each of these answers with all links that there are then.
    links: () => api.get<Links>("/subjects/links"),
    /** The same again adds nothing. */
    link: (link: StoredLink) => api.post<Links>("/subjects/links", link),
    /** Says also what it took off, for putLinksBack. */
    unlink: (id: number) =>
      api.delete<Links & { taken: StoredLink[]; newest: number }>(`/subjects/links/${id}`),
    putLinksBack: (links: StoredLink[], newest: number) =>
      api.post<Links>("/subjects/links/put-back", { links, newest }),
    /** Every tag in the book, and in what is beside it. */
    tags: () => api.get<{ pieces: TaggedPiece[] }>("/tags"),
  };
}
