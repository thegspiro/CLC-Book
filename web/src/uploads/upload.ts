/** One large file on its way to the server. */

import { ApiError } from "../api";
import { newId } from "../writing/ids";
import { MOST_TRIES, Pieces, type Taken } from "./pieces";
import type { UploadServer } from "./server";

/** The server takes a little more at a time. */
export const PIECE = 4_000_000;

const isGone = (error: unknown) => error instanceof ApiError && error.status === 404;

export class Upload extends Pieces {
  readonly #server: UploadServer;
  readonly #purpose: string;
  readonly #name: string;
  /** So that a file whose beginning was asked for twice is begun once. */
  #key = newId();
  #id: number | null = null;
  /** It was begun again, and has taken nothing since. */
  #isAnew = false;

  constructor(server: UploadServer, purpose: string, file: File) {
    super(file, file.size, 0, PIECE);
    this.#server = server;
    this.#purpose = purpose;
    this.#name = file.name;
  }

  /** Null until it is begun. */
  get id(): number | null {
    return this.#id;
  }

  protected async send(at: number, stop: AbortSignal): Promise<Taken> {
    if (this.#id !== null)
      try {
        const now = await this.#server.put(this.#id, at, await this.pieceAt(at), stop);
        this.#isAnew = false;
        return now;
      } catch (error) {
        if (error instanceof ApiError && error.code === "other_file") {
          // What is there will never fit this file. The next try begins without it.
          this.#server.giveUp(this.#id).catch(() => undefined);
          this.#id = null;
          this.#key = newId();
        }
        // The server gives up what stood still for a week, and a restore can forget one. The file
        // is still here, so it begins again.
        if (!isGone(error) || this.#isAnew || stop.aborted) throw error;
        this.#isAnew = true;
      }
    const now = await this.#server.begin(this.#purpose, this.#name, this.bytes, this.#key, stop);
    this.#id = now.id;
    return now;
  }

  protected async where(stop: AbortSignal): Promise<number | null> {
    if (this.#id === null) return null;
    try {
      return await this.#server.where(this.#id, stop);
    } catch (error) {
      if (isGone(error)) return 0; // and then it begins again
      throw error;
    }
  }

  /** A fault in the server may be there for this file only, and others wait behind it. */
  protected override passes(error: unknown): boolean {
    const isFault = error instanceof ApiError && error.status === 500;
    return super.passes(error) && !(isFault && this.tries >= MOST_TRIES);
  }

  /** On the server too, unless it is done. If that is not heard, the server clears it in a week. */
  override cancel(): void {
    super.cancel();
    if (this.#id !== null && this.now().is !== "done")
      this.#server.giveUp(this.#id).catch(() => undefined);
  }
}
