/** The changes to the outline: what is sent, what it shows meanwhile, and what is said if it fails. */

import type { Api } from "../api";
import type { NameChoice } from "../transfer/indexMarks";
import {
  changed,
  changesKind,
  findHeading,
  findPiece,
  keyOf,
  itemOf,
  landed,
  moved,
  rowsOf,
  shelves,
  titled,
  trashed,
} from "./tree";
import type { Item, OutlineData, Status, StepCode, Target } from "./types";

type Was = "was not" | "may not have been";

export interface Change {
  /** The same for two changes that ask for the same. */
  key: string;
  /** With the api of the person who asks for it. */
  send: (api: Api) => Promise<OutlineData>;
  /** What it will make of the outline, if that can be told before the server answers. */
  apply?: (outline: OutlineData) => OutlineData;
  /** If it cannot be told: the row that waits, and what is said there. */
  waits?: { row: string; words: string };
  /** "“Preface” was not moved." With the new words, if there are any, to type them again. */
  failed: (was: Was) => string;
  /** Whether it has been made after all, when its answer was lost. */
  made: (before: OutlineData, now: OutlineData) => boolean;
  /** For a code that means something special here. It gets the outline as it now is. */
  why?: (code: string, now: OutlineData | null) => string | undefined;
}

const quoted = (title: string) => `“${titled(title)}”`;

/** What is sent, and the key that tells it from others. */
function request(method: "post" | "patch", path: string, body: object) {
  return {
    key: `${method} ${path} ${JSON.stringify(body)}`,
    send: (api: Api) => api[method]<OutlineData>(`/outline${path}`, body),
  };
}

/** Whether the newest step is a new one of this kind. Steps are numbered upward. */
const isNewStep = (before: OutlineData, now: OutlineData, code: StepCode) =>
  now.can_undo?.code === code && now.can_undo.id > (before.can_undo?.id ?? 0);

/** Whether a new row has this title. */
function hasNew(before: OutlineData, now: OutlineData, title: string): boolean {
  const old = new Set(rowsOf(before, shelves).map((row) => row.key));
  return rowsOf(now, shelves).some((row) => !old.has(row.key) && row.title === title);
}

const partOf = (outline: OutlineData, item: Item) =>
  item.heading_id === undefined
    ? findPiece(outline, item.piece_id)?.entry
    : findHeading(outline, item);

export interface NewPiece {
  kind: "part" | "chapter" | "page";
  place: "front" | "body" | "back" | "loose";
  part_id?: number;
}

const add = (path: string, body: object, title: string): Change => ({
  ...request("post", path, { ...body, title }),
  failed: (was) => `${quoted(title)} ${was} added.`,
  made: (before, now) => isNewStep(before, now, "add") && hasNew(before, now, title),
});

export const addPiece = (piece: NewPiece, title: string) => add("/pieces", piece, title);

/** Makes a loose piece of an earlier version, which stays where it is. */
export const looseFrom = (version_id: number, title: string): Change => ({
  key: `loose ${version_id}`,
  send: async (api) => {
    const path = `/versions/${version_id}/as-loose-piece`;
    return (await api.post<{ outline: OutlineData }>(path)).outline;
  },
  failed: (was) => `The loose piece ${quoted(title)} ${was} made.`,
  made: (before, now) => isNewStep(before, now, "add") && now.loose.length > before.loose.length,
});

export interface NewSection {
  piece_id: number;
  level: 1 | 2;
  before?: string;
}

export const addSection = (section: NewSection, title: string) => add("/sections", section, title);

export const rename = (item: Item, title: string): Change => ({
  ...request("patch", "/items", { item, title }),
  apply: (outline) => changed(outline, item, { title }),
  failed: (was) => `The new title ${quoted(title)} ${was} saved.`,
  made: (_, now) => partOf(now, item)?.title === title,
});

export const setStatus = (item: Item, title: string, status: Status): Change => ({
  ...request("patch", "/items", { item, status }),
  apply: (outline) => changed(outline, item, { status }),
  failed: (was) => `The status of ${quoted(title)} ${was} changed.`,
  made: (_, now) => partOf(now, item)?.status === status,
});

export const setNote = (item: Item, title: string, note: string): Change => ({
  ...request("patch", "/items", { item, note }),
  failed: (was) => `The note for ${quoted(title)} ${was} saved.`,
  made: (_, now) => partOf(now, item)?.note === note,
});

export function move(item: Item, to: Target, title: string): Change {
  const sent = {
    ...request("post", "/move", { item, to }),
    failed: (was: Was) => `${quoted(title)} ${was} moved.`,
  };
  // What becomes another kind of thing gets its place when the server has named it. Until then
  // it stays, since a row that is nowhere looks like a loss.
  if (changesKind(item, to))
    return {
      ...sent,
      waits: { row: keyOf(item), words: "Moving" },
      made: (before, now) => isNewStep(before, now, "move") && partOf(now, item) === undefined,
    };
  return {
    ...sent,
    apply: (outline) => moved(outline, item, to) ?? outline,
    // Moving it there again would change nothing.
    made: (before, now) => {
      const key = landed({ before, after: now }, item);
      if (key === null) return false;
      return moved(now, itemOf(key), to) === now;
    },
  };
}

export type Shape = { into: "topic" | "section" | "chapter" } | { combine_with_previous: true };

export const reshape = (item: Item, title: string, shape: Shape): Change => ({
  ...request("post", "/reshape", { item, ...shape }),
  waits: { row: keyOf(item), words: "Changing" },
  failed: (was) =>
    "into" in shape
      ? `${quoted(title)} ${was} made a ${shape.into}.`
      : `${quoted(title)} ${was} combined with the one before.`,
  made: (before, now) => isNewStep(before, now, "into" in shape ? "reshape" : "combine"),
});

export const split = (piece_id: number, heading: string, title: string): Change => ({
  ...request("post", "/reshape", { item: { piece_id }, split_before: heading }),
  waits: { row: keyOf({ piece_id, heading_id: heading }), words: "Splitting" },
  failed: (was) => `The text ${was} split at ${quoted(title)}.`,
  made: (before, now) => isNewStep(before, now, "split"),
});

export const trash = (item: Item, title: string): Change => ({
  ...request("post", "/trash", { item }),
  apply: (outline) => trashed(outline, item, new Date()),
  failed: (was) => `${quoted(title)} ${was} deleted.`,
  made: (before, now) => isNewStep(before, now, "trash") && partOf(now, item) === undefined,
});

/** The key of a row in the trash. */
export const trashKey = (piece_id: number) => `trash:${piece_id}`;
const isInTrash = (outline: OutlineData, id: number) => outline.trash.some((one) => one.id === id);

export const putBack = (piece_id: number, title: string): Change => ({
  ...request("post", "/put-back", { item: { piece_id } }),
  waits: { row: trashKey(piece_id), words: "Putting back" },
  failed: (was) => `${quoted(title)} ${was} put back.`,
  made: (before, now) => isNewStep(before, now, "put_back") && !isInTrash(now, piece_id),
});

export const deleteForGood = (piece_id: number, title: string): Change => ({
  key: `delete ${piece_id}`,
  send: (api) => api.delete<OutlineData>(`/outline/trash/${piece_id}`),
  waits: { row: trashKey(piece_id), words: "Deleting" },
  failed: (was) => `${quoted(title)} ${was} deleted for good.`,
  made: (_, now) => !isInTrash(now, piece_id) && findPiece(now, piece_id) === null,
});

/** Words in many texts at once, each place by its number. All of them or none. */
export interface Replacing {
  words: string;
  match_case: boolean;
  whole_words: boolean;
  new: string;
  pieces: { piece_id: number; state: string; numbers: number[] }[];
}

export const replace = (asked: Replacing): Change => ({
  ...request("post", "/replace", asked),
  failed: (was) => `“${asked.words}” ${was} replaced.`,
  made: (before, now) => isNewStep(before, now, "replace"),
  why: (code) =>
    code === "changed_since"
      ? "Nothing was replaced, because some of the text was changed since you searched. These are the places as they are now."
      : undefined,
});

interface Yes {
  spot: { piece: { id: number; state: string }; mention: Line };
  subject_id: number;
}
interface Line {
  line: number;
  start: number;
  end: number;
}

/** A tag on each of these places, in all the texts at once. All of them or none. */
export function tag(places: Yes[]): Change {
  const pieces = new Map<number, { state: string; places: (Line & { subject_id: number })[] }>();
  for (const { spot, subject_id } of places) {
    const { id, state } = spot.piece;
    const { line, start, end } = spot.mention;
    const piece = pieces.get(id) ?? { state, places: [] };
    piece.places.push({ line, start, end, subject_id });
    pieces.set(id, piece);
  }
  const body = { pieces: [...pieces].map(([piece_id, one]) => ({ piece_id, ...one })) };
  const whys: Record<string, string> = {
    changed_since:
      "Nothing was tagged, because some of the text was changed in the meantime. These are the places as they are now.",
    subject_removed:
      "Nothing was tagged, because the person, place, or thing was removed in the meantime.",
  };
  return {
    key: `tag ${JSON.stringify(body)}`,
    send: (api) => api.post<OutlineData>("/mentions/tag", body),
    failed: (was) => `${places.length === 1 ? "The tag" : "The tags"} ${was} put on.`,
    made: (before, now) => isNewStep(before, now, "tag"),
    why: (code) => whys[code],
  };
}

/** What came of names that were marked for the index in a Word file. */
export interface TakenOver {
  records: number;
  pointers: number;
  tags: number;
  /** Places that can have no more tags. */
  full: number;
}

/** Makes records and tags of these names. All of it or nothing. */
export function takeOver(
  file: number,
  names: NameChoice[],
  onDone: (done: TakenOver) => void,
): Change {
  const whys: Record<string, string> = {
    changed_since:
      "Nothing was done, because your list was changed in the meantime. Look at the names again.",
    subject_removed:
      "Nothing was done, because a person, place, or thing was removed in the meantime. Look at the names again.",
  };
  return {
    key: `index marks ${file} ${JSON.stringify(names)}`,
    send: async (api) => {
      const { outline, ...done } = await api.post<TakenOver & { outline: OutlineData }>(
        `/imports/${file}/index-marks`,
        { names },
      );
      onDone(done);
      return outline;
    },
    failed: (was) => `The people, places, and things ${was} added.`,
    made: (before, now) => isNewStep(before, now, "tag"),
    why: (code) => whys[code],
  };
}

/** Only this step, so that the server never undoes another one in its place. */
export const undo = (step: { id: number }): Change => ({
  ...request("post", "/undo", { step_id: step.id }),
  failed: (was) => `The last change ${was} undone.`,
  // An older one is the newest again.
  made: (_, now) => (now.can_undo?.id ?? 0) < step.id,
  why: (code, now) => {
    if (code !== "changed_since") return undefined;
    return now?.can_undo?.id === step.id
      ? "That cannot be undone, because the chapter has been written in since, and neither can any step before it. Its earlier versions keep the old text."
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
  import: "Undo bringing in the Word file",
  take_out: "Undo taking out the Word file",
  replace: "Undo replace",
  tag: "Undo tags",
};
