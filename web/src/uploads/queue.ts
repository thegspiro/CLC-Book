/**
 * Many large files, one after another. It goes on while other screens are looked at, for as long
 * as the window is open. A screen shows it with useUploads().
 */

import { ApiError } from "../api";
import { Telling } from "../transfer/telling";
import { uploadServer, type UploadServer } from "./server";
import { Upload } from "./upload";

export interface Sent {
  /** Its name in this queue. */
  key: number;
  purpose: string;
  name: string;
  /**
   * Waits: for the files before it. Held: there is no connection, or the person has to sign in,
   * and `error` says which. It then goes on by itself.
   */
  is: "waits" | "sending" | "held" | "done" | "wrong";
  /** 100 only when it is done. */
  percent: number;
  /** The code of what is wrong. */
  error: string | null;
  /** The number of the upload, for whatever is made of the file. */
  id: number | null;
}

export class Queue extends Telling<readonly Sent[]> {
  readonly #server: UploadServer;
  readonly #uploads = new Map<number, Upload>();
  #lastKey = 0;
  /** The one that is on its way. */
  #current: number | null = null;

  constructor(server: UploadServer) {
    super([]);
    this.#server = server;
  }

  /** The keys of these files, in the same order. */
  readonly add = (purpose: string, files: readonly File[]): number[] => {
    const added = files.map((file): Sent => {
      const key = ++this.#lastKey;
      const upload = new Upload(this.#server, purpose, file);
      this.#uploads.set(key, upload);
      upload.subscribe(() => {
        this.#hear(key, upload);
      });
      return { key, purpose, name: file.name, is: "waits", percent: 0, error: null, id: null };
    });
    this.tell([...this.now(), ...added]);
    this.#next();
    return added.map(({ key }) => key);
  };

  /** Takes it off the list. If it is not done, the server gives it up too. */
  readonly callOff = (key: number): void => {
    const upload = this.#uploads.get(key);
    if (upload === undefined) return;
    this.#uploads.delete(key);
    upload.cancel();
    if (this.#current === key) this.#current = null;
    this.tell(this.now().filter((one) => one.key !== key));
    this.#next();
  };

  /** For one that was wrong, as after there is room again. It goes on from where it was. */
  readonly tryAgain = (key: number): void => {
    if (this.now().find((one) => one.key === key)?.is !== "wrong") return;
    this.#change(key, { is: "waits", error: null });
    this.#next();
  };

  /** When the person has signed in again. At any other time it does no harm. */
  readonly goOn = (): void => {
    if (this.#current !== null) this.#uploads.get(this.#current)?.go();
  };

  /** Takes those that are done off the list. */
  readonly forgetDone = (): void => {
    for (const { key, is } of this.now()) if (is === "done") this.callOff(key);
  };

  /**
   * Sends one file, after those that are here already. Gives the number of the upload. Fails with
   * an ApiError that has the code of what is wrong, or with an AbortError if it is called off.
   * Whoever wants to show the files, or try one again, uses add() and not this.
   */
  readonly sendFile = (
    purpose: string,
    file: File,
    onProgress: (now: Sent) => void,
    signal?: AbortSignal,
  ): Promise<number> =>
    new Promise((resolve, reject) => {
      const calledOff = () => new DOMException("called off", "AbortError");
      if (signal?.aborted) {
        reject(calledOff());
        return;
      }
      let last: Sent | undefined;
      const look = () => {
        const now = this.now().find((one) => one.key === key);
        if (now === last) return;
        last = now;
        if (now !== undefined) onProgress(now);
        if (now?.is !== "done" && now?.is !== "wrong" && now !== undefined) return;
        stopListening();
        signal?.removeEventListener("abort", callOff);
        if (now === undefined) reject(calledOff());
        else {
          this.callOff(now.key);
          if (now.is === "done" && now.id !== null) resolve(now.id);
          else reject(new ApiError(422, now.error ?? "server_error"));
        }
      };
      const [key = 0] = this.add(purpose, [file]);
      const callOff = () => {
        this.callOff(key);
      };
      const stopListening = this.subscribe(look);
      signal?.addEventListener("abort", callOff);
      look();
    });

  #next(): void {
    if (this.#current !== null) return;
    const next = this.now().find(({ is }) => is === "waits");
    if (next === undefined) return;
    this.#current = next.key;
    this.#uploads.get(next.key)?.go();
  }

  #hear(key: number, upload: Upload): void {
    if (this.#uploads.get(key) !== upload) return; // it was called off
    const { is, error, received } = upload.now();
    const part = upload.bytes === 0 ? 0 : Math.floor((100 * received) / upload.bytes);
    const isDone = is === "done";
    const isWrong = is === "stopped";
    if (isDone || isWrong) this.#current = null;
    this.#change(key, {
      is: isDone ? "done" : isWrong ? "wrong" : is === "sending" ? "sending" : "held",
      percent: isDone ? 100 : Math.min(99, part),
      error: is === "sending" ? null : error,
      id: upload.id,
    });
    this.#next();
  }

  #change(key: number, changes: Partial<Sent>): void {
    this.tell(this.now().map((one) => (one.key === key ? { ...one, ...changes } : one)));
  }
}

const all = new Map<string, Queue>();

/** The queue of this person, by their user_key. No other person's page sends a file as theirs. */
export function uploadsFor(user: string): Queue {
  const queue = all.get(user) ?? new Queue(uploadServer(user));
  all.set(user, queue);
  return queue;
}
