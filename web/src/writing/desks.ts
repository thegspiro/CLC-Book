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
 *   changed since, in the trash, or     they are kept as an earlier version, and offered
 *   now part of another piece
 *   gone for good, or never accepted    they stay in this browser, and are offered
 *
 * Where the browser does not take a draft, it is in the window's memory instead (see Keeper), and
 * all of this goes on as it would otherwise. Only closing the window would then lose it.
 *
 * No React here. The browser's part is in useDesks.tsx.
 */

import { ApiError } from "../api";
import { createKeeper, same, type Draft, type Drafts } from "./drafts";
import { newId } from "./ids";
import type { Locks, Release } from "./locks";
import { createSaver, meaningOf, type Clock, type Saver, type SaveState } from "./saving";
import type { Doc, PieceText, Version } from "./types";

/** Whatever changes something is refused with `other_person` if someone else is signed in now. */
export interface WritingServer {
  open: (id: number, device: string, take: boolean) => Promise<{ token: string; piece: PieceText }>;
  read: (id: number) => Promise<PieceText>;
  save: (
    id: number,
    token: string,
    revision: number,
    text: Doc,
    signal?: AbortSignal,
  ) => Promise<{ revision: number }>;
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
  /** Where they are kept too. Without one, only this device has them. */
  version: Version | null;
  /** Whether this browser keeps them. If not, and there is no version, only this window has them. */
  kept: boolean;
  /** Of its draft: another window may have a newer one. */
  count: number;
  /** The loose piece that was made for them, if they are not in it yet. */
  loose: number | null;
}

export interface Waiting {
  piece: number;
  title: string;
  at: number;
  /** Because it is open in another place. */
  held: boolean;
  kept: boolean;
}

export interface News {
  waiting: readonly Waiting[];
  offers: readonly Offer[];
  /** The storage could not be read, so there may be more that is not known yet. */
  isUnread: boolean;
  /** The pieces that are getting another text just now, for which `open` waits. */
  replacing: readonly number[];
}

/** Whoever asks for a desk. It has it from the moment that `open` gives it. */
export interface Screen {
  watch: (state: SaveState) => void;
  /** It is not there any more, so it is given nothing. */
  isGone: () => boolean;
}

export interface Desks {
  /**
   * Opens it to write in, with the unsent words of an earlier window, if they still fit. `back` is
   * when those were typed. `screen` is its watcher then. Fails with NOT_WANTED if that has gone.
   */
  open: (id: number, take: boolean, screen: Screen) => Promise<{ desk: Desk; back: number | null }>;
  /** The piece as this window still has it, because its last words are not saved. */
  here: (id: number) => Desk | undefined;
  /** Saves what is left and lets go of it, unless it is shown again meanwhile. */
  close: (desk: Desk) => Promise<void>;
  /**
   * Opens it for `work`, which has another text put in its place on the server. All unsent words
   * go into the text first, or it fails with NOT_SAVED and changes nothing. No screen gets the
   * piece meanwhile: `here` does not tell of it, and `open` waits. Fails with `open_elsewhere` if
   * it is open in another place and `take` is false, or if a screen of this window shows it, and
   * with `being_restored` if this is done for it already.
   */
  replaceText: <T>(id: number, take: boolean, work: (token: string) => Promise<T>) => Promise<T>;
  /** Sends what windows that are gone have left, one piece after another. */
  run: () => void;
  /** The connection or the person is back. */
  retry: () => void;
  /** The page is out of sight, or closes. */
  hidden: (closes: boolean) => void;
  /** Whether closing the window now would lose words. */
  isAtRisk: () => boolean;
  /** Whether the server has every word that this window knows of, and nothing is being done. */
  isAllSaved: () => boolean;
  /** Tries to put everything that is not saved in the storage. Whether nothing is at risk then. */
  keep: () => Promise<boolean>;
  news: () => News;
  watch: (watcher: () => void) => () => void;
  withdraw: (offer: Offer) => void;
  /**
   * Saves the words of an offer in this new piece, whose own text is empty, and only then takes
   * the offer back. Fails if they are not in it for certain; `loose` then tells where to go on.
   */
  putInto: (offer: Offer, id: number) => Promise<void>;
  /** The person does not want these words any more, which only this device has. */
  discard: (offer: Offer) => void;
  /** Everything that is not saved is left to the drafts. */
  stop: () => Promise<void>;
}

/** The last words could not be sent, so the text was not replaced. */
export const NOT_SAVED = "words_not_saved";
/** The screen that asked for the piece has gone. */
export const NOT_WANTED = "not_wanted";

interface Env {
  user: string;
  device: string;
  server: WritingServer;
  drafts: Drafts;
  /** Of this window, for what the drafts do not take. It may be there longer than the desks. */
  onlyHere: Map<string, Draft>;
  locks: Locks;
  clock: Clock;
  /** Whether the editor can show this text, with nothing missing. */
  canShow: (text: Doc) => boolean | Promise<boolean>;
  isEmpty: (text: Doc) => boolean;
  /** The session has ended, or, with `other_person`, it is someone else's now. */
  signedOut: (code: string) => void;
}

/** How long opening waits for another window that may be sending the same draft just now. */
const WAIT_FOR_CLAIM_MS = 3_000;
/** And for the answer to letting go of it here. */
const LEAVE_MS = 3_000;
/** So long the last words may take before a text is replaced, and then the answer to that. */
const LAST_WORDS_MS = 10_000;
const REPLACE_MS = 45_000;
const LOOK_AGAIN_MS = 60_000;
const AGAIN_MS = 30_000;
const ANSWER_MS = 120_000;

type Outcome =
  | { is: "sent"; now: boolean }
  | { is: "aside"; why: string; version: Version }
  | { is: "held" }
  | { is: "never" | "signed out"; code: string }
  | { is: "later" };

interface Open {
  desk: Desk;
  /** Whom it was given to last. */
  screen: Screen | null;
  /** The id of its draft. */
  draft: string;
  /** The draft that its words came from, if the storage did not let it be replaced. */
  from: Draft | null;
  /** When its last word was typed. */
  at: () => number;
  release: Release;
}

interface Found {
  draft: Draft;
  release: Release;
  outcome: Outcome;
}

export function createDesks(env: Env): Desks {
  const { user, device, server, locks, clock, canShow, isEmpty, signedOut } = env;
  const drafts = createKeeper(env.drafts, env.onlyHere);
  const desks = new Map<number, Open>();
  /** What is being done with the drafts of a piece, so that it is done once at a time. */
  const busy = new Map<number, Promise<unknown>>();
  /** Whose text is being replaced. */
  const replacing = new Set<number>();
  /** Of windows that are gone, by the draft's id. */
  const waiting = new Map<string, Waiting>();
  /** When those were typed that went in and were not told of, by their piece. */
  const wentIn = new Map<number, number>();
  let offers: readonly Offer[] = [];
  let isUnread = false;
  let stopped = false;
  const isStopped = () => stopped;
  let running = false;
  let askedAgain = false;
  let callOff = () => undefined as unknown;
  const watchers = new Set<() => void>();

  const ownIds = () => new Set([...desks.values()].map(({ draft }) => draft));
  const isKept = (id: string) => {
    const open = [...desks.values()].find(({ draft }) => draft === id);
    return open === undefined ? !drafts.isOnlyHere(id) : open.desk.saver.state().kept;
  };
  let news: News = { waiting: [], offers, isUnread, replacing: [] };
  const tell = () => {
    const own = [...desks.values()].flatMap(({ desk }) => {
      const { is, kept } = desk.saver.state();
      if (desk.watcher !== null || is === "saved" || is === "refused") return [];
      if (replacing.has(desk.piece.id)) return []; // it is told of when they cannot be sent
      return [
        { piece: desk.piece.id, title: desk.piece.title, at: clock.now(), held: false, kept },
      ];
    });
    offers = offers.map((one) => {
      const kept = one.version !== null || isKept(one.key);
      return kept === one.kept ? one : { ...one, kept };
    });
    const all = [...waiting].map(([id, one]) => ({ ...one, kept: isKept(id) }));
    const next: News = {
      ...{ waiting: [...all, ...own], offers, isUnread, replacing: [...replacing] },
    };
    const bare = ({ waiting, isUnread, replacing }: News) =>
      JSON.stringify([
        isUnread,
        replacing,
        waiting.map(({ piece, held, kept }) => [piece, held, kept]),
      ]);
    const areSame =
      offers.length === news.offers.length && offers.every((one, at) => one === news.offers[at]);
    if (areSame && bare(next) === bare(news)) return;
    news = next;
    for (const watcher of watchers) watcher();
  };
  const offer = (
    { piece, title, at, text }: Pick<Offer, "piece" | "title" | "at" | "text">,
    more: Pick<Offer, "key" | "why"> & { version?: Version | null; count?: number },
  ) => {
    // One without a count is from this window's own desk, and nobody has a newer one.
    const { key, why, version = null, count = Infinity } = more;
    const before = offers.find((one) => one.key === key);
    const made: Offer = {
      ...{ key, piece, title, at, text, why, version, count },
      ...{ kept: version !== null || isKept(key), loose: before?.loose ?? null },
    };
    offers = before ? offers.map((one) => (one === before ? made : one)) : [...offers, made];
    tell();
  };
  const withdraw = (key: string) => {
    offers = offers.filter((one) => one.key !== key);
    tell();
  };

  const inTime = async <T>(
    ask: (signal: AbortSignal) => Promise<T>,
    ms = ANSWER_MS,
    code = "offline",
  ): Promise<T> => {
    const controller = new AbortController();
    let done = () => undefined as unknown;
    const late = new Promise<never>((_, reject) => {
      done = clock.after(ms, () => {
        reject(new ApiError(0, code));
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
    offer(draft, { key: `v${version.id}`, why, version });
    return { is: "aside", why, version };
  };
  // If it stays, its text is compared the next time and found on the server.
  const forget = ({ id, count }: Pick<Draft, "id" | "count">) =>
    drafts.remove(id, count).catch(() => undefined);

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
        await drafts.update(draft).catch(() => undefined);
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
      // It may have gone into another piece, whose earlier versions then take the words.
      if (cause instanceof ApiError && cause.code === "not_found")
        return setAside(draft, "not_found").catch(whyNot);
      const outcome = whyNot(cause);
      // It was opened only for this, or is not saved here any more, and must not stand in the way
      // of any other window.
      if (draft.token !== found.token || outcome.is === "never") await letGo();
      return outcome;
    }
  };
  const whyNot = (cause: unknown): Outcome => {
    const meaning = meaningOf(cause);
    if (meaning === "later") return { is: "later" };
    const { code } = cause as ApiError;
    if (meaning === "signed out") return { is: "signed out", code };
    if (code === "open_elsewhere" || code === "still_writing") return { is: "held" };
    // Someone was quicker after all. The next look tells.
    if (code === "changed_since" || code === "moved_elsewhere") return { is: "later" };
    return { is: "never", code };
  };
  /** For a draft that was found only after its piece was opened here: it cannot go in any more. */
  const finishLate = (draft: Draft) => setAside(draft, "found_late").catch(whyNot);

  /** Those of this piece that no other window has, each tried once, the newest first. */
  const endWorkOn = async (
    id: number,
    all: Draft[],
    wait: number,
    end = finish,
  ): Promise<Found[]> => {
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
        const { drafts: now, isAll } = await drafts.look(user);
        const fresh = now.find((draft) => draft.id === one.draft.id);
        if (fresh === undefined && !isAll) continue; // later
        if (fresh === undefined) {
          one.outcome = { is: "sent", now: false };
          continue;
        }
        one.draft = fresh;
        one.outcome = await end(fresh);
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
        offer(draft, { key: draft.id, why: outcome.code, count: draft.count });
      } else {
        const { piece, title, at } = draft;
        waiting.set(draft.id, { piece, title, at, held: outcome.is === "held", kept: true });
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
    await drafts.keepAgain(ownIds());
    const { drafts: all, isAll } = await drafts.look(user);
    isUnread = !isAll;
    if (isAll) {
      const there = new Set(all.map(({ id }) => id));
      for (const id of [...waiting.keys()]) if (!there.has(id)) waiting.delete(id);
    } else again = AGAIN_MS;
    if (env.onlyHere.size > 0) again ??= LOOK_AGAIN_MS;
    const isKnown = ({ id, count }: Draft) =>
      offers.some((one) => one.key === id && one.count >= count);
    for (const id of new Set(all.map(({ piece }) => piece))) {
      if (stopped || busy.has(id)) continue;
      const found = await alone(id, async () => {
        const open = desks.get(id);
        const left = all.filter(
          (draft) => !isKnown(draft) && draft.id !== open?.draft && draft.id !== open?.from?.id,
        );
        const end = open === undefined ? finish : finishLate;
        const found = await endWorkOn(id, left, 0, end).catch(() => []);
        for (const { release } of found) release();
        return found;
      });
      for (const { outcome } of found)
        if (outcome.is === "signed out") {
          if (!isStopped()) signedOut(outcome.code);
          tell();
          return; // until retry()
        }
      const states = new Set(found.map(({ outcome }) => outcome.is));
      if (states.has("held")) again ??= LOOK_AGAIN_MS;
      if (states.has("later")) again = AGAIN_MS;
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

  /** Whether no screen shows it. One that has gone before the desk came has no say in it. */
  const isFree = ({ desk, screen }: Open): boolean => {
    if (screen !== null && screen.watch === desk.watcher && screen.isGone()) desk.watcher = null;
    return desk.watcher === null;
  };

  const close = async (desk: Desk): Promise<void> => {
    const { id } = desk.piece;
    const isSent = await desk.saver.flush();
    if (!isSent) tell();
    if (!isSent && desk.saver.state().is !== "refused") return; // it stays, and goes on trying
    // In its turn, so that whoever waits for the piece has the desk before it goes, or finds that
    // the server has heard of it. Not in between.
    if (await alone(id, () => end(desk))) run();
  };
  /**
   * Lets go of it, if no screen has it now. Only within alone(), where nobody else is given a desk
   * of this piece. Returns whether there are words left to be ended like those of other windows.
   */
  const end = async (desk: Desk): Promise<boolean> => {
    const { saver, piece, token } = desk;
    const here = desks.get(piece.id);
    if (here?.desk !== desk || !isFree(here)) return false;
    const { is, code, ended, locked } = saver.state();
    if (saver.isSent()) {
      drop(desk);
      if (is !== "moved") await leave(piece.id, token);
      return false;
    }
    if (is !== "refused") return false;
    const words = { piece: piece.id, title: piece.title, at: here.at(), text: desk.read() };
    // In the storage if that works, and in any case in this window's memory, from here on.
    const stopping = saver.stop();
    drop(desk);
    // Nothing more can be done for it here. The rest is ended like that of any other window.
    if (ended || !locked) offer(words, { key: here.draft, why: code ?? "" });
    await stopping;
    await leave(piece.id, token);
    return true;
  };
  const leave = (id: number, token: string) => {
    const left = server.leave(id, token).catch(() => undefined);
    return Promise.race([
      left,
      new Promise((done) =>
        clock.after(LEAVE_MS, () => {
          done(null);
        }),
      ),
    ]);
  };

  const open = (id: number, take: boolean, screen: Screen) =>
    alone(id, async () => {
      const goneBy = () => new ApiError(0, NOT_WANTED);
      // Here and not later, so that there is no moment in which the desk is nobody's.
      const give = (own: Open, back: number | null) => {
        own.screen = screen;
        own.desk.watcher = screen.watch;
        return { desk: own.desk, back };
      };
      if (screen.isGone()) throw goneBy();
      const left = desks.get(id);
      if (left !== undefined) {
        if (left.desk.watcher !== screen.watch && !isFree(left))
          throw new ApiError(409, "open_elsewhere");
        // One whose text is this window's no more is of no use, once its words are safe.
        const { is } = left.desk.saver.state();
        if (left.desk.saver.isSent() && is !== "saved") await end(left.desk);
        else {
          void left.desk.saver.flush();
          return give(left, null);
        }
      }
      const { own, back } = await openNow(id, take);
      if (!screen.isGone()) return give(own, back);
      // With words that are not sent yet it stays, for whoever comes next, or until they are.
      if (own.desk.saver.isSent()) await end(own.desk);
      else void close(own.desk);
      throw goneBy();
    });

  const replaceText = async <T>(
    id: number,
    take: boolean,
    work: (token: string) => Promise<T>,
  ): Promise<T> => {
    if (replacing.has(id)) throw new ApiError(409, "being_restored");
    const shown = desks.get(id);
    if (shown !== undefined && !isFree(shown)) throw new ApiError(409, "open_elsewhere");
    replacing.add(id);
    tell();
    const isSaved = ({ saver }: Desk) => inTime(() => saver.flush(), LAST_WORDS_MS, NOT_SAVED);
    try {
      return await alone(id, async () => {
        const last = desks.get(id)?.desk;
        if (last !== undefined) {
          // Words that are refused for good become a version, or are offered.
          if ((await isSaved(last)) || last.saver.state().is === "refused") await end(last);
          if (desks.get(id)?.desk === last) throw new ApiError(0, NOT_SAVED);
        }
        const { desk } = (await openNow(id, take)).own;
        if (!(await isSaved(desk))) throw new ApiError(0, NOT_SAVED);
        try {
          return await inTime(() => work(desk.token), REPLACE_MS);
        } finally {
          await end(desk); // it has the text from before
        }
      });
    } finally {
      replacing.delete(id);
      // With words that could not be sent. A screen that waits for it has it before this.
      const left = desks.get(id)?.desk;
      if (left !== undefined) void close(left);
      tell();
    }
  };

  const openNow = async (id: number, take: boolean) => {
    const { drafts: all, isAll } = await drafts.look(user);
    isUnread = !isAll;
    const found = await endWorkOn(id, all, WAIT_FOR_CLAIM_MS).catch(() => []);
    try {
      const { token, piece } = await server.open(id, device, take);
      const own = newId();
      const release = await locks.hold(own);
      let back = wentIn.get(id) ?? null;
      wentIn.delete(id);
      let unsent: { text: Doc; at: number; isKept: boolean } | undefined;
      let from: Draft | null = null;
      for (const { draft, outcome } of found) {
        const { at } = draft;
        if (outcome.is === "sent" || outcome.is === "aside") continue;
        if (same(piece.text, draft.text)) await forget(draft);
        else if (unsent === undefined && fits(draft, piece) && (await canShow(draft.text))) {
          const { title, revision: base } = piece;
          const isKept = await drafts
            .replace(draft, { ...draft, id: own, title, token, base, sent: null, count: 0 })
            .then(
              () => true,
              () => false,
            );
          if (!isKept) from = draft;
          unsent = { text: draft.text, at, isKept };
          back = at;
        } else {
          const { is } = await setAside(draft, "changed_since").catch(() => ({ is: "later" }));
          if (is === "later") continue; // it stays, and is tried again by itself
        }
        waiting.delete(draft.id);
        offers = offers.filter(({ key }) => key !== draft.id);
      }
      const { title, revision } = piece;
      const saver = createSaver({
        ...{ id: own, user, piece: id, title, token, revision, drafts, clock },
        kept: isAll && unsent?.isKept !== false,
        ...(unsent === undefined ? {} : { unsent }),
        send: (text, base, signal) => server.save(id, token, base, text, signal),
        setAside: (text, signal) => server.setAside(id, text, signal),
        onState(state) {
          if (state.version !== null ? state.version.id !== told : isEnded(state)) offerFrom(state);
          told = state.version?.id ?? null;
          const open = desks.get(id);
          if (state.is === "saved" && open?.desk === desk && open.from !== null) {
            void forget(open.from);
            open.from = null;
          }
          desk.watcher?.(state);
          if (state.is === "signed_out") signedOut(state.code ?? "");
          if (desk.watcher === null && (state.is === "saved" || state.version !== null))
            void close(desk);
          tell();
        },
      });
      let changedAt = unsent?.at ?? clock.now();
      let told: number | null = null;
      const isEnded = ({ is, ended }: SaveState) => is === "refused" && ended;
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
          // A last key that was quicker than the lock.
          if (isEnded(saver.state())) offerFrom(saver.state());
        },
      };
      const opened: Open = {
        ...{ desk, screen: null, draft: own, from, at: () => changedAt, release },
      };
      desks.set(id, opened);
      tell();
      return { own: opened, back };
    } finally {
      for (const { release } of found) release();
      if (!isAll || found.some(({ outcome: { is } }) => is === "later" || is === "held"))
        later(AGAIN_MS);
    }
  };

  /** What is only in this window, apart from what is open. */
  const notOpen = () => {
    const own = ownIds();
    return drafts.onlyHere(user).filter(({ id }) => !own.has(id));
  };
  const isAtRisk = () =>
    [...desks.values()].some(({ desk }) => desk.saver.isAtRisk()) ||
    notOpen().some((draft) => drafts.isOnlyHere(draft.id) || !drafts.putNow(draft));
  const isAllSaved = () =>
    waiting.size + replacing.size + env.onlyHere.size === 0 &&
    offers.every(({ version }) => version !== null) &&
    [...desks.values()].every(({ desk }) => desk.saver.isSent());
  /** Loose pieces that were opened for words to go into. */
  const tried = new Set<number>();

  return {
    open,
    here: (id) => (replacing.has(id) ? undefined : desks.get(id)?.desk),
    close,
    replaceText,
    run,
    retry() {
      for (const { desk } of desks.values()) desk.saver.retry();
      run();
    },
    hidden(closes) {
      if (closes) for (const draft of notOpen()) drafts.putNow(draft);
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
    isAtRisk,
    isAllSaved,
    async keep() {
      await Promise.all([...desks.values()].map(({ desk }) => desk.saver.keep()));
      await drafts.keepAgain(ownIds());
      tell();
      return !isAtRisk();
    },
    news: () => news,
    watch(watcher) {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
    withdraw(offer) {
      withdraw(offer.key);
    },
    async putInto(offer, id) {
      const here = desks.get(offer.piece);
      const own = here?.draft === offer.key ? here : undefined;
      const read = () => own?.desk.read() ?? offer.text;
      const isAgain = tried.has(id);
      tried.add(id); // before it is asked, as only the answer may be lost
      const remember = (loose: number | null) => {
        offers = offers.map((one) => (one.key === offer.key ? { ...one, loose } : one));
        tell();
      };
      remember(id);
      try {
        // If it was opened for this before, it is still open for this.
        const { token, piece } = await inTime(() => server.open(id, device, isAgain));
        let { revision } = piece;
        while (!same(piece.text, read())) {
          // Someone has written in it meanwhile, and that is theirs.
          if (!isEmpty(piece.text)) throw new ApiError(409, "changed_since");
          const text = read();
          const saved = await inTime((signal) => server.save(id, token, revision, text, signal));
          if (typeof saved.revision !== "number") throw new ApiError(0, "offline");
          ({ revision } = saved);
          if (same(text, read())) break;
        }
        if (own === undefined) await forget({ id: offer.key, count: offer.count });
        else {
          own.desk.saver.forget();
          drop(own.desk);
        }
        withdraw(offer.key);
        await inTime(() => server.leave(id, token)).catch(() => undefined);
      } catch (cause) {
        const code = cause instanceof ApiError ? cause.code : "";
        if (["not_found", "in_trash", "changed_since"].includes(code)) remember(null);
        throw cause;
      }
    },
    discard(offer) {
      const here = desks.get(offer.piece);
      if (here?.draft === offer.key) {
        here.desk.saver.forget();
        drop(here.desk);
      } else void forget({ id: offer.key, count: offer.count });
      withdraw(offer.key);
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
