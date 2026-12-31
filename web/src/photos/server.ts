/** What the screens ask of the server about photos, for one person. */

import { apiFor } from "../api";
import type {
  Added,
  Content,
  Fill,
  Folder,
  FolderRun,
  Photo,
  Revised,
  Short,
  Used,
  Version,
} from "./types";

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
    /** Where its copies could not be made. */
    tryAgain: (id: number) => api.post<Photo>(`/photos/${id}/try-again`),
    /** Only for admins, as all of these. The server looks at every file in it. */
    folder: () => api.get<Folder & { run: FolderRun | null }>("/photos/folder"),
    folderRun: () => api.get<{ run: FolderRun | null }>("/photos/folder/run"),
    takeFolderIn: () => api.post<{ run: FolderRun | null }>("/photos/folder/take-in"),
    stopFolder: () => api.post<{ run: FolderRun | null }>("/photos/folder/stop"),
    /** All of them or none. Answers with those that are another by it, which is what undo needs. */
    fill: (fill: Fill) => api.post<{ photos: Revised[] }>("/photos/change", fill),
    /** Leaves alone what someone has changed since, and says how many those are. */
    unfill: (photos: Revised[]) =>
      api.post<{ photos: Revised[]; left: number }>("/photos/change/undo", { photos }),
    used: () => api.get<Used>("/photos/used"),
  };
}
export type PhotosServer = ReturnType<typeof photosServer>;
