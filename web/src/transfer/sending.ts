/**
 * Sends a Word file in pieces. If the connection breaks it goes on from where it was, by itself.
 * It goes on too while another part of the app is looked at, for as long as the window is open.
 */

import { ApiError } from "../api";
import { isEnded } from "../session";
import type { ImportServer } from "./server";
import { Telling } from "./telling";
import type { Import } from "./types";

/** The most that the server takes at a time. */
export const PIECE = 1_000_000;
export const MOST = 100_000_000;

/** With each try that fails it waits longer. */
const WAITS_MS = [1_000, 2_000, 4_000, 8_000, 15_000];

export interface Progress {
  received: number;
  /** Waits: with no connection. Paused: until the person has signed in again. */
  is: "sending" | "waiting" | "paused" | "stopped" | "done";
  /** Why it stopped, or waits. */
  error: string | null;
}

const codeOf = (error: unknown) => (error instanceof ApiError ? error.code : "server_error");
/** What passes by itself. */
const passes = (error: unknown) =>
  error instanceof ApiError &&
  (error.status === 0 || error.status === 429 || error.status >= 500) &&
  error.code !== "no_room";

async function sumOf(bytes: Blob): Promise<string> {
  const sum = await crypto.subtle.digest("SHA-256", await bytes.arrayBuffer());
  return [...new Uint8Array(sum)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export class Sending extends Telling<Progress> {
  readonly #server: ImportServer;
  /** Null if all of it is there already, and only the server does not know that yet. */
  readonly #file: Blob | null;
  readonly id: number;
  readonly bytes: number;
  readonly #stop = new AbortController();
  /** The file was chosen a second time, and the server has not said yet that it is the same. */
  #isUnproven: boolean;
  #tries = 0;
  #running = false;
  #wake: (() => void) | null = null;

  /**
   * `isAgain` is for a file that was chosen a second time. Then the last piece that is there is
   * sent once more, with the sum of all before it, for the server to see whether it is the same.
   */
  constructor(server: ImportServer, sent: Import, file: Blob | null, isAgain: boolean) {
    const from = isAgain ? Math.max(0, sent.received - PIECE) : sent.received;
    super({ received: from, is: "sending", error: null });
    this.#server = server;
    this.#file = file;
    this.#isUnproven = isAgain;
    this.id = sent.id;
    this.bytes = sent.bytes;
  }

  /** Also after it stopped, or when the person is back. */
  readonly go = (): void => {
    this.#wake?.();
    if (this.#running || this.now().is === "done" || this.#stop.signal.aborted) return;
    this.#running = true;
    void this.#run().finally(() => {
      this.#running = false;
    });
  };

  readonly cancel = (): void => {
    this.#stop.abort();
    this.#wake?.();
  };

  async #run(): Promise<void> {
    this.#say("sending");
    let isEnd = false;
    while (!isEnd) {
      const { received } = this.now();
      try {
        const now = await this.#put(received);
        this.#tries = 0;
        this.#isUnproven = false;
        // With an empty piece at the end, the server is asked to finish.
        isEnd = now >= this.bytes;
        this.#say(isEnd ? "done" : "sending", null, now);
      } catch (error) {
        if (this.#stop.signal.aborted) return;
        if (!(await this.#mend(error))) return;
      }
    }
  }

  async #put(at: number): Promise<number> {
    let bytes = new Uint8Array();
    let before: string | undefined;
    if (this.#file !== null) {
      try {
        bytes = new Uint8Array(await this.#file.slice(at, at + PIECE).arrayBuffer());
        if (this.#isUnproven && at > 0) before = await sumOf(this.#file.slice(0, at));
      } catch {
        throw new ApiError(422, "file_changed");
      }
    }
    return this.#server.put(this.id, at, bytes, this.#stop.signal, before);
  }

  /** Whether to go on. */
  async #mend(error: unknown): Promise<boolean> {
    const code = codeOf(error);
    if (isEnded(code)) {
      this.#say("paused", code);
      return false;
    }
    if (code === "wrong_place" && this.#tries < WAITS_MS.length) {
      this.#tries += 1;
      try {
        const now = await this.#server.current();
        if (now?.id === this.id) {
          this.#say("sending", null, now.received);
          return true;
        }
        this.#say("stopped", "not_found");
        return false;
      } catch (cause) {
        return this.#mend(cause);
      }
    }
    if (!passes(error)) {
      this.#say("stopped", code);
      return false;
    }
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
    this.tell({ is, error, received });
  }
}

/** What is known of a file before any of it is sent. The code of what is wrong, or null. */
export async function lookAt(file: File): Promise<string | null> {
  if (file.size > MOST) return "too_big";
  let begins: Uint8Array;
  try {
    begins = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  } catch {
    return "file_changed";
  }
  const is = (...bytes: number[]) => bytes.every((byte, at) => begins[at] === byte);
  if (is(0xd0, 0xcf, 0x11, 0xe0)) return "old_or_locked";
  return is(0x50, 0x4b) ? null : "not_word"; // a .docx is a zip, which begins with PK
}

/** As the server keeps the name of a file. */
const nameOf = (name: string) =>
  name
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, "")
    .trim()
    .slice(0, 255)
    .trim();

/** Whether this can be the one that was begun. The server then compares what is in it. */
export const isSameFile = (file: File, { file_name, bytes }: Import) =>
  file.size === bytes && nameOf(file.name) === nameOf(file_name);

// --- the one of each person, which outlives the screen

const all = new Map<string, Sending>();

export const sendings = {
  of: (user: string, id: number): Sending | null => {
    const one = all.get(user);
    return one?.id === id ? one : null;
  },
  put: (user: string, sending: Sending): Sending => {
    all.get(user)?.cancel();
    all.set(user, sending);
    return sending;
  },
  drop: (user: string): void => {
    all.get(user)?.cancel();
    all.delete(user);
  },
  /** For the tests. */
  clear: (): void => {
    for (const user of [...all.keys()]) sendings.drop(user);
  },
};
