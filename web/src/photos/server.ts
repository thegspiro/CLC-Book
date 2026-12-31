/** What the screens ask of the server about photos, for one person. */

import { apiFor } from "../api";
import type {
  Added,
  Content,
  Fill,
  Folder,
  FolderRun,
  FormerFile,
  Look,
  OtherFile,
  Photo,
  Revised,
  Short,
  Used,
  Version,
} from "./types";

export type Size = "small" | "large" | "original";

/** Where the picture itself is, under /api. The address names the file, as a photo can be given
 * another one, and browsers keep a picture for a year. */
export const fileOf = ({ id, file }: Pick<Short, "id" | "file">, size: Size) =>
  `/photos/${id}/file/${size}?file=${file}`;

/** The same of a file that was only looked at. */
export const lookOf = ({ id, file }: Pick<Look, "id" | "file">, size: Size) =>
  `/photos/looks/${id}/${size}?file=${file}`;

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
    /** The files that it had before, the last one first. */
    files: (id: number) => api.get<FormerFile[]>(`/photos/${id}/files`),
    /** What is in a file, before the photo gets it. Asked again as long as it waits. */
    look: (id: number, file: OtherFile) => api.post<Look>(`/photos/${id}/files/look`, file),
    /** `agreed`: also if the file is a photo of its own, which is then hidden. */
    useFile: (id: number, file: OtherFile, agreed: boolean) =>
      api.post<Photo>(`/photos/${id}/files`, { ...file, agreed }),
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
