/**
 * Photos on their way into the library: each file is sent, and then a photo is made of it. It goes
 * on while other screens are looked at, for as long as the window is open.
 */

import { codeOf, isEnded } from "../session";
import { Telling } from "../transfer/telling";
import { passes, pause } from "../uploads/again";
import type { Queue } from "../uploads/queue";
import { newId } from "../writing/ids";
import type { Added } from "./types";

export interface SentPhoto {
  key: string;
  name: string;
  /**
   * Held: it goes on by itself, and `error` says what it waits for. There and removed: the same
   * file was in the library, or had been taken out of it.
   */
  is: "waits" | "sending" | "held" | "wrong" | "there" | "removed";
  percent: number;
  /** The code of what is wrong. */
  error: string | null;
  /** The photo that was there. */
  photo: number | null;
}

export interface Progress {
  /** All but those that have become new photos. */
  files: readonly SentPhoto[];
  /** How many there were since nothing was on its way. */
  total: number;
  /** How many of them are new photos by now. */
  added: number;
  /** How many someone has left out before they were sent. */
  stopped: number;
}

interface One extends SentPhoto {
  file: File;
  /** Its name in the queue, once it is there. */
  queued: number | null;
  /** Once all of it is on the server. */
  upload_id: number | null;
  isOff: boolean;
}

const nothing: Progress = { files: [], total: 0, added: 0, stopped: 0 };

const PURPOSE = "photo";
/** As in server/clcbook/photos/routes.py. */
const MOST_BYTES = 500_000_000;

/** What is known to be wrong with a file before any of it is sent, as a code. */
export const faultOf = ({ size }: File) =>
  size > MOST_BYTES ? "too_big" : size === 0 ? "empty_file" : null;

/** So many are in the queue at once, as it tells of all that it has at every step. */
const AT_ONCE = 2;

/** Whether the same file can only fail again. */
const FINAL = new Set(["too_big", "empty_file", "wrong_kind", "file_changed"]);
export const isFinal = (code: string | null) => code !== null && FINAL.has(code);

const isOver = ({ is, error }: SentPhoto) =>
  is === "there" || is === "removed" || (is === "wrong" && isFinal(error));

interface Hears {
  /** The same key again answers with the photo that was made with it. */
  make: (key: string, upload_id: number) => Promise<Added>;
  onAdded: (added: Added) => void;
  /** The session has ended, or is someone else's. */
  onEnded: (code: string) => void;
}

export class PhotosSending extends Telling<Progress> {
  readonly #queue: Queue;
  readonly #hears: Hears;
  #all: One[] = [];
  #total = 0;
  #added = 0;
  #stopped = 0;
  #isFilling = false;
  #stopListening: (() => void) | null = null;

  constructor(queue: Queue, hears: Hears) {
    super(nothing);
    this.#queue = queue;
    this.#hears = hears;
  }

  start(): void {
    this.#stopListening ??= this.#queue.subscribe(() => {
      this.#hear();
    });
  }

  /** For someone else's page, which has nothing to do with them. */
  end(): void {
    this.#stopListening?.();
    this.#stopListening = null;
    this.stopAll();
  }

  /** Whether any is on its way, or can still be sent with another try. */
  readonly isSending = (): boolean => this.#all.some((one) => !isOver(one));

  readonly add = (files: readonly File[]): void => {
    if (!this.isSending()) [this.#all, this.#total, this.#added, this.#stopped] = [[], 0, 0, 0];
    this.#all.push(
      ...files.map((file): One => {
        const error = faultOf(file);
        return {
          ...{ key: newId(), name: file.name, is: error === null ? "waits" : "wrong" },
          ...{ percent: 0, error, photo: null },
          ...{ file, queued: null, upload_id: null, isOff: false },
        };
      }),
    );
    this.#total += files.length;
    this.#fill();
  };

  /** Those that were wrong, from where they stopped, if that can help. */
  readonly tryAgain = (): void => {
    for (const one of this.#all) if (one.is === "wrong" && !isFinal(one.error)) this.#again(one);
    this.#fill();
  };

  /** When the person has signed in again. */
  readonly goOn = (): void => {
    this.#queue.goOn();
    for (const one of this.#all)
      if (one.is === "held" && one.upload_id !== null && isEnded(one.error ?? "")) this.#again(one);
    this.#fill();
  };

  /** Also takes one that is over out of the list. */
  readonly stop = (key: string): void => {
    const one = this.#all.find((one) => one.key === key);
    if (one === undefined) return;
    this.#drop(one);
    this.#total -= 1;
    this.#fill();
  };

  /** Those that have not arrived. What has become of the others is still told. */
  readonly stopRest = (): void => {
    const rest = this.#all.filter(({ is }) => ["waits", "sending", "held"].includes(is));
    this.#all = this.#all.filter((one) => !rest.includes(one));
    this.#total -= rest.length;
    this.#stopped += rest.length;
    for (const one of rest.toReversed()) this.#callOff(one);
    this.#fill();
  };

  readonly stopAll = (): void => {
    const all = this.#all;
    [this.#all, this.#total, this.#added, this.#stopped] = [[], 0, 0, 0];
    // The last ones first, or the queue would begin with each that comes next.
    for (const one of all.toReversed()) this.#callOff(one);
    this.tell(nothing);
  };

  /** Forgets those that are over. */
  readonly close = (): void => {
    if (!this.isSending()) {
      this.stopAll();
      return;
    }
    for (const one of this.#all.filter(isOver)) this.stop(one.key);
  };

  #again(one: One): void {
    one.error = null;
    one.is = "waits";
    if (one.upload_id !== null) void this.#make(one);
    else if (one.queued !== null) this.#queue.tryAgain(one.queued);
  }

  #callOff(one: One): void {
    one.isOff = true;
    if (one.queued !== null) this.#queue.callOff(one.queued);
  }

  #drop(one: One): void {
    this.#all = this.#all.filter((other) => other !== one);
    this.#callOff(one);
  }

  /** Hands the next ones to the queue, and tells. */
  #fill(): void {
    if (this.#isFilling) return; // the queue tells of each while it is handed over
    this.#isFilling = true;
    for (let next = this.#next(); next !== undefined; next = this.#next())
      [next.queued = null] = this.#queue.add(PURPOSE, [next.file]);
    this.#isFilling = false;
    this.#show();
  }

  #next(): One | undefined {
    const sent = this.#all.filter(({ queued, is }) => queued !== null && is !== "wrong");
    if (sent.length >= AT_ONCE) return undefined;
    return this.#all.find(
      ({ is, queued, upload_id }) => is === "waits" && queued === null && upload_id === null,
    );
  }

  #show(): void {
    this.tell({
      files: this.#all.map(({ key, name, is, percent, error, photo }) => ({
        ...{ key, name, is, percent, error, photo },
      })),
      total: this.#total,
      added: this.#added,
      stopped: this.#stopped,
    });
  }

  /** What the queue says of those that it has. */
  #hear(): void {
    const its = new Map(this.#queue.now().map((now) => [now.key, now]));
    let hasRoom = false;
    for (const one of this.#all) {
      const now = one.queued === null ? undefined : its.get(one.queued);
      if (now === undefined) continue;
      const before = one.error;
      one.percent = now.percent;
      one.error = now.error;
      if (now.is === "done" && now.id !== null) {
        one.upload_id = now.id;
        one.queued = null;
        this.#queue.callOff(now.key); // off its list, as it is done
        void this.#make(one);
        hasRoom = true;
      } else if (now.is !== "done") one.is = now.is;
      if (one.is === "wrong") hasRoom = true;
      if (one.is === "held" && one.error !== before && isEnded(one.error ?? ""))
        this.#hears.onEnded(one.error ?? "");
    }
    if (hasRoom) this.#fill();
    else this.#show();
  }

  /** The last step, once all of the file is there. */
  async #make(one: One): Promise<void> {
    const isOff = () => one.isOff; // it changes while this waits
    one.is = "sending";
    for (let tries = 0; one.upload_id !== null; tries += 1)
      try {
        const added = await this.#hears.make(one.key, one.upload_id);
        this.#hears.onAdded(added); // it is there, also if it was called off meanwhile
        if (isOff()) return;
        if (added.was_there) {
          one.is = added.photo.removed ? "removed" : "there";
          one.photo = added.photo.id;
        } else {
          this.#added += 1;
          this.#drop(one);
        }
        this.#fill();
        return;
      } catch (cause) {
        if (isOff()) return;
        const code = codeOf(cause);
        one.error = code;
        one.is = passes(cause, tries) || isEnded(code) ? "held" : "wrong";
        // The server gives up what nothing was made of for days. Then it is sent again.
        if (code === "not_found") one.upload_id = null;
        this.#show();
        if (isEnded(code)) this.#hears.onEnded(code);
        if (one.is === "wrong" || isEnded(code)) return;
        await pause(tries);
        if (isOff()) return;
        one.error = null;
        one.is = "sending";
      }
  }
}
