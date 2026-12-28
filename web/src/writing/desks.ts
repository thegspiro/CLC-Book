/**
 * The pieces that are open in this window, and the unsent words of windows that are gone.
 *
 * What a window leaves behind is a draft, with the token it saved with. Whoever finds it first
 * tries to end that window's work in its place, with the same two requests: once more the text
 * whose answer was lost, and then the newest. The server takes them as long as nobody has opened
 * or changed the piece since. If it does not:
 *
 *   open elsewhere, but not changed     the words wait, or come into the text when the person
 *                                       chooses Continue here
 *   changed since, or in the trash      they are kept as an earlier version, and offered
 *   gone for good, or never accepted    they stay in this browser, and are offered
 *
 * No React here. The browser's part is in useDesks.tsx.
 */

import { ApiError } from "../api";
import { same, type Draft, type Drafts } from "./drafts";
import { newId } from "./ids";
import type { Locks, Release } from "./locks";
import { createSaver, meaningOf, type Clock, type Saver, type SaveState } from "./saving";
import type { Doc, PieceText, Version } from "./types";

export interface WritingServer {
  open: (id: number, device: string, take: boolean) => Promise<{ token: string; piece: PieceText }>;
  read: (id: number) => Promise<PieceText>;
  /** Refuses with `other_person` if someone else is signed in now. */
  save: (
    id: number,
    token: string,
    revision: number,
    text: Doc,
    signal?: AbortSignal,
  ) => Promise<{ revision: number }>;
  /** The same: it would be kept in the name of whoever is signed in. */
  setAside: (id: number, text: Doc, signal?: AbortSignal) => Promise<Version>;
  leave: (id: number, token: string, closing?: boolean) => Promise<void>;
}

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

/** Words that did not go into their text, for the person to do something with. */
export interface Offer {
  key: string;
  piece: number;
  title: string;
  at: number;
  text: Doc;
  /** The server's code for it. */
  why: string;
  /** Where they are kept too. Without one, only this browser has them. */
  version: Version | null;
}

export interface Waiting {
  piece: number;
  title: string;
  at: number;
  /** Because it is open in another place. */
  held: boolean;
}

export interface News {
  waiting: readonly Waiting[];
  offers: readonly Offer[];
}

export interface Desks {
  /**
   * Opens it to write in, with the unsent words of an earlier window, if they still fit. `back` is
   * when those were typed.
   */
  open: (id: number, take: boolean) => Promise<{ desk: Desk; back: number | null }>;
  /** The piece as this window still has it, because its last words are not saved. */
  here: (id: number) => Desk | undefined;
  /** Saves what is left and lets go of it, unless it is shown again meanwhile. */
  close: (desk: Desk) => Promise<void>;
  /** Sends what windows that are gone have left, one piece after another. */
  run: () => void;
  /** The connection or the person is back. */
  retry: () => void;
  /** The page is out of sight, or closes. */
  hidden: (closes: boolean) => void;
  /** Whether closing the window now would lose words. */
  isAtRisk: () => boolean;
  news: () => News;
  watch: (watcher: () => void) => () => void;
  withdraw: (offer: Offer) => void;
  /** Lets the words of an offer go into this new piece, whose own text is empty. */
  putInto: (offer: Offer, id: number) => Promise<void>;
  /** Everything that is not saved is left to the drafts. */
  stop: () => Promise<void>;
}

interface Env {
  user: string;
  device: string;
  server: WritingServer;
  drafts: Drafts;
  locks: Locks;
  clock: Clock;
  /** Whether the editor can show this text, with nothing missing. */
  canShow: (text: Doc) => boolean | Promise<boolean>;
  /** The session has ended, or, with `other_person`, it is someone else's now. */
  signedOut: (code: string) => void;
}

/** How long opening waits for another window that may be sending the same draft just now. */
const WAIT_FOR_CLAIM_MS = 3_000;
/** And for the answer to letting go of it here. */
const LEAVE_MS = 3_000;
const LOOK_AGAIN_MS = 60_000;
const AGAIN_MS = 30_000;
const ANSWER_MS = 120_000;

type Outcome =
  | { is: "sent"; now: boolean }
  | { is: "aside"; why: string; version: Version }
  | { is: "held" }
  | { is: "never" | "signed out"; code: string }
  | { is: "later" };

interface Found {
  draft: Draft;
  release: Release;
  outcome: Outcome;
}

export function createDesks(env: Env): Desks {
  const { user, device, server, drafts, locks, clock, canShow, signedOut } = env;
  const desks = new Map<number, { desk: Desk; draft: string; release: Release }>();
  /** What is being done with the drafts of a piece, so that it is done once at a time. */
  const busy = new Map<number, Promise<unknown>>();
  /** Of windows that are gone, by the draft's id. */
  const waiting = new Map<string, Waiting>();
  /** When those were typed that went in and were not told of, by their piece. */
  const wentIn = new Map<number, number>();
  let offers: readonly Offer[] = [];
  let stopped = false;
  const isStopped = () => stopped;
  let running = false;
  let askedAgain = false;
  let callOff = () => undefined as unknown;
  const watchers = new Set<() => void>();

  let news: News = { waiting: [], offers };
  const tell = () => {
    const own = [...desks.values()].flatMap(({ desk }) => {
      const { is } = desk.saver.state();
      if (desk.watcher !== null || is === "saved" || is === "refused") return [];
      return [{ piece: desk.piece.id, title: desk.piece.title, at: clock.now(), held: false }];
    });
    const next: News = { waiting: [...waiting.values(), ...own], offers };
    const bare = ({ waiting, offers }: News) =>
      JSON.stringify([waiting.map(({ piece, held }) => [piece, held]), offers.map((o) => o.key)]);
    if (bare(next) === bare(news)) return;
    news = next;
    for (const watcher of watchers) watcher();
  };
  const offer = (draft: Omit<Offer, "key" | "why" | "version">, more: Partial<Offer>) => {
    const { piece, title, at, text } = draft;
    const made: Offer = {
      ...{ key: `v${more.version?.id}`, piece, title, at, text, why: "", version: null },
      ...more,
    };
    offers = [...offers.filter(({ key }) => key !== made.key), made];
    tell();
  };

  const inTime = async <T>(ask: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const controller = new AbortController();
    let done = () => undefined as unknown;
    const late = new Promise<never>((_, reject) => {
      done = clock.after(ANSWER_MS, () => {
        reject(new ApiError(0, "offline"));
        controller.abort();
      });
    });
    return Promise.race([ask(controller.signal), late]).finally(() => done());
  };

  /** Two drafts at one piece, or a draft and an open one, never at the same time. */
  const alone = async <T>(id: number, work: () => Promise<T>): Promise<T> => {
    while (busy.has(id)) await busy.get(id);
    const doing = work();
    const settled = doing.catch(() => undefined);
    busy.set(id, settled);
    try {
      return await doing;
    } finally {
      if (busy.get(id) === settled) busy.delete(id);
    }
  };

  // --- what windows that are gone have left

  /** Whether nothing was written since the draft, except what it had sent itself. */
  const fits = ({ base, sent, text }: Draft, now: { text: Doc; revision: number }) =>
    now.revision === base ||
    (now.revision === base + 1 && same(now.text, sent ?? text)) ||
    same(now.text, text);

  const setAside = async (draft: Draft, why: string): Promise<Outcome> => {
    const version = await inTime((signal) => server.setAside(draft.piece, draft.text, signal));
    if (typeof version.id !== "number") throw new ApiError(0, "offline");
    await forget(draft);
    offer(draft, { why, version });
    return { is: "aside", why, version };
  };
  // If it stays, its text is compared the next time and found on the server.
  const forget = (draft: Draft) => drafts.remove(draft.id).catch(() => undefined);

  /** Ends the work of the window that left it, as that window would have. */
  const finish = async (found: Draft): Promise<Outcome> => {
    let draft = found;
    const letGo = () => inTime(() => server.leave(draft.piece, draft.token)).catch(() => undefined);
    const save = async (text: Doc) => {
      const { piece, token, base } = draft;
      const { revision } = await inTime((signal) => server.save(piece, token, base, text, signal));
      if (typeof revision !== "number") throw new ApiError(0, "offline");
      return revision;
    };
    const finishText = async (): Promise<Outcome> => {
      if (draft.sent !== null && !same(draft.sent, draft.text)) {
        draft = { ...draft, base: await save(draft.sent), sent: null };
        await drafts.put(draft).catch(() => undefined);
      }
      await save(draft.text);
      await forget(draft);
      // Waited for, or this window's own opening would come before it, and find it open.
      await letGo();
      return { is: "sent", now: true };
    };
    try {
      try {
        return await finishText();
      } catch (cause) {
        const code = cause instanceof ApiError ? cause.code : "";
        if (code === "in_trash") return await setAside(draft, code);
        if (code !== "moved_elsewhere" && code !== "changed_since") throw cause;
        const now = await inTime(() => server.read(draft.piece));
        if (same(now.text, draft.text)) {
          await forget(draft);
          return { is: "sent", now: false };
        }
        if (now.place === "trash") return await setAside(draft, "in_trash");
        if (!fits(draft, now)) return await setAside(draft, "changed_since");
        if (code === "changed_since") draft = { ...draft, base: now.revision, sent: null };
        else {
          // Whoever had it since may be long gone, but only opening it anew tells.
          const { token, piece } = await inTime(() => server.open(draft.piece, device, false));
          const isFit = fits(draft, piece);
          draft = { ...draft, token, base: piece.revision, sent: null };
          if (!isFit) {
            await letGo();
            return await setAside(draft, "changed_since");
          }
        }
        return await finishText();
      }
    } catch (cause) {
      const meaning = meaningOf(cause);
      // It was opened only for this, and must not stand in the way of any other window.
      if (draft.token !== found.token) await letGo();
      if (meaning === "later") return { is: "later" };
      const { code } = cause as ApiError;
      if (meaning === "signed out") return { is: "signed out", code };
      if (code === "open_elsewhere" || code === "still_writing") return { is: "held" };
      // Someone was quicker after all. The next look tells.
      if (code === "changed_since" || code === "moved_elsewhere") return { is: "later" };
      return { is: "never", code };
    }
  };

  /** Those of this piece that no other window has, each tried once, the newest first. */
  const endWorkOn = async (id: number, all: Draft[], wait: number): Promise<Found[]> => {
    const found: Found[] = [];
    for (const draft of all) {
      if (draft.piece !== id) continue;
      const release = await locks.claim(draft.id, wait);
      if (release !== null) found.push({ draft, release, outcome: { is: "later" } });
    }
    found.sort((a, b) => b.draft.at - a.draft.at);
    const isLeft = ({ outcome: { is } }: Found) => is !== "sent" && is !== "aside";
    // Once more if one of them went in, since the others then no longer fit.
    for (let round = 0; round < 2; round++) {
      let went = false;
      for (const one of found) {
        if (!isLeft(one)) continue;
        // The window may have gone on with it until a moment ago.
        const fresh = (await drafts.of(user)).find((draft) => draft.id === one.draft.id);
        if (fresh === undefined) {
          one.outcome = { is: "sent", now: false };
          continue;
        }
        one.draft = fresh;
        one.outcome = await finish(fresh);
        if (one.outcome.is === "sent") went = true;
      }
      if (!went || !found.some(isLeft)) break;
    }
    for (const one of found) {
      const { draft, outcome } = one;
      if (outcome.is === "sent" && outcome.now)
        wentIn.set(id, Math.max(wentIn.get(id) ?? 0, draft.at));
      if (outcome.is === "sent" || outcome.is === "aside") {
        waiting.delete(draft.id);
        offers = offers.filter(({ key }) => key !== draft.id);
      } else if (outcome.is === "never") {
        waiting.delete(draft.id);
        offer(draft, { key: draft.id, why: outcome.code });
      } else {
        const { piece, title, at } = draft;
        waiting.set(draft.id, { piece, title, at, held: outcome.is === "held" });
      }
    }
    tell();
    return found;
  };

  const later = (ms: number) => {
    callOff();
    if (!stopped) callOff = clock.after(ms, run);
  };

  const run = (): void => {
    askedAgain = true;
    if (running || stopped) return;
    running = true;
    void runAll().finally(() => {
      running = false;
      if (askedAgain) run();
    });
  };
  const runAll = async (): Promise<void> => {
    askedAgain = false;
    callOff();
    let again: number | null = null;
    try {
      const all = await drafts.of(user);
      const there = new Set(all.map(({ id }) => id));
      for (const id of [...waiting.keys()]) if (!there.has(id)) waiting.delete(id);
      const known = new Set(offers.map(({ key }) => key));
      for (const id of new Set(all.map(({ piece }) => piece))) {
        // What is open here is looked after by its own window.
        if (stopped || desks.has(id) || busy.has(id)) continue;
        const left = all.filter((draft) => !known.has(draft.id));
        const found = await alone(id, async () => {
          const found = await endWorkOn(id, left, 0);
          for (const { release } of found) release();
          return found;
        });
        for (const { outcome } of found)
          if (outcome.is === "signed out") {
            if (!isStopped()) signedOut(outcome.code);
            return; // until retry()
          }
        const states = new Set(found.map(({ outcome }) => outcome.is));
        if (states.has("held")) again ??= LOOK_AGAIN_MS;
        if (states.has("later")) again = AGAIN_MS;
      }
    } catch {
      // Nothing can be read here. The writing page says so.
      return;
    }
    if (again !== null) later(again);
    tell();
  };

  // --- what is open here

  const drop = (desk: Desk) => {
    const here = desks.get(desk.piece.id);
    if (here?.desk !== desk) return;
    desks.delete(desk.piece.id);
    here.release();
    tell();
  };

  const close = async (desk: Desk): Promise<void> => {
    const { saver, piece, token } = desk;
    const isSaved = await saver.flush();
    if (desk.watcher !== null || desks.get(piece.id)?.desk !== desk) return;
    if (!isSaved) {
      tell();
      if (saver.state().is !== "refused") return; // it stays, and goes on trying
      // Nothing more can be done here, so the draft is offered like that of any other window.
      await saver.stop();
      drop(desk);
      run();
      return;
    }
    drop(desk);
    if (saver.state().is === "moved") return;
    // Whoever comes back at once waits for it, or would find it open in this very window.
    await alone(piece.id, () => {
      const left = server.leave(piece.id, token).catch(() => undefined);
      return Promise.race([
        left,
        new Promise((done) =>
          clock.after(LEAVE_MS, () => {
            done(null);
          }),
        ),
      ]);
    });
  };

  const openNow = async (id: number, take: boolean) => {
    let kept = true;
    let found: Found[] = [];
    try {
      const all = await drafts.of(user);
      found = await endWorkOn(id, all, WAIT_FOR_CLAIM_MS);
    } catch {
      kept = false;
    }
    try {
      const { token, piece } = await server.open(id, device, take);
      const own = newId();
      const release = await locks.hold(own);
      let back = wentIn.get(id) ?? null;
      wentIn.delete(id);
      let unsent: { text: Doc; at: number } | undefined;
      for (const { draft, outcome } of found) {
        const { at } = draft;
        if (outcome.is === "sent" || outcome.is === "aside") continue;
        if (same(piece.text, draft.text)) await forget(draft);
        else if (unsent === undefined && fits(draft, piece) && (await canShow(draft.text))) {
          unsent = { text: draft.text, at };
          back = at;
          const { title, revision: base } = piece;
          await drafts
            .replace(draft.id, { ...draft, id: own, title, token, base, sent: null })
            .catch(() => undefined);
        } else {
          const { is } = await setAside(draft, "changed_since").catch(() => ({ is: "later" }));
          if (is === "later") continue; // it stays, and is tried again by itself
        }
        waiting.delete(draft.id);
        offers = offers.filter(({ key }) => key !== draft.id);
      }
      const { title, revision } = piece;
      const saver = createSaver({
        ...{ id: own, user, piece: id, title, token, revision, drafts, clock, kept },
        ...(unsent === undefined ? {} : { unsent }),
        send: (text, base, signal) => server.save(id, token, base, text, signal),
        setAside: (text, signal) => server.setAside(id, text, signal),
        onState(state) {
          if (state.version !== null || (state.is === "refused" && state.locked)) offerFrom(state);
          desk.watcher?.(state);
          if (state.is === "signed_out") signedOut(state.code ?? "");
          if (desk.watcher === null && (state.is === "saved" || state.version !== null))
            void close(desk);
          tell();
        },
      });
      let changedAt = unsent?.at ?? clock.now();
      const offerFrom = ({ code, version }: SaveState) => {
        const words = { piece: id, title, at: changedAt, text: desk.read() };
        offer(words, { key: version === null ? own : `v${version.id}`, why: code ?? "", version });
      };
      const text = unsent?.text ?? piece.text;
      const desk: Desk = {
        ...{ piece, token, saver, watcher: null, read: () => text },
        changed(read) {
          desk.read = read;
          changedAt = clock.now();
          saver.changed(read);
        },
      };
      desks.set(id, { desk, draft: own, release });
      tell();
      return { desk, back };
    } finally {
      for (const { release } of found) release();
      if (found.some(({ outcome }) => outcome.is === "later" || outcome.is === "held"))
        later(AGAIN_MS);
    }
  };

  return {
    open: (id, take) => alone(id, () => openNow(id, take)),
    here: (id) => desks.get(id)?.desk,
    close,
    run,
    retry() {
      for (const { desk } of desks.values()) desk.saver.retry();
      run();
    },
    hidden(closes) {
      for (const { desk } of desks.values()) {
        const { piece, token, saver } = desk;
        saver.keepNow();
        void saver.keep();
        const wasSaved = saver.state().is === "saved";
        void saver.flush();
        // After the save, which then lets another device open it at once. If it overtakes that,
        // the save opens it again, and it is let go of after two minutes.
        if (closes && (wasSaved || saver.state().is === "saving"))
          server.leave(piece.id, token, true).catch(() => undefined);
      }
    },
    isAtRisk: () =>
      [...desks.values()].some(({ desk: { saver } }) => {
        const { is, kept, version } = saver.state();
        return is !== "saved" && version === null && !kept;
      }),
    news: () => news,
    watch(watcher) {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
    withdraw(offer) {
      offers = offers.filter((one) => one !== offer);
      tell();
    },
    async putInto(offer, id) {
      const here = desks.get(offer.piece);
      if (here?.draft === offer.key) {
        await here.desk.saver.stop(); // or it would keep them for the old piece again
        drop(here.desk);
      }
      const draft = (await drafts.of(user)).find((one) => one.id === offer.key);
      if (draft === undefined) return;
      const { token, piece } = await server.open(id, device, false);
      const moved = { ...draft, piece: id, title: piece.title, token };
      await drafts.replace(draft.id, { ...moved, base: piece.revision, sent: null });
      offers = offers.filter((one) => one !== offer);
      tell();
      const outcome = await finish({ ...moved, base: piece.revision, sent: null });
      if (outcome.is !== "sent") run();
    },
    async stop() {
      stopped = true;
      callOff();
      const all = [...desks.values()];
      desks.clear();
      await Promise.all(
        all.map(async ({ desk, release }) => {
          desk.watcher = null;
          await desk.saver.stop();
          release();
        }),
      );
    },
  };
}
