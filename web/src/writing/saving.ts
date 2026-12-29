/**
 * When to save, and what to do with each answer. No React here, and no browser either: the clock,
 * the server, and the drafts are given to it.
 *
 * Every change is in the draft in this browser within KEEP_MS. The draft goes only when the server
 * has confirmed exactly those words, in the text or as an earlier version.
 *
 *  state       how it comes to that                    what happens next               what is shown
 *  ----------  --------------------------------------  ------------------------------  ----------------------------
 *  saved       the server has everything               a key: waiting                  All changes saved
 *  waiting     a key                                   2 s after the last key, at      Not saved yet
 *                                                      least every 10 s, or at once
 *                                                      when leaving: saving
 *  saving      a save is on its way                    200: saved, or the next one     Saving…
 *  offline     no answer, a busy or restarting         again after 2, 5, 15, then      Not saved yet: no connection.
 *              server, or an answer that is not        every 30 s, and at once when    Your words are kept on this
 *              from the server itself                  the connection is back          device
 *  signed_out  401                                     retry() after signing in        Sign in to save, and the
 *                                                                                      dialog over the page
 *  moved       409 moved_elsewhere: another window     after a pause in the typing it  You went on writing on …,
 *              or person has it now                    is locked, and the words are    with Continue here
 *                                                      kept as an earlier version
 *  changed     409 changed_since: the outline or       the same, and then the new      This was changed …, with the
 *              someone who came and went changed it    text is opened                  words to copy or to put in a
 *                                                                                      loose piece
 *  refused     in_trash                                the same as moved               what is wrong, and what to do
 *              not_found: gone, or part of another     the same, and if the version    where the words are, or what
 *              piece now                               gets not_found too: ended       can be done with them
 *              not_allowed, or a version that is       ended: locked after a pause,    what can be done with them
 *              refused too                             and the draft stays
 *              anything else (bad_text, too_large,     again when the text is another
 *              a code that only a newer server has)
 *
 * After a lost answer nobody knows whether the save arrived. The server takes the very same once
 * more without harm, and refuses anything else, so exactly that text is sent first again. The draft
 * holds it too, for whoever goes on after this window is gone.
 */

import { ApiError } from "../api";
import type { Draft, Drafts } from "./drafts";
import type { Doc, Version } from "./types";

export interface SaveState {
  is: "saved" | "waiting" | "saving" | "offline" | "signed_out" | "moved" | "changed" | "refused";
  /** What went wrong, for messageFor. */
  code: string | null;
  /** Whether this browser keeps what is not sent. If not, it is only in this window. */
  kept: boolean;
  /** Nothing more should be typed here. */
  locked: boolean;
  /** The server takes these words in no way, so it is for the person to do something with them. */
  ended: boolean;
  /** Where the unsent words are now, if they can no longer go into the text. */
  version: Version | null;
}

export interface Clock {
  now: () => number;
  /** Returns the way to call it off. */
  after: (ms: number, work: () => void) => () => void;
}

export const realClock: Clock = {
  now: () => Date.now(),
  after(ms, work) {
    const timer = setTimeout(work, ms);
    return () => {
      clearTimeout(timer);
    };
  },
};

const KEEP_MS = 300;
/** When the storage did not take it. */
const KEEP_AGAIN_MS = 10_000;
const AFTER_LAST_KEY_MS = 2_000;
const AT_LEAST_EVERY_MS = 10_000;
const AGAIN_MS = [2_000, 5_000, 15_000, 30_000];
/** So long without a key means that nobody is in the middle of a word. */
export const CALM_MS = 1_500;
/** A long chapter over a slow line needs its time, so each wait in vain is followed by a longer. */
const ANSWER_MS = 45_000;
const ANSWER_AT_MOST_MS = 600_000;

export interface Saver {
  state: () => SaveState;
  /** The one that the server gave the text of this window last. */
  revision: () => number;
  /** Called with a way to read the text, which costs too much to do at every key. */
  changed: (read: () => Doc) => void;
  /** Saves what is not saved, now. Whether the server then has every word. */
  flush: () => Promise<boolean>;
  /** Whether the server has every word already, in the text or as a version. */
  isSent: () => boolean;
  /** Puts what is not saved in the draft, now. Whether that worked. */
  keep: () => Promise<boolean>;
  /** The same for a page that is closing, and cannot wait for it. */
  keepNow: () => boolean;
  /** Whether words would be lost if the page closed now. */
  isAtRisk: () => boolean;
  /** The connection or the person is back: at once, and not only when it is time again. */
  retry: () => void;
  /** Leaves the rest to the draft. */
  stop: () => Promise<void>;
  /** The words are in a safe place, or are not wanted any more: nothing of them stays here. */
  forget: () => void;
}

export interface SaverOptions extends Pick<Draft, "id" | "user" | "piece" | "title" | "token"> {
  revision: number;
  /** From the draft of a window that is gone. */
  unsent?: { text: Doc; at: number; isKept: boolean };
  /** Whether this browser could keep something until now. */
  kept?: boolean;
  send: (text: Doc, revision: number, signal: AbortSignal) => Promise<{ revision: number }>;
  setAside: (text: Doc, signal: AbortSignal) => Promise<Version>;
  drafts: Pick<Drafts, "put" | "putNow" | "remove">;
  clock: Clock;
  onState: (state: SaveState) => void;
}

/** What an answer means, by its code and not its number: a proxy says 404 too, but not why. */
export function meaningOf(cause: unknown): "later" | "signed out" | "never" | "not as it is" {
  if (!(cause instanceof ApiError)) return "later";
  const { status, code } = cause;
  if (status === 401 && code !== "server_error") return "signed out";
  if (status < 400 || status >= 500 || status === 429 || code === "server_error") return "later";
  return code === "not_found" || code === "not_allowed" ? "never" : "not as it is";
}

export function createSaver(options: SaverOptions): Saver {
  const { id, user, piece, title, token, unsent, drafts, clock, onState } = options;
  let { revision } = options;
  let state: SaveState = {
    ...{ is: "saved", code: null, kept: options.kept ?? true, locked: false },
    ...{ ended: false, version: null },
  };
  // The newest text, if it has not been sent. It is made from the editor's only once.
  let next: (() => Doc) | null = null;
  // One that was sent and not answered. It may have arrived.
  let sent: Doc | null = null;
  let at = unsent?.at ?? 0;
  /** Goes up with every change, and what it was in the draft and in the last words. */
  let changes = 0;
  let keptAt = -1;
  let lastAt = -1;
  /** Of the drafts that were made. */
  let count = 0;
  /** When the oldest change that was not sent was made. */
  let since: number | null = null;
  // What it is about now: the text, or a version when the text is no longer this window's.
  let aim: "text" | "version" | "nothing" = "text";
  /** How it came to that, to be shown again after signing in. */
  let end: Pick<SaveState, "is" | "code"> | null = null;
  let running: Promise<boolean> | null = null;
  let giveUp: ((soon: boolean) => void) | null = null;
  let isSoon = false;
  let isBack = false;
  let tries = 0;
  let waits = 0;
  let stopped = false;
  const isStopped = () => stopped;
  let callOff = () => undefined as unknown;
  let callOffKeeping: (() => unknown) | null = null;
  let callOffKeepingAgain = () => undefined as unknown;

  const show = (now: Partial<SaveState>) => {
    const before = JSON.stringify(state);
    state = { ...state, ...now };
    if (JSON.stringify(state) !== before) onState(state);
  };
  const isUnsent = () => next !== null || sent !== null;
  const later = (ms: number) => {
    callOff();
    if (!stopped) callOff = clock.after(ms, () => void flush());
  };
  const again = () => {
    later(AGAIN_MS[Math.min(tries, AGAIN_MS.length - 1)] ?? 0);
    tries += 1;
  };

  // --- the draft

  const draftNow = (): Draft | null => {
    const text = next?.() ?? sent;
    if (text === null) return null;
    const own = { id, user, piece, title, token };
    return { ...own, base: revision, text, sent: next === null ? null : sent, at, count: ++count };
  };
  const keep = async (): Promise<boolean> => {
    callOffKeeping?.();
    callOffKeeping = null;
    callOffKeepingAgain();
    if (stopped) return state.kept;
    const draft = draftNow();
    if (draft === null) return true;
    const has = changes;
    try {
      await drafts.put(draft);
      keptAt = Math.max(keptAt, has);
      show({ kept: true });
      return true;
    } catch {
      show({ kept: false });
      callOffKeepingAgain();
      if (!isStopped()) callOffKeepingAgain = clock.after(KEEP_AGAIN_MS, () => void keep());
      return false;
    }
  };
  const keepNow = (): boolean => {
    if (stopped || keptAt === changes || lastAt === changes) return true;
    const draft = draftNow();
    if (draft === null) return true;
    if (!drafts.putNow(draft)) return false;
    lastAt = changes;
    return true;
  };
  const keepSoon = () => {
    callOffKeeping ??= clock.after(KEEP_MS, () => void keep());
  };
  /** The server has said that it has everything up to now. */
  const confirmed = () => {
    if (isUnsent()) {
      // A window that has stopped may have been followed by another, which has the draft now.
      if (!stopped) void keep();
      return;
    }
    callOffKeeping?.();
    callOffKeeping = null;
    // If it stays, it is compared with the server's text the next time, and found to be there.
    drafts.remove(id, count).catch(() => undefined);
  };

  // --- sending

  const answered = <T>(ask: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const controller = new AbortController();
    return new Promise<T>((resolve, reject) => {
      giveUp = (soon) => {
        isSoon = soon;
        reject(new ApiError(0, "offline"));
        controller.abort();
      };
      const callOffWaiting = clock.after(
        Math.min(ANSWER_MS * 2 ** waits, ANSWER_AT_MOST_MS),
        () => {
          waits += 1;
          giveUp?.(false);
        },
      );
      ask(controller.signal)
        .then(resolve, reject)
        .finally(() => {
          callOffWaiting();
          giveUp = null;
        });
    });
  };

  const sendAll = async (): Promise<void> => {
    if (state.is === "waiting") show({ is: "saving" });
    while (isUnsent()) {
      if (sent === null) {
        sent = next?.() ?? null;
        next = null;
        since = null;
      }
      const text = sent;
      if (text === null) break;
      const answer = await answered((signal) => options.send(text, revision, signal));
      // Only the server itself says this, and only of what it has.
      if (typeof answer.revision !== "number") throw new ApiError(0, "offline");
      ({ revision } = answer);
      sent = null;
      tries = 0;
      waits = 0;
      confirmed();
      if (stopped) return;
    }
    show({ is: "saved", code: null });
  };

  const keepVersion = async (): Promise<void> => {
    // The editor is closed first, so that what is typed after this is not lost to it.
    show({ locked: true });
    const read = next;
    if (read === null) return;
    const text = read();
    const version = await answered((signal) => options.setAside(text, signal));
    if (typeof version.id !== "number") throw new ApiError(0, "offline");
    tries = 0;
    waits = 0;
    show({ ...end });
    if (next !== read) {
      later(CALM_MS); // a last key came all the same
      return;
    }
    next = null;
    confirmed();
    show({ version });
  };

  /** From here on the text is not this window's any more. */
  const over = (is: SaveState["is"], code: string, now: "version" | "nothing") => {
    aim = now;
    end = { is, code };
    show(end);
    later(Math.min(CALM_MS, Math.max(0, at + CALM_MS - clock.now()))); // the clock may be put back
  };

  const failed = (cause: unknown): void => {
    const meaning = meaningOf(cause);
    const code = cause instanceof ApiError ? cause.code : "server_error";
    if (meaning === "later") {
      // An earlier version waits just as well as the text does, and is told of in its own words.
      show(end === null ? { is: "offline", code } : end);
      if (isSoon) later(0);
      else again();
      return;
    }
    if (meaning === "signed out") {
      show({ is: "signed_out", code });
      return;
    }
    // It has not arrived, so there is nothing to be sent again.
    const text = sent;
    if (text !== null) next ??= () => text;
    sent = null;
    if (aim === "version" || (meaning === "never" && code !== "not_found")) {
      over("refused", code, "nothing");
      return;
    }
    if (code === "moved_elsewhere") over("moved", code, "version");
    else if (code === "changed_since") over("changed", code, "version");
    else if (code === "in_trash" || code === "not_found") over("refused", code, "version");
    else show({ is: "refused", code });
  };

  const work = async (): Promise<boolean> => {
    isSoon = false;
    try {
      if (aim === "text") await sendAll();
      else if (aim === "version") await keepVersion();
      else show({ locked: true, ended: true });
    } catch (cause) {
      failed(cause);
    }
    return !isUnsent();
  };

  const flush = (): Promise<boolean> => {
    if (running !== null) return running;
    callOff();
    // Signed out, only retry() goes on: it may be someone else who has signed in since.
    const isAway = state.is === "signed_out" && !isBack;
    if (stopped || isAway || (!isUnsent() && aim === "text")) return Promise.resolve(!isUnsent());
    isBack = false;
    running = work().finally(() => {
      running = null;
    });
    return running;
  };

  if (unsent !== undefined) {
    next = () => unsent.text;
    if (unsent.isKept) keptAt = changes;
    state = { ...state, is: "waiting" };
    later(0);
  }

  return {
    state: () => state,
    revision: () => revision,
    flush,
    isSent: () => !isUnsent(),
    keep,
    keepNow,
    isAtRisk: () => !stopped && isUnsent() && (!state.kept || !keepNow()),
    changed(read) {
      let text: Doc | null = null;
      next = () => (text ??= read());
      at = clock.now();
      changes += 1;
      keepSoon();
      if (aim !== "text") {
        show({ version: null });
        later(CALM_MS);
        return;
      }
      if (state.is === "offline" || state.is === "signed_out") return;
      if (state.is === "refused") {
        later(AFTER_LAST_KEY_MS);
        return;
      }
      since ??= at;
      if (state.is === "saved") show({ is: "waiting" });
      later(Math.max(0, Math.min(AFTER_LAST_KEY_MS, since + AT_LEAST_EVERY_MS - at)));
    },
    retry() {
      tries = 0;
      if (giveUp !== null) giveUp(true);
      else if (state.is !== "refused" || aim === "version") {
        isBack = true;
        void flush();
      }
    },
    async stop() {
      if (stopped) return;
      callOff();
      if (isUnsent()) await keep();
      stopped = true;
      callOff();
      callOffKeepingAgain();
    },
    forget() {
      stopped = true;
      callOff();
      callOffKeeping?.();
      callOffKeepingAgain();
      next = null;
      sent = null;
      drafts.remove(id, count).catch(() => undefined);
      show({ is: "changed", locked: true, ended: true, version: null });
    },
  };
}
