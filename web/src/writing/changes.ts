/** The changes to the outline: what is sent, what it shows meanwhile, and what is said if it fails. */

import { api } from "../api";
import { changed, changesKind, moved, titled, trashed } from "./tree";
import type { Item, OutlineData, Status, StepCode, Target } from "./types";

export interface Change {
  send: () => Promise<OutlineData>;
  /** What it will make of the outline, if that can be told before the server answers. */
  apply?: (outline: OutlineData) => OutlineData;
  /** "“Preface” was not moved." */
  failed: string;
  /** For a code that means something special here. It gets the outline as it now is. */
  why?: (code: string, now: OutlineData | null) => string | undefined;
}

const quoted = (title: string) => `“${titled(title)}”`;

export interface NewPiece {
  kind: "part" | "chapter" | "page";
  place: "front" | "body" | "back" | "loose";
  part_id?: number;
}

export const addPiece = (piece: NewPiece, title: string): Change => ({
  send: () => api.post("/outline/pieces", { ...piece, title }),
  failed: `${quoted(title)} was not added.`,
});

export interface NewSection {
  piece_id: number;
  level: 1 | 2;
  before?: string;
}

export const addSection = (section: NewSection, title: string): Change => ({
  send: () => api.post("/outline/sections", { ...section, title }),
  failed: `${quoted(title)} was not added.`,
});

/** The message has the new words, so that they can be typed again. */
export const rename = (item: Item, title: string): Change => ({
  send: () => api.patch("/outline/items", { item, title }),
  apply: (outline) => changed(outline, item, { title }),
  failed: `The new title ${quoted(title)} was not saved.`,
});

export const setStatus = (item: Item, title: string, status: Status): Change => ({
  send: () => api.patch("/outline/items", { item, status }),
  apply: (outline) => changed(outline, item, { status }),
  failed: `The status of ${quoted(title)} was not changed.`,
});

export const setNote = (item: Item, title: string, note: string): Change => ({
  send: () => api.patch("/outline/items", { item, note }),
  failed: `The note for ${quoted(title)} was not saved.`,
});

export function move(item: Item, to: Target, title: string): Change {
  const change: Change = {
    send: () => api.post("/outline/move", { item, to }),
    failed: `${quoted(title)} was not moved.`,
  };
  // What becomes another kind of thing gets its place when the server has named it. Until then
  // it stays, since a row that is nowhere looks like a loss.
  if (!changesKind(item, to)) change.apply = (outline) => moved(outline, item, to) ?? outline;
  return change;
}

export type Shape = { into: "topic" | "section" | "chapter" } | { combine_with_previous: true };

export const reshape = (item: Item, title: string, shape: Shape): Change => ({
  send: () => api.post("/outline/reshape", { item, ...shape }),
  failed:
    "into" in shape
      ? `${quoted(title)} was not made a ${shape.into}.`
      : `${quoted(title)} was not combined with the one before.`,
});

export const split = (piece_id: number, heading: string, title: string): Change => ({
  send: () => api.post("/outline/reshape", { item: { piece_id }, split_before: heading }),
  failed: `Nothing was split at ${quoted(title)}.`,
});

export const trash = (item: Item, title: string): Change => ({
  send: () => api.post("/outline/trash", { item }),
  apply: (outline) => trashed(outline, item, new Date()),
  failed: `${quoted(title)} was not deleted.`,
});

export const putBack = (piece_id: number, title: string): Change => ({
  send: () => api.post("/outline/put-back", { item: { piece_id } }),
  failed: `${quoted(title)} was not put back.`,
});

export const deleteForGood = (piece_id: number, title: string): Change => ({
  send: () => api.delete<OutlineData>(`/outline/trash/${piece_id}`),
  failed: `${quoted(title)} was not deleted for good.`,
});

/** Only this step, so that the server never undoes another one in its place. */
export const undo = (step: { id: number }): Change => ({
  send: () => api.post("/outline/undo", { step_id: step.id }),
  failed: "That was not undone.",
  why: (code, now) => {
    if (code !== "changed_since") return undefined;
    return now?.can_undo?.id === step.id
      ? "That cannot be undone, because the chapter has been written in since. Its earlier versions keep the old text."
      : "Nothing was undone, because the outline was changed in another window. This is how it is now.";
  },
});

export const undoNames: Record<StepCode, string> = {
  add: "Undo add",
  rename: "Undo rename",
  status: "Undo status",
  note: "Undo note",
  move: "Undo move",
  reshape: "Undo change",
  combine: "Undo combine",
  split: "Undo split",
  trash: "Undo delete",
  put_back: "Undo put back",
};
