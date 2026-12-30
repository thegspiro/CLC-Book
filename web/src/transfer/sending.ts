/**
 * Sends a Word file in pieces: ../uploads/pieces.ts says how.
 */

import { Pieces, type Progress, type Taken } from "../uploads/pieces";
import type { ImportServer } from "./server";
import type { Import } from "./types";

/** The most that the server takes at a time. */
export const PIECE = 1_000_000;
export const MOST = 100_000_000;

export type { Progress };

async function sumOf(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const sum = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(sum)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export class Sending extends Pieces {
  readonly #server: ImportServer;
  readonly id: number;
  /** The file was chosen a second time, and the server has not said yet that it is the same. */
  #isUnproven: boolean;

  /**
   * `isAgain` is for a file that was chosen a second time. Then the last piece that is there is
   * sent once more, with the sum of all before it, for the server to see whether it is the same.
   * The file is null if all of it is there already, and only the server does not know that yet.
   */
  constructor(server: ImportServer, sent: Import, file: Blob | null, isAgain: boolean) {
    const from = isAgain ? Math.max(0, sent.received - PIECE) : sent.received;
    super(file, sent.bytes, from, PIECE);
    this.#server = server;
    this.#isUnproven = isAgain;
    this.id = sent.id;
  }

  protected async send(at: number, stop: AbortSignal): Promise<Taken> {
    const bytes = await this.pieceAt(at);
    const before = this.#isUnproven && at > 0 ? await sumOf(await this.read(0, at)) : undefined;
    const received = await this.#server.put(this.id, at, bytes, stop, before);
    this.#isUnproven = false;
    return { received, done: received >= this.bytes };
  }

  protected async where(): Promise<number | null> {
    const now = await this.#server.current();
    return now?.id === this.id ? now.received : null;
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
