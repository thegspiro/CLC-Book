/**
 * Captions on their way to the server while the next one is being written. They are saved one after
 * another, also when another page is open by then. Each stays among what is not saved until the
 * server has it.
 */

import { ApiError } from "../api";
import { codeOf, isEnded } from "../session";
import { Telling } from "../transfer/telling";
import { passes, pause } from "../uploads/again";
import { newId } from "../writing/ids";
import type { Locks, Release } from "../writing/locks";
import { photoDrafts, type Draft } from "./drafts";
import { contentOf, formOf, type Form } from "./form";
import type { Caption, Content, Photo } from "./types";

export interface OnItsWay {
  photo: number;
  /** What it will be. Null for a photo that was not read yet. */
  form: Form | null;
  /** Held: it goes on by itself, and `error` says what it waits for. */
  is: "waits" | "sending" | "held" | "wrong";
  /** Whether the server may have it at this moment, so that it cannot be taken back. */
  isAway: boolean;
  /** The code of what is wrong. */
  error: string | null;
}

/** What was typed for a photo, and is to be saved. */
export interface Typed {
  draft: Omit<Draft, "photo"> & { revision: number };
  /** The photo as it was when it was typed. */
  before: Pick<Content, "taken">;
}

interface One extends OnItsWay {
  typed: Typed | null;
  /** For a photo that was not read yet: it comes after the caption that is found there. */
  ahead: Caption;
  /** It is only to be kept, as nobody said that it is done. */
  isDraft: boolean;
  lock: Promise<Release> | null;
  isOff: boolean;
  tries: number;
}

/** What is given back when someone returns to the photo. */
export type TakenBack = Pick<One, "typed" | "ahead" | "is" | "error">;

interface Hears {
  user: string;
  locks: () => Locks;
  open: (id: number) => Promise<Photo>;
  save: (id: number, revision: number, content: Content) => Promise<Photo>;
  /** The session has ended, or is someone else's. */
  onEnded: (code: string) => void;
}

/** One after the other. A space between them if there is none. */
export function joined(before: Caption, after: Caption): Caption {
  const [last, first] = [before.at(-1)?.text ?? " ", after[0]?.text ?? " "];
  const isApart = /\s$/.test(last) || /^\s/.test(first);
  return [...before, ...(isApart ? [] : [{ type: "text" as const, text: " " }]), ...after];
}

export class PhotosSaving extends Telling<readonly OnItsWay[]> {
  readonly #hears: Hears;
  #all: One[] = [];
  #isGoing = false;
  #isOver = false;

  constructor(hears: Hears) {
    super([]);
    this.#hears = hears;
  }

  start(): void {
    this.#isOver = false;
  }

  /** The page is someone else's now. What was typed is kept where it is. */
  end(): void {
    this.#isOver = true;
    for (const one of this.#all) this.#letGo(one);
    this.#all = [];
    this.#show();
  }

  readonly add = (photo: number, typed: Typed): void => {
    this.#put(photo, { typed });
  };

  /** For a photo that was not read yet. */
  readonly addAhead = (photo: number, ahead: Caption, isDraft: boolean): void => {
    this.#put(photo, { ahead, isDraft });
  };

  /** For whoever is at this photo now. Not while it is away. */
  readonly takeBack = (photo: number): TakenBack | null => {
    const one = this.#all.find((one) => one.photo === photo);
    if (one === undefined || one.isAway) return null;
    this.#drop(one);
    return one;
  };

  /** Someone has only looked at it. */
  readonly giveBack = (photo: number, { typed, ahead, is, error }: TakenBack): void => {
    if (this.#all.some((one) => one.photo === photo) || typed === null) return;
    // Otherwise it was saved or thrown away there, or is still being written.
    if (photoDrafts.draftBy(this.#hears.user, typed.draft.key)?.at !== typed.draft.at) return;
    this.#put(photo, { typed, ahead, ...(is === "wrong" && { is, error }) });
  };

  /** One that was not read yet becomes what is typed on its own page. */
  readonly asDraft = (photo: number): void => {
    const one = this.#all.find((one) => one.photo === photo);
    if (one?.typed !== null) return;
    [one.isDraft, one.tries] = [true, 0];
    if (one.is === "wrong") one.is = "waits";
    void this.#go();
  };

  /** Those that are wrong, once more. */
  readonly tryAgain = (): void => {
    for (const one of this.#all)
      if (one.is === "wrong") {
        [one.is, one.tries] = ["waits", 0];
        this.#lock(one);
      }
    this.#show();
    void this.#go();
  };

  /** When the person has signed in again. */
  readonly goOn = (): void => {
    for (const one of this.#all)
      if (one.is === "held" && isEnded(one.error ?? "")) one.is = "waits";
    void this.#go();
  };

  /** Whether any goes on by itself. */
  readonly isBusy = (): boolean => this.#all.some(({ is }) => is !== "wrong");

  /** Whether some of it is nowhere else. */
  readonly isOnlyHere = (): boolean => this.#all.some(({ typed }) => typed === null);

  /** Forgets what another window has saved or thrown away by now. */
  readonly look = (): void => {
    const { user } = this.#hears;
    const isThere = ({ is, typed }: One) =>
      is !== "wrong" || typed === null || photoDrafts.draftBy(user, typed.draft.key) !== null;
    if (this.#all.every(isThere)) return;
    this.#all = this.#all.filter(isThere);
    this.#show();
  };

  #put(photo: number, about: Partial<One>): void {
    const one: One = {
      ...{ photo, form: null, is: "waits", isAway: false, error: null },
      ...{ typed: null, ahead: [], isDraft: false, lock: null, isOff: false, tries: 0 },
      ...about,
    };
    one.form = one.typed?.draft.form ?? null;
    if (one.is !== "wrong") this.#lock(one);
    this.#all.push(one);
    this.#show();
    void this.#go();
  }

  /** So that no other window takes it for what a window has left that is gone. */
  #lock(one: One): void {
    const { typed } = one;
    if (typed !== null) one.lock ??= this.#hears.locks().hold(`photo-${typed.draft.key}`);
  }

  #letGo(one: One): void {
    one.isOff = true;
    this.#unlock(one);
  }

  #unlock(one: One): void {
    void one.lock?.then((release) => {
      release();
    });
    one.lock = null;
  }

  #drop(one: One): void {
    this.#letGo(one);
    this.#all = this.#all.filter((other) => other !== one);
    this.#show();
  }

  #show(): void {
    this.tell(
      this.#all.map(({ photo, form, is, isAway, error }) => ({ photo, form, is, isAway, error })),
    );
  }

  async #go(): Promise<void> {
    if (this.#isGoing) return;
    this.#isGoing = true;
    for (;;) {
      const one = this.#all.find(({ is }) => is === "waits");
      // With no session the others would only fail as well.
      const isHeld = this.#all.some(({ is, error }) => is === "held" && isEnded(error ?? ""));
      if (one === undefined || isHeld || this.#isOver) break;
      await this.#send(one);
    }
    this.#isGoing = false;
  }

  async #send(one: One): Promise<void> {
    const isOff = () => one.isOff; // it changes while this waits
    while (!isOff())
      try {
        [one.is, one.isAway, one.error] = ["sending", true, null];
        this.#show();
        await this.#save(one);
        one.isAway = false;
        if (!isOff()) this.#drop(one);
        return;
      } catch (cause) {
        one.isAway = false;
        if (isOff()) return;
        const code = codeOf(cause);
        one.error = code;
        const { tries } = one;
        one.tries += 1;
        one.is = passes(cause, tries) || isEnded(code) ? "held" : "wrong";
        if (one.is === "wrong") this.#unlock(one); // its page can go on with it
        this.#show();
        if (isEnded(code)) this.#hears.onEnded(code);
        if (one.is === "wrong" || isEnded(code)) return;
        if (cause instanceof ApiError && cause.status === 500) {
          // It may be this one only, so the others do not wait for it.
          void pause(tries).then(() => {
            if (isOff() || one.is !== "held") return;
            one.is = "waits";
            void this.#go();
          });
          return;
        }
        await pause(tries);
      }
  }

  async #save(one: One): Promise<void> {
    const { user, open, save } = this.#hears;
    if (one.typed === null) {
      const photo = await open(one.photo);
      if (one.isOff) return;
      const form = { ...formOf(photo), caption: joined(photo.caption, one.ahead) };
      const draft = { key: newId(), form, revision: photo.revision, at: Date.now() };
      [one.typed, one.form] = [{ draft, before: photo }, form];
      this.#lock(one);
      photoDrafts.keepDraft(user, { ...draft, photo: one.photo });
    }
    if (one.isDraft) return;
    const { draft, before } = one.typed;
    await save(one.photo, draft.revision, contentOf(draft.form, before));
    // Other words may be there by now, if this window had let go of it.
    if (photoDrafts.draftBy(user, draft.key)?.at === draft.at)
      photoDrafts.dropDraft(user, draft.key);
  }
}
