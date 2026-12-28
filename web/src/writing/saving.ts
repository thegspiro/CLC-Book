/**
 * Saving the open text, plainly: two seconds after the last key, one save at a time, and again
 * until it lands. What is not saved yet is only in this window, which asks before it closes.
 */

import { api, ApiError } from "../api";
import { codeOf } from "../session";
import type { Doc, PieceText } from "./types";

export type SaveState =
  | { is: "saved" | "waiting" | "saving" }
  /** `final`: the same save would be refused again. */
  | { is: "failed"; code: string; final: boolean };

const AFTER_LAST_KEY_MS = 2_000;
const AT_LEAST_EVERY_MS = 10_000;
const AGAIN_MS = 15_000;

export interface Saver {
  state: () => SaveState;
  /** Called with a way to read the text, which costs too much to do at every key. */
  changed: (read: () => Doc) => void;
  /** Saves what is not saved, now. Whether everything then is. */
  flush: () => Promise<boolean>;
}

export function createSaver(options: {
  revision: number;
  send: (text: Doc, revision: number) => Promise<{ revision: number }>;
  onState: (state: SaveState) => void;
}): Saver {
  const { send, onState } = options;
  let { revision } = options;
  let state: SaveState = { is: "saved" };
  let next: (() => Doc) | null = null;
  // One whose answer never came. It may have landed, and only the very same again tells.
  let sent: Doc | null = null;
  let running: Promise<boolean> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let since = 0;

  const show = (now: SaveState) => {
    state = now;
    onState(now);
  };
  const isFinal = () => state.is === "failed" && state.final;
  const later = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => void flush(), ms);
  };

  const save = async (): Promise<boolean> => {
    show({ is: "saving" });
    try {
      while (sent !== null || next !== null) {
        if (sent === null) {
          sent = next?.() ?? null;
          next = null;
          since = 0;
        }
        if (sent !== null) ({ revision } = await send(sent, revision));
        sent = null;
      }
      show({ is: "saved" });
      return true;
    } catch (cause) {
      const status = cause instanceof ApiError ? cause.status : 500;
      const final = status >= 400 && status < 500 && status !== 401 && status !== 429;
      show({ is: "failed", code: codeOf(cause), final });
      // A text that is refused for what is in it can be put right, and is then another one.
      if (status === 422 || status === 413) {
        const refused = sent;
        next ??= () => refused ?? { type: "doc", content: [{ type: "paragraph" }] };
        sent = null;
      }
      if (!final) later(AGAIN_MS);
      return false;
    }
  };

  const flush = (): Promise<boolean> => {
    clearTimeout(timer);
    if (running !== null) return running;
    if (sent === null && next === null) return Promise.resolve(true);
    if (isFinal()) return Promise.resolve(false);
    running = save().finally(() => {
      running = null;
    });
    return running;
  };

  return {
    state: () => state,
    flush,
    changed(read) {
      next = read;
      if (state.is === "failed") {
        const { code } = state;
        if (code !== "bad_text" && code !== "too_large") {
          if (!isFinal()) later(AFTER_LAST_KEY_MS);
          return;
        }
      }
      if (since === 0) since = Date.now();
      if (state.is !== "saving" && state.is !== "waiting") show({ is: "waiting" });
      later(Math.max(0, Math.min(AFTER_LAST_KEY_MS, since + AT_LEAST_EVERY_MS - Date.now())));
    },
  };
}

// --- the pieces that are open in this window

/** An open piece. It outlives the screen while its words are on their way. */
export interface Desk {
  piece: PieceText;
  token: string;
  saver: Saver;
  /** The text as it is in this window. */
  read: () => Doc;
  changed: (read: () => Doc) => void;
  /** Whoever shows it. */
  watcher: ((state: SaveState) => void) | null;
}

const desks = new Map<string, Desk>();
const keyOf = (userKey: string, id: number) => `${userKey} ${id}`;

const isUnsaved = (desk: Desk) => desk.saver.state().is !== "saved";
const warn = (event: BeforeUnloadEvent) => {
  if ([...desks.values()].some(isUnsaved)) event.preventDefault();
};
const saveAll = () => {
  for (const desk of desks.values()) void desk.saver.flush();
};
/** The server then knows at once that it can be opened elsewhere. */
const leaveAll = () => {
  for (const { piece, token, saver } of desks.values())
    if (saver.state().is === "saved")
      navigator.sendBeacon(
        `/api/pieces/${piece.id}/editing/leave`,
        new Blob([JSON.stringify({ token })], { type: "application/json" }),
      );
};
const onHidden = () => {
  if (document.visibilityState === "hidden") saveAll();
};

function keep(key: string, desk: Desk): void {
  if (desks.size === 0) {
    window.addEventListener("beforeunload", warn);
    window.addEventListener("pagehide", leaveAll);
    window.addEventListener("online", saveAll);
    document.addEventListener("visibilitychange", onHidden);
  }
  desks.set(key, desk);
}

function drop(key: string): void {
  desks.delete(key);
  if (desks.size > 0) return;
  window.removeEventListener("beforeunload", warn);
  window.removeEventListener("pagehide", leaveAll);
  window.removeEventListener("online", saveAll);
  document.removeEventListener("visibilitychange", onHidden);
}

/** The piece as this window still has it, because its last words are not saved. */
export const openHere = (userKey: string, id: number): Desk | undefined =>
  desks.get(keyOf(userKey, id));

export async function openDesk(
  userKey: string,
  id: number,
  device: string,
  take: boolean,
): Promise<Desk> {
  const { token, piece } = await api.post<{ token: string; piece: PieceText }>(
    `/pieces/${id}/editing`,
    { device, take },
  );
  const saver = createSaver({
    revision: piece.revision,
    send: (text, revision) => api.put(`/pieces/${id}/text`, { token, revision, text }),
    onState: (state) => {
      desk.watcher?.(state);
      if (state.is === "saved" && desk.watcher === null) void closeDesk(userKey, desk);
    },
  });
  const desk: Desk = {
    piece,
    token,
    saver,
    read: () => piece.text,
    changed(read) {
      desk.read = read;
      saver.changed(read);
    },
    watcher: null,
  };
  keep(keyOf(userKey, id), desk);
  return desk;
}

/** Saves what is left and lets go of it, unless it is shown again meanwhile. */
export async function closeDesk(userKey: string, desk: Desk): Promise<void> {
  const key = keyOf(userKey, desk.piece.id);
  if (!(await desk.saver.flush())) return; // it stays, and goes on trying
  if (desk.watcher !== null || desks.get(key) !== desk) return;
  drop(key);
  try {
    await api.post(`/pieces/${desk.piece.id}/editing/leave`, { token: desk.token });
  } catch {
    // The server lets go of it by itself after two minutes.
  }
}

/** Puts what could not be saved among the earlier versions, so that the window can let go. */
export async function setAsideUnsaved(userKey: string, desk: Desk): Promise<boolean> {
  const unsaved = isUnsaved(desk);
  if (unsaved)
    await api.post(`/pieces/${desk.piece.id}/versions`, { text: desk.read(), reason: "unsent" });
  drop(keyOf(userKey, desk.piece.id));
  return unsaved;
}

/** For the tests. */
export function forgetDesks(): void {
  for (const key of [...desks.keys()]) drop(key);
}
