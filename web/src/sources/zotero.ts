/**
 * Brings in the sources of a file from Zotero. It is read here, and what is in it goes to the
 * server in portions: first to see what each would be as a source, then those that were ticked.
 */

import { ApiError } from "../api";
import { codeOf, isEnded } from "../session";
import { Telling } from "../transfer/telling";
import { dateFields, nameFields, textFields, type Content, type Source } from "./types";

/** The most that the server takes at a time. */
const MOST_AT_ONCE = 200;
/** It takes 1 MiB, as does the web server in front of it. This leaves room for the rest. */
const BYTES_AT_ONCE = 900_000;
/** `{"sources":[` and `]}` */
const AROUND = 20;
const BIGGEST_FILE = 100_000_000;

/** What an entry of the file would be as a source. */
export interface FoundItem {
  /** Made from what it says, so that it is the same each time. Null without content. */
  key: string | null;
  /** Null if nothing could find it. */
  content: Content | null;
  title: string;
  /** The fields of which something could not be kept, and "note". */
  left_out: string[];
  /** The source here that seems to be the same. */
  there: number | null;
}
export interface NewSource extends Content {
  key: string;
}
export type Entry = FoundItem & { key: string; content: Content };

// --- the file

/** What zotero.py on the server reads of an entry. */
const isRead = new Set<string>([
  ...[...textFields, ...nameFields, ...dateFields],
  ...["type", "note", "event", "title-short", "shortTitle"],
]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Without the summaries and all else that is never kept. */
export const lean = (item: unknown): unknown =>
  isObject(item)
    ? Object.fromEntries(Object.entries(item).filter(([name]) => isRead.has(name)))
    : item;

const encoder = new TextEncoder();
/** With the comma after it. */
const bytesOf = (item: unknown) => encoder.encode(JSON.stringify(item)).length + 1;

/** In their order. One that is too large by itself has a portion of its own. */
export function portions<T>(items: readonly T[]): T[][] {
  const all: T[][] = [];
  let room = 0;
  for (const item of items) {
    const bytes = bytesOf(item);
    const last = all.at(-1);
    if (last === undefined || last.length === MOST_AT_ONCE || bytes > room) {
      all.push([item]);
      room = BYTES_AT_ONCE - AROUND - bytes;
    } else {
      last.push(item);
      room -= bytes;
    }
  }
  return all;
}

/** What is to be sent of a file, and the titles of what is too large for that. */
export function itemsIn(text: string): { items: unknown[]; tooLarge: string[] } {
  let all: unknown;
  try {
    all = JSON.parse(text);
  } catch {
    throw new ApiError(422, "not_zotero");
  }
  if (!Array.isArray(all)) throw new ApiError(422, "not_zotero");
  if (all.length === 0) throw new ApiError(422, "nothing_in_file");
  if (!all.some((item) => isObject(item) && "type" in item)) throw new ApiError(422, "not_zotero");
  const items: unknown[] = [];
  const tooLarge: string[] = [];
  for (const item of all.map(lean)) {
    if (bytesOf(item) <= BYTES_AT_ONCE - AROUND) items.push(item);
    else {
      const title = isObject(item) ? item.title : undefined;
      tooLarge.push(typeof title === "string" ? title.slice(0, 200) : "");
    }
  }
  return { items, tooLarge };
}

async function textOf(file: File): Promise<string> {
  if (file.size > BIGGEST_FILE) throw new ApiError(422, "too_big");
  try {
    return new TextDecoder().decode(await file.arrayBuffer());
  } catch {
    throw new ApiError(422, "file_changed");
  }
}

// --- one file, from choosing it to its end

export interface FileNow {
  is: "none" | "looking" | "choosing" | "bringing" | "done";
  /** Whether something is on its way to the server. */
  isAtWork: boolean;
  /** Why it stopped half way. */
  error: string | null;
  /** Of the file. */
  name: string;
  /** How many entries are read, and how many of these were looked at. */
  total: number;
  looked: number;
  /** Each source once, by its key. */
  found: ReadonlyMap<string, Entry>;
  /** How many entries were the same as one before them. */
  twice: number;
  /** The titles of what cannot come in: nothing could find it, or it is too large. */
  nothing: readonly string[];
  tooLarge: readonly string[];
  ticked: ReadonlySet<string>;
  /** Whether the ticks are no longer those that it began with. */
  isTouched: boolean;
  /** How many are to come in, and those that have, by key. */
  wanted: number;
  made: ReadonlyMap<string, Source>;
}

const nothingYet: FileNow = {
  ...{ is: "none", isAtWork: false, error: null, name: "", total: 0, looked: 0, twice: 0 },
  ...{ found: new Map(), nothing: [], tooLarge: [], ticked: new Set(), isTouched: false },
  ...{ wanted: 0, made: new Map() },
};

interface Asks {
  look: (items: unknown[]) => Promise<FoundItem[]>;
  /** The same key again answers with the source that was made with it. */
  make: (sources: NewSource[]) => Promise<Source[]>;
}

/** It stays as it is, and goes on, while another part of the app is looked at. */
export class FromZotero extends Telling<FileNow> {
  readonly #asks: Asks;
  #toLookAt: unknown[][] = [];
  #toMake: NewSource[][] = [];
  /** What runs now. An answer to anything before it no longer counts. */
  #run: symbol | null = null;
  #begun = 0;

  constructor(asks: Asks) {
    super(nothingYet);
    this.#asks = asks;
  }

  /** Throws an ApiError if this is no such file. The one before then stays as it is. */
  async begin(file: File): Promise<void> {
    const mine = ++this.#begun;
    const { items, tooLarge } = itemsIn(await textOf(file));
    if (mine !== this.#begun) return; // another was chosen meanwhile
    this.#toLookAt = portions(items);
    this.#toMake = [];
    this.#run = null;
    this.tell({
      ...{ ...nothingYet, is: "looking", name: file.name },
      ...{ total: items.length, tooLarge },
    });
    this.go();
  }

  tick(keys: Iterable<string>, isWanted: boolean): void {
    const ticked = new Set(this.now().ticked);
    for (const key of keys) {
      if (isWanted) ticked.add(key);
      else ticked.delete(key);
    }
    this.#say({ ticked, isTouched: true });
  }

  bringIn(): void {
    const { is, found, ticked } = this.now();
    if (is !== "choosing" || ticked.size === 0) return;
    const wanted = [...found.values()].filter(({ key }) => ticked.has(key));
    this.#toMake = portions(wanted.map(({ key, content }) => ({ key, ...content })));
    this.#say({ is: "bringing", wanted: wanted.length });
    this.go();
  }

  /** What would be lost with the window. A file that was only read can be chosen again. */
  readonly atRisk = (): "rest" | "ticks" | null => {
    const { is, isTouched } = this.now();
    if (is === "bringing") return "rest";
    return is === "choosing" && isTouched ? "ticks" : null;
  };

  /** Also after it stopped. What was answered is not sent again. */
  readonly go = (): void => {
    if (this.#run !== null) return;
    const run = (this.#run = Symbol());
    this.#say({ isAtWork: true, error: null });
    void this.#work(() => this.#run === run);
  };

  /** Goes on by itself if it had stopped because nobody was signed in. */
  readonly resume = (): void => {
    const { error } = this.now();
    if (error !== null && isEnded(error)) this.go();
  };

  async #work(isWanted: () => boolean): Promise<void> {
    try {
      if (this.now().is === "looking") await this.#look(isWanted);
      else if (this.now().is === "bringing") await this.#make(isWanted);
      if (isWanted()) this.#stop(null);
    } catch (cause) {
      if (isWanted()) this.#stop(codeOf(cause));
    }
  }

  #stop(error: string | null): void {
    this.#run = null;
    this.#say({ isAtWork: false, error });
  }

  async #look(isWanted: () => boolean): Promise<void> {
    for (let next = this.#toLookAt[0]; next !== undefined; next = this.#toLookAt[0]) {
      const answer = await this.#asks.look(next);
      if (!isWanted()) return;
      this.#toLookAt.shift();
      this.#add(answer, next.length);
    }
    const isNew = [...this.now().found.values()].filter(({ there }) => there === null);
    this.#say({ is: "choosing", ticked: new Set(isNew.map(({ key }) => key)) });
  }

  #add(answer: FoundItem[], count: number): void {
    const { looked, found: before, nothing: none, twice: others } = this.now();
    const found = new Map(before);
    const nothing = [...none];
    let twice = others;
    for (const { key, content, ...rest } of answer) {
      if (key === null || content === null) {
        nothing.push(rest.title);
        continue;
      }
      const same = found.get(key);
      if (same !== undefined) twice += 1;
      const left_out = [...new Set([...(same?.left_out ?? []), ...rest.left_out])];
      found.set(key, { key, content, ...rest, left_out });
    }
    this.#say({ looked: looked + count, found, nothing, twice });
  }

  async #make(isWanted: () => boolean): Promise<void> {
    for (let next = this.#toMake[0]; next !== undefined; next = this.#toMake[0]) {
      const answer = await this.#asks.make(next);
      if (!isWanted()) return;
      const made = new Map(this.now().made);
      next.forEach(({ key }, at) => {
        const source = answer[at];
        if (source !== undefined) made.set(key, source);
      });
      this.#toMake.shift();
      this.#say({ made });
    }
    this.#say({ is: "done" });
  }

  #say(now: Partial<FileNow>): void {
    this.tell({ ...this.now(), ...now });
  }
}
