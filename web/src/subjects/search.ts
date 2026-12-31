/** Finding a record: by any words of its names, while they are typed, or by its number. */

import { folded } from "../sources/search";
import type { Subject } from "./types";
import { spoken } from "./words";

/** Also the same for "C.J. O’Neal" as for "cj oneal". */
export const plain = (words: string) =>
  folded(words)
    .replace(/\./g, "")
    .replace(/[,;\s]+/g, " ")
    .trim();

interface Known {
  /** Each name, as it is and as it is said, with the record's own name first. */
  names: string[][];
  all: string;
}

// A record is never changed, only replaced, so this stays true.
const known = new WeakMap<Subject, Known>();

function know(subject: Subject): Known {
  const before = known.get(subject);
  if (before !== undefined) return before;
  const names = [subject.name, ...subject.others.map(({ name }) => name)].map((name) => [
    plain(name),
    plain(spoken(name)),
  ]);
  // A word that is looked for has no end of a line in it, so it is found within one name.
  const all = names.map(([name]) => name).join("\n");
  const found: Known = { names, all };
  known.set(subject, found);
  return found;
}

const knownNotes = new WeakMap<Subject, string>();

/** The private notes, and what is known of it. They may be long, so they wait until a search needs them. */
function notesOf(subject: Subject): string {
  const before = knownNotes.get(subject);
  if (before !== undefined) return before;
  const { story = "", rows = [] } = subject.facts ?? {};
  const found = plain([subject.note, ...rows.map(({ words }) => words), story].join("\n"));
  knownNotes.set(subject, found);
  return found;
}

const collator = new Intl.Collator("en", { numeric: true });
const byName = (a: Subject, b: Subject) =>
  collator.compare(know(a).names[0]?.[0] ?? "", know(b).names[0]?.[0] ?? "") || a.id - b.id;

/** How well a name fits, with 0 the best, or null if a word is not in it. */
function fit(name: string, words: string, wanted: string[]): number | null {
  if (name === words) return 0;
  if (name.startsWith(`${words} `)) return 1;
  if (name.startsWith(words)) return 2;
  if (wanted.every((word) => ` ${name}`.includes(` ${word}`))) return 3;
  return wanted.every((word) => name.includes(word)) ? 4 : null;
}
const NAMES_TOGETHER = 10; // after the last of them, for an other name
const WITH_NOTE = 11;

function place(subject: Subject, wanted: string[], notes: boolean): number | null {
  const { names, all } = know(subject);
  const words = wanted.join(" ");
  const fits = names.flatMap((ways, index) =>
    ways.flatMap((name) => {
      const found = fit(name, words, wanted);
      return found === null ? [] : [found * 2 + (index === 0 ? 0 : 1)];
    }),
  );
  if (fits.length > 0) return Math.min(...fits);
  if (wanted.every((word) => all.includes(word))) return NAMES_TOGETHER;
  if (notes && wanted.every((word) => all.includes(word) || notesOf(subject).includes(word)))
    return WITH_NOTE;
  return null;
}

/**
 * Those in whose names every one of these words is somewhere, the best first and else by name.
 * "Avery, Thomas" is also found as "Thomas Avery". No words find everything. It looks through all
 * that it is given: see isListed.
 */
export function searchSubjects(
  subjects: readonly Subject[],
  words: string,
  { notes = false }: { notes?: boolean } = {},
): Subject[] {
  const wanted = plain(words)
    .split(" ")
    .filter((word) => /[\p{L}\p{N}]/u.test(word));
  if (wanted.length === 0) return subjects.toSorted(byName);
  return subjects
    .flatMap((subject) => {
      const at = place(subject, wanted, notes);
      return at === null ? [] : [{ subject, at }];
    })
    .sort((a, b) => a.at - b.at || byName(a.subject, b.subject))
    .map(({ subject }) => subject);
}

/** Whether it is offered: neither removed, nor merged into another. */
export const isListed = ({ removed, merged_into }: Subject): boolean =>
  !removed && merged_into === null;

/**
 * The record that a tag with this number stands for now, over all that it was merged into. It may
 * be a removed one. Null if there is none.
 */
export function endIn(subjects: readonly Subject[], id: number): Subject | null {
  const passed = new Set<number>();
  let one = subjects.find((one) => one.id === id);
  while (one !== undefined && one.merged_into !== null) {
    if (passed.has(one.id)) return null;
    passed.add(one.id);
    const { merged_into } = one;
    one = subjects.find(({ id }) => id === merged_into);
  }
  return one ?? null;
}
