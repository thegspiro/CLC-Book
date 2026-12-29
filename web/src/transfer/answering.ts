/**
 * What the person decides, shown at once and sent right after, in the order in which it was
 * decided. Until the server has it, it is kept in this browser too, so a reload loses nothing.
 */

import { ApiError } from "../api";
import { isEnded } from "../session";
import { recall, remember } from "../stored";
import type { ImportServer } from "./server";
import { Telling } from "./telling";
import type { Answer } from "./types";

/** The most that the server takes at once. */
const AT_ONCE = 100;
/** After the last letter of a title. */
const TYPED_MS = 800;
const WAITS_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
/** Nothing that is still to be sent can be answered any more. */
const OVER = new Set(["brought_in", "not_found", "not_ready"]);

/** By the kind and the item. */
export type Answers = ReadonlyMap<string, NonNullable<Answer["value"]>>;
export const placeOf = ({ kind, item }: Pick<Answer, "kind" | "item">) => `${kind} ${item}`;

export interface Decided {
  answers: Answers;
  /** How many are not saved yet. */
  waiting: number;
  /** Why the last try failed. */
  error: string | null;
  /** These were refused and are gone. They stay here until the person has read of it. */
  refused: readonly Answer[];
  /**
   * The import is not there to be answered any more, as when it was brought in from another window.
   * "lost" if there were answers that nobody has now.
   */
  isOver: "over" | "lost" | null;
}

function overlaid(saved: Answers, log: readonly Answer[]): Answers {
  const all = new Map(saved);
  for (const one of log)
    if (one.value === null) all.delete(placeOf(one));
    else all.set(placeOf(one), one.value);
  return all;
}
const asMap = (answers: readonly Answer[]) => overlaid(new Map(), answers);

const KEPT = "import.answers";
interface Kept {
  id: number;
  log: Answer[];
}
/** What each window has not sent yet, by a name that the window gives itself. */
const keptFor = (user: string): [string, Kept][] =>
  Object.entries((recall(KEPT, user) ?? {}) as Record<string, Kept | undefined>).flatMap(
    ([window, one]): [string, Kept][] => (Array.isArray(one?.log) ? [[window, one]] : []),
  );

export class Answering extends Telling<Decided> {
  readonly #server: ImportServer;
  readonly #user: string;
  readonly id: number;
  readonly #window = Math.random().toString(36).slice(2);
  #saved: Answers;
  /** When the server last said what it has. */
  #savedAt = 0;
  #log: Answer[];
  /** So many of the first are on their way. */
  #sent = 0;
  #isSending = false;
  /** Another window may have answered since. */
  #isBehind = false;
  /** Whether one was refused since somebody waits for all of them. */
  #wasRefused: string | null = null;
  #most = AT_ONCE;
  #tries = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #waiting: { done: () => void; failed: (error: unknown) => void }[] = [];

  constructor(server: ImportServer, user: string, id: number, saved: readonly Answer[]) {
    // Also of windows that were closed. If one is still open, both send the same.
    const log = keptFor(user).flatMap(([, kept]) => (kept.id === id ? kept.log : []));
    super({
      answers: overlaid(asMap(saved), log),
      ...{ waiting: log.length, error: null, refused: [], isOver: null },
    });
    this.#server = server;
    this.#user = user;
    this.id = id;
    this.#saved = asMap(saved);
    this.#log = log;
    if (log.length === 0) return;
    this.#keep(true);
    this.#later(0);
  }

  /** What the server had when it was asked, at that moment of performance.now(). */
  readonly renew = (saved: readonly Answer[], asked: number): void => {
    if (asked >= this.#savedAt) this.#saved = asMap(saved);
    this.#say({ isOver: null, error: null });
    if (this.#log.length > 0) this.go();
  };

  /** `isTyped` is for what may change with the next letter. */
  readonly give = (answers: readonly Answer[], isTyped = false): void => {
    if (answers.length === 0) return;
    const last = this.#log.at(-1);
    const [first] = answers;
    if (isTyped && last !== undefined && first !== undefined && this.#log.length > this.#sent)
      if (placeOf(last) === placeOf(first)) this.#log = this.#log.slice(0, -1);
    this.#log = [...this.#log, ...answers];
    this.#keep();
    this.#say({ isOver: null });
    // One that failed waits for its turn, and what was typed for the next letter.
    if (this.now().error === null) this.#later(isTyped ? TYPED_MS : 0);
  };

  /** Sends what waits, now. */
  readonly go = (): void => {
    this.#later(0);
  };

  /** Asks what the server has by now, for when another window may have answered. */
  readonly refresh = (): void => {
    this.#isBehind = true;
    if (this.#log.length === 0) this.go();
  };

  /** Resolves when all of it is saved. Fails with why it is not, also if one was refused. */
  readonly settled = (): Promise<void> => {
    if (this.#log.length === 0) return Promise.resolve();
    if (this.#waiting.length === 0) this.#wasRefused = null;
    return new Promise((done, failed) => {
      this.#waiting.push({ done, failed });
      this.go();
    });
  };

  readonly forgetRefused = (): void => {
    this.#say({ refused: [] });
  };

  #later(ms: number): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#send(), ms);
  }

  async #send(): Promise<void> {
    if (this.#isSending || (this.#log.length === 0 && !this.#isBehind)) return;
    // With none, the server only says what it has.
    const batch = this.#log.slice(0, this.#most);
    this.#sent = batch.length;
    this.#isSending = true;
    const wasBehind = this.#isBehind;
    this.#isBehind = false;
    let failure: unknown = null;
    try {
      this.#saved = asMap(await this.#server.answer(this.id, batch));
      this.#savedAt = performance.now();
    } catch (error) {
      failure = error;
      this.#isBehind ||= wasBehind;
    }
    this.#isSending = false;
    this.#sent = 0;
    if (failure === null) {
      this.#done(batch.length);
      return;
    }
    const code = failure instanceof ApiError ? failure.code : "server_error";
    const [only] = batch;
    if (only !== undefined && (code === "bad_answer" || code === "invalid_request")) {
      if (batch.length > 1) {
        this.#most = 1; // to find the one
        this.#later(0);
        return;
      }
      this.#isBehind = true; // that is how it can come to be refused
      this.#wasRefused = code;
      this.#say({ refused: [...this.now().refused, only] });
      this.#done(1);
      this.#most = AT_ONCE;
      return;
    }
    if (OVER.has(code)) {
      const isLost = this.#log.length > 0;
      this.#log = [];
      this.#isBehind = false;
      this.#keep();
      this.#say({ isOver: isLost ? "lost" : "over", error: null });
      this.#end(failure);
      return;
    }
    this.#say({ error: code });
    this.#end(failure);
    // Until the person has signed in again there is nothing to try.
    if (isEnded(code)) return;
    this.#later(WAITS_MS[Math.min(this.#tries, WAITS_MS.length - 1)] ?? 0);
    this.#tries += 1;
  }

  #done(count: number): void {
    this.#log = this.#log.slice(count);
    this.#tries = 0;
    if (this.#log.length === 0) this.#most = AT_ONCE;
    this.#keep();
    this.#say({ error: null });
    if (this.#log.length > 0 || this.#isBehind) this.#later(0);
    if (this.#log.length === 0)
      this.#end(this.#wasRefused === null ? null : new ApiError(422, this.#wasRefused));
  }

  #end(failure: unknown): void {
    const waiting = this.#waiting;
    this.#waiting = [];
    for (const { done, failed } of waiting)
      if (failure === null) done();
      else failed(failure);
  }

  /** Beside what other windows keep. With `takesOver` theirs is in this log now. */
  #keep(takesOver = false): void {
    const others = keptFor(this.#user).filter(
      ([window, { id }]) =>
        window !== this.#window && id >= this.id && !(takesOver && id === this.id),
    );
    const own: [string, Kept][] =
      this.#log.length === 0 ? [] : [[this.#window, { id: this.id, log: this.#log }]];
    const all = [...others, ...own];
    remember(KEPT, this.#user, all.length === 0 ? null : Object.fromEntries(all));
  }

  #say(more: Partial<Decided>): void {
    this.tell({
      ...this.now(),
      answers: overlaid(this.#saved, this.#log),
      waiting: this.#log.length,
      ...more,
    });
  }
}

// --- the one of each person, which outlives the screen

const all = new Map<string, Answering>();

export function answeringOf(
  server: ImportServer,
  user: string,
  id: number,
  saved: readonly Answer[],
  /** When they were asked for, as performance.now() tells it. */
  asked: number,
): Answering {
  const before = all.get(user);
  if (before?.id === id) {
    before.renew(saved, asked);
    return before;
  }
  const made = new Answering(server, user, id, saved);
  all.set(user, made);
  return made;
}
/** For the tests. */
export const forgetAnswering = () => {
  all.clear();
};
