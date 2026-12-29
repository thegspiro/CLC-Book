/** What a comparison of two texts says of their footnotes, and of the sources that are needed. */

import type { FootnoteAttrs, NeededAttrs } from "./shape";
import { runsOf, wordsOf, type NameOf } from "./words";

/** One in a line, and how many letters stand before it there. */
export interface NoteThere {
  id: string;
  /** Null for a source that is needed. */
  number: number | null;
  at: number;
  /** What it says, or the private note of a source that is needed. */
  words: string;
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
  nameOf: NameOf,
): NoteThere | null {
  if (node.type === "sourceNeeded") {
    const { id, note } = node.attrs as NeededAttrs;
    return { ...{ id, number: null, at, words: note, content: note }, unsure: false };
  }
  if (node.type !== "footnote") return null;
  const { id, parts, unsure } = node.attrs as FootnoteAttrs;
  const words = wordsOf(runsOf(parts, nameOf));
  return { ...{ id, number: count(), at, words, unsure }, content: JSON.stringify(parts) };
}

/** What stands in the text for it. */
export const signOf = ({ number, unsure }: NoteThere) =>
  number === null ? "[?]" : unsure ? `${number}?` : `${number}`;

const quoted = (words: string) => `“${words}”`;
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
  ): string[] {
    const notes: string[] = [];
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
          const isThere = there !== undefined && stays([there.line, was.at], [line, one.at]);
          notes.push(...this.changed(was, one, isThere === false));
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

  private changed(was: NoteThere, is: NoteThere, isElsewhere: boolean): string[] {
    const name = nameOfNote(is);
    const notes = isElsewhere ? [`${name} is in another place now.`] : [];
    if (is.number !== null && was.number === null)
      return [
        ...notes,
        `${name} is there now, where a source was needed: ${quoted(is.words)}`,
        ...(was.words === "" ? [] : [`The note of what was needed was ${quoted(was.words)}.`]),
      ];
    if (was.content !== is.content) {
      if (is.number === null) notes.push(noteChanged(was.words, is.words));
      else if (was.words !== is.words)
        notes.push(`${name} was ${quoted(was.words)}, and is ${quoted(is.words)} now.`);
      else notes.push(`${name} is not the same as before: ${quoted(is.words)}`);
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
const added = (one: NoteThere, where: string) =>
  one.number === null
    ? `+ The mark Source needed was added${where}${one.words === "" ? "" : `, with the note ${quoted(one.words)}`}.`
    : `+ Footnote ${one.number} was added${where}: ${quoted(one.words)}`;
const removed = (one: NoteThere, where: string) =>
  one.number === null
    ? `− The mark Source needed was taken away${where}.${one.words === "" ? "" : ` Its note was ${quoted(one.words)}.`}`
    : `− Footnote ${one.number} was taken out${where}. It was ${quoted(one.words)}`;
