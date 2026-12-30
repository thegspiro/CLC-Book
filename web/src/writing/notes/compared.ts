/** What a comparison of two texts says of their footnotes, and of the sources that are needed. */

import { withoutSuggestions } from "../suggestions/shape";
import { withoutTags } from "../tags/shape";
import type { FootnoteAttrs, NeededAttrs } from "./shape";
import { told, wordsOf, type NoteRun, type Say, type Told } from "./words";

/** One in a line, and how many letters stand before it there. */
export interface NoteThere {
  id: string;
  /** Null for a source that is needed. */
  number: number | null;
  at: number;
  /** What it says, or the private note of a source that is needed. */
  words: string;
  /** The same as it looks. */
  runs: readonly NoteRun[];
  /** All that is in it. */
  content: string;
  unsure: boolean;
}
export interface LineOfNotes {
  text: string;
  footnotes: NoteThere[];
}

export function noteThere(
  node: { type?: string; attrs?: unknown },
  at: number,
  count: () => number,
  say: Say,
): NoteThere | null {
  if (node.type === "sourceNeeded") {
    const { id, note } = node.attrs as NeededAttrs;
    const runs = [{ text: note }];
    return { ...{ id, number: null, at, words: note, runs, content: note }, unsure: false };
  }
  if (node.type !== "footnote") return null;
  const { id, parts, unsure } = node.attrs as FootnoteAttrs;
  const runs = say({ parts });
  const content = JSON.stringify(withoutTags(withoutSuggestions(parts)));
  const own = { words: wordsOf(runs), runs, content };
  return { ...{ id, number: count(), at, unsure }, ...own };
}

/** What stands in the text for it. */
export const signOf = ({ number, unsure }: NoteThere) =>
  number === null ? "[?]" : unsure ? `${number}?` : `${number}`;

const quoted = (words: string) => `“${words}”`;
const says = ({ runs }: NoteThere): Told => told("“", runs, "”");
const nameOfNote = ({ number }: NoteThere) =>
  number === null ? "The mark Source needed" : `Footnote ${number}`;

/** The last words before it, to find it by. */
function after({ text }: LineOfNotes, { at }: NoteThere): string {
  const words = text.slice(0, at).trim();
  if (words === "") return " at the beginning";
  const some = words.length <= 40 ? words : `…${words.slice(-40).replace(/^\S*\s+/, "")}`;
  return ` after ${quoted(some)}`;
}

/** Each is told of once in the whole comparison. */
export class ComparedNotes {
  private readonly old = new Map<string, NoteThere>();
  private readonly now = new Map<string, NoteThere>();
  /** What a new one was called before, if only its id is another. */
  private readonly was = new Map<string, string>();
  private readonly told = new Set<string>();

  constructor(old: readonly LineOfNotes[], now: readonly LineOfNotes[]) {
    for (const { footnotes } of old) for (const one of footnotes) this.old.set(one.id, one);
    for (const { footnotes } of now) for (const one of footnotes) this.now.set(one.id, one);
    // One that was cut or copied, and pasted, can have a new id with nothing else new.
    const left = new Map<string, string[]>();
    const key = ({ number, content }: NoteThere) => `${number === null} ${content}`;
    for (const [id, one] of this.old)
      if (!this.now.has(id)) left.set(key(one), [...(left.get(key(one)) ?? []), id]);
    for (const [id, one] of this.now) {
      const same = this.old.has(id) ? id : left.get(key(one))?.shift();
      if (same !== undefined) this.was.set(id, same);
    }
  }

  /**
   * `isWhole`: the lines are all new, or gone. `stays` tells whether a place in the old lines is
   * still the same place in the new ones, or null if that cannot be told.
   */
  notes(
    old: readonly LineOfNotes[],
    now: readonly LineOfNotes[],
    isWhole: boolean,
    stays: (old: [LineOfNotes, number], now: [LineOfNotes, number]) => boolean | null,
  ): Told[] {
    const notes: Told[] = [];
    const inOld = new Map(
      old.flatMap((line) => line.footnotes.map((one) => [one.id, { line, one }] as const)),
    );
    const stayed = new Set(this.was.values());
    for (const line of now)
      for (const one of line.footnotes) {
        if (this.told.has(`now ${one.id}`)) continue;
        this.told.add(`now ${one.id}`);
        const was = this.old.get(this.was.get(one.id) ?? "");
        if (was !== undefined) {
          const there = inOld.get(was.id);
          const isElsewhere =
            there === undefined ||
            stays([there.line, was.at], [line, one.at]) === false ||
            this.hasSwapped([there.line, was], [line, one]);
          notes.push(...this.changed(was, one, isElsewhere));
        } else notes.push(added(one, isWhole ? "" : after(line, one)));
      }
    for (const line of old)
      for (const one of line.footnotes) {
        if (this.told.has(`old ${one.id}`) || stayed.has(one.id)) continue;
        this.told.add(`old ${one.id}`);
        notes.push(removed(one, isWhole ? "" : after(line, one)));
      }
    return notes;
  }

  /**
   * Whether it changed places with one right beside it. No letter stands between those, so they
   * are at the same place in the text. New ones and those that are gone count for nothing.
   */
  private hasSwapped(
    [before, was]: [LineOfNotes, NoteThere],
    [line, is]: [LineOfNotes, NoteThere],
  ) {
    const beside = (all: LineOfNotes, { at }: NoteThere) =>
      all.footnotes.filter((one) => one.at === at);
    const olds = beside(before, was).map(({ id }) => id);
    const nows = beside(line, is).map(({ id }) => this.was.get(id) ?? "");
    const order = (ids: string[], others: string[]) => ids.filter((id) => others.includes(id));
    return order(olds, nows).indexOf(was.id) !== order(nows, olds).indexOf(was.id);
  }

  private changed(was: NoteThere, is: NoteThere, isElsewhere: boolean): Told[] {
    const name = nameOfNote(is);
    const notes: Told[] = isElsewhere ? [`${name} is in another place now.`] : [];
    if (is.number !== null && was.number === null)
      return [
        ...notes,
        told(`${name} is there now, where a source was needed: `, says(is)),
        ...(was.words === "" ? [] : [`The note of what was needed was ${quoted(was.words)}.`]),
      ];
    if (was.content !== is.content) {
      if (is.number === null) notes.push(noteChanged(was.words, is.words));
      else if (was.words !== is.words)
        notes.push(told(`${name} was `, says(was), ", and is ", says(is), " now."));
      else notes.push(told(`${name} is not the same as before: `, says(is)));
    }
    if (was.unsure !== is.unsure)
      notes.push(is.unsure ? `${name} is not checked yet.` : `${name} is checked now.`);
    return notes;
  }
}

const noteChanged = (was: string, is: string) =>
  was === ""
    ? `The note of the mark Source needed is ${quoted(is)} now. There was none.`
    : `The note of the mark Source needed was ${quoted(was)}, and is ${is === "" ? "gone" : quoted(is)} now.`;
const added = (one: NoteThere, where: string): Told =>
  one.number === null
    ? `+ The mark Source needed was added${where}${one.words === "" ? "" : `, with the note ${quoted(one.words)}`}.`
    : told(`+ Footnote ${one.number} was added${where}: `, says(one));
const removed = (one: NoteThere, where: string): Told =>
  one.number === null
    ? `− The mark Source needed was taken away${where}.${one.words === "" ? "" : ` Its note was ${quoted(one.words)}.`}`
    : told(`− Footnote ${one.number} was taken out${where}. It was `, says(one));
