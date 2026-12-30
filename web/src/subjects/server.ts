/** What the screens ask of the server about people, places, and things, for one person. */

import { apiFor } from "../api";
import type { Content, Subject, Version } from "./types";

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
  };
}
