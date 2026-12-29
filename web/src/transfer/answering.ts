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
  /** One of them was refused and is gone. */
  refused: string | null;
  /** The import is not there to be answered any more. */
  isOver: boolean;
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

export class Answering extends Telling<Decided> {
  readonly #server: ImportServer;
  readonly #user: string;
  readonly id: number;
  #saved: Answers;
  #log: Answer[];
  /** So many of the first are on their way. */
  #sent = 0;
  #most = AT_ONCE;
  #tries = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #waiting: { done: () => void; failed: (error: unknown) => void }[] = [];

  constructor(server: ImportServer, user: string, id: number, saved: readonly Answer[]) {
    const kept = recall(KEPT, user) as Kept | null;
    const log = kept?.id === id && Array.isArray(kept.log) ? kept.log : [];
    super({
      answers: overlaid(asMap(saved), log),
      ...{ waiting: log.length, error: null, refused: null, isOver: false },
    });
    this.#server = server;
    this.#user = user;
    this.id = id;
    this.#saved = asMap(saved);
    this.#log = log;
    if (log.length > 0) this.#later(0);
  }

  /** What the server has by now, as in another window. */
  readonly renew = (saved: readonly Answer[]): void => {
    this.#saved = asMap(saved);
    this.#say({ isOver: false, error: null });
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
    this.#say({ refused: null });
    // One that failed waits for its turn, and what was typed for the next letter.
    if (this.now().error === null) this.#later(isTyped ? TYPED_MS : 0);
  };

  /** Sends what waits, now. */
  readonly go = (): void => {
    this.#later(0);
  };

  /** Resolves when all of it is saved. Fails with why it is not. */
  readonly settled = (): Promise<void> => {
    if (this.#log.length === 0) return Promise.resolve();
    return new Promise((done, failed) => {
      this.#waiting.push({ done, failed });
      this.go();
    });
  };

  readonly forgetRefused = (): void => {
    this.#say({ refused: null });
  };

  #later(ms: number): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#send(), ms);
  }

  async #send(): Promise<void> {
    if (this.#sent > 0 || this.#log.length === 0) return;
    const batch = this.#log.slice(0, this.#most);
    this.#sent = batch.length;
    let failure: unknown = null;
    try {
      this.#saved = asMap(await this.#server.answer(this.id, batch));
    } catch (error) {
      failure = error;
    }
    this.#sent = 0;
    if (failure === null) {
      this.#done(batch.length);
      return;
    }
    const code = failure instanceof ApiError ? failure.code : "server_error";
    if (code === "bad_answer" || code === "invalid_request") {
      if (batch.length > 1) {
        this.#most = 1; // to find the one
        this.#later(0);
        return;
      }
      this.#say({ refused: code });
      this.#done(1, code);
      return;
    }
    if (OVER.has(code)) {
      this.#log = [];
      this.#keep();
      this.#say({ isOver: true });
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

  #done(count: number, refused: string | null = null): void {
    this.#log = this.#log.slice(count);
    this.#tries = 0;
    if (refused !== null || this.#log.length === 0) this.#most = AT_ONCE;
    this.#keep();
    this.#say({ error: null });
    if (this.#log.length > 0) this.#later(0);
    else this.#end(null);
  }

  #end(failure: unknown): void {
    const waiting = this.#waiting;
    this.#waiting = [];
    for (const { done, failed } of waiting)
      if (failure === null) done();
      else failed(failure);
  }

  #keep(): void {
    const kept: Kept = { id: this.id, log: this.#log };
    remember(KEPT, this.#user, this.#log.length === 0 ? null : kept);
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
): Answering {
  const before = all.get(user);
  if (before?.id === id) {
    before.renew(saved);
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
