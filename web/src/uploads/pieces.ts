/**
 * Sends one file in pieces. If the connection breaks it goes on from where it was, by itself.
 * It goes on too while another part of the app is looked at, for as long as the window is open.
 * Where the pieces go is for the two that are made of it: a Word file, and a large file.
 */

import { ApiError } from "../api";
import { isEnded } from "../session";
import { Telling } from "../transfer/telling";

/** With each try that fails it waits longer. */
const WAITS_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
export const MOST_TRIES = WAITS_MS.length;
/** Once the connection has failed. A slow one may never carry a larger piece in time. */
const CAREFUL = 1_000_000;

export interface Progress {
  received: number;
  /** Waits: with no connection. Paused: until the person has signed in again. */
  is: "sending" | "waiting" | "paused" | "stopped" | "done";
  /** Why it stopped, or waits. */
  error: string | null;
}

/** What the server says to a piece. */
export interface Taken {
  received: number;
  done: boolean;
}

const codeOf = (error: unknown) => (error instanceof ApiError ? error.code : "server_error");

export abstract class Pieces extends Telling<Progress> {
  /** Null if all of it is there already, and only the server does not know that yet. */
  readonly #file: Blob | null;
  readonly bytes: number;
  #piece: number;
  readonly #stop = new AbortController();
  #tries = 0;
  #running = false;
  #wake: (() => void) | null = null;

  /** `piece` is the most that the server takes at a time. */
  constructor(file: Blob | null, bytes: number, from: number, piece: number) {
    super({ received: from, is: "sending", error: null });
    this.#file = file;
    this.bytes = bytes;
    this.#piece = piece;
  }

  /** Sends what comes at this place, or whatever has to be done before that. */
  protected abstract send(at: number, stop: AbortSignal): Promise<Taken>;
  /** How much the server has. Null if it does not know this file any more. */
  protected abstract where(stop: AbortSignal): Promise<number | null>;

  /** How often it has failed since the server last took something. */
  protected get tries(): number {
    return this.#tries;
  }

  /** What passes by itself. */
  protected passes(error: unknown): boolean {
    return (
      error instanceof ApiError &&
      (error.status === 0 || error.status === 429 || error.status >= 500) &&
      error.code !== "no_room"
    );
  }

  /** Fails if the file cannot be read any more. */
  protected async read(from: number, to: number): Promise<Uint8Array<ArrayBuffer>> {
    if (this.#file === null) return new Uint8Array();
    try {
      return new Uint8Array(await this.#file.slice(from, to).arrayBuffer());
    } catch {
      throw new ApiError(422, "file_changed");
    }
  }

  protected readonly pieceAt = (at: number) => this.read(at, at + this.#piece);

  /** Also after it stopped, or when the person is back. */
  readonly go = (): void => {
    this.#wake?.();
    if (this.#running || this.now().is === "done" || this.#stop.signal.aborted) return;
    void this.#run();
  };

  cancel(): void {
    this.#stop.abort();
    this.#wake?.();
  }

  async #run(): Promise<void> {
    this.#say("sending");
    let isEnd = false;
    while (!isEnd) {
      const { received } = this.now();
      try {
        const now = await this.send(received, this.#stop.signal);
        if (this.#stop.signal.aborted) return;
        this.#tries = 0;
        // With an empty piece at the end, the server is asked to finish.
        isEnd = now.done;
        this.#say(isEnd ? "done" : "sending", null, now.received);
      } catch (error) {
        if (this.#stop.signal.aborted) return;
        if (!(await this.#mend(error))) return;
      }
    }
  }

  /** Whether to go on. */
  async #mend(error: unknown): Promise<boolean> {
    const code = codeOf(error);
    if (isEnded(code)) {
      this.#say("paused", code);
      return false;
    }
    if (code === "wrong_place" && this.#tries < MOST_TRIES) {
      this.#tries += 1;
      try {
        const now = await this.where(this.#stop.signal);
        if (this.#stop.signal.aborted) return false;
        if (now !== null) {
          this.#say("sending", null, now);
          return true;
        }
        this.#say("stopped", "not_found");
        return false;
      } catch (cause) {
        if (this.#stop.signal.aborted) return false;
        return this.#mend(cause);
      }
    }
    if (!this.passes(error)) {
      this.#tries = 0; // for whoever tries again by hand
      this.#say("stopped", code);
      return false;
    }
    this.#piece = Math.min(this.#piece, CAREFUL);
    this.#say("waiting", code);
    await this.#wait(WAITS_MS[Math.min(this.#tries, WAITS_MS.length - 1)] ?? 0);
    this.#tries += 1;
    if (this.#stop.signal.aborted) return false;
    this.#say("sending", code);
    return true;
  }

  #wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        window.removeEventListener("online", wake);
        this.#wake = null;
        resolve();
      };
      const timer = setTimeout(wake, ms);
      window.addEventListener("online", wake);
      this.#wake = wake;
    });
  }

  #say(is: Progress["is"], error: string | null = null, received = this.now().received) {
    // First, so that whoever hears of it can let it go on at once.
    this.#running = is === "sending" || is === "waiting";
    this.tell({ is, error, received });
  }
}
