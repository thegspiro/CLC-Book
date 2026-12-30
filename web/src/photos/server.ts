/** What the screens ask of the server about photos, for one person. */

import { apiFor } from "../api";
import type { Added, Content, Photo, Short, Used, Version } from "./types";

export type Size = "small" | "large" | "original";

/** Where the picture itself is, under /api. */
export const fileOf = (id: number, size: Size) => `/photos/${id}/file/${size}`;

export function photosServer(userKey: string) {
  const api = apiFor(userKey);
  return {
    /** All of them, the newest first, also those that were removed. */
    list: () => api.get<{ photos: Short[] }>("/photos"),
    read: (id: number) => api.get<Photo>(`/photos/${id}`),
    /** The same key again answers with the photo that was made with it. */
    add: (key: string, upload_id: number) => api.post<Added>("/photos", { key, upload_id }),
    save: (id: number, revision: number, content: Content) =>
      api.put<Photo>(`/photos/${id}`, { revision, ...content }),
    versions: (id: number) => api.get<Version[]>(`/photos/${id}/versions`),
    remove: (id: number) => api.post<Photo>(`/photos/${id}/remove`),
    putBack: (id: number) => api.post<Photo>(`/photos/${id}/put-back`),
    used: () => api.get<Used>("/photos/used"),
  };
}
export type PhotosServer = ReturnType<typeof photosServer>;
