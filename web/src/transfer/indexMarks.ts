/** The marks for the index in a Word file, as the server sends them and as they are chosen. */

import type { ToText } from "../find/links";
import { linkToText } from "../find/links";
import type { OpenPiece } from "../mentions/types";
import { alike } from "../subjects/form";
import type { Content, Subject, Thing } from "../subjects/types";
import { turned } from "../subjects/words";
import { numbered } from "../writing/tree";

/** See server/clcbook/transfer/index_marks.py. */
export type Why = "title" | "start" | "other" | "passage" | "trash" | "gone";

export interface MarkedPlace {
  /** Which mark of its name in the file it is. */
  number: number;
  sub: string;
  before: string;
  words: string;
  after: string;
  /** What the chapter was called in Word. */
  was_in: string;
  /** Why it gets no tag, or null if it can have one. With a piece the rest says where it is now. */
  why: Why | null;
  piece: { id: number; title: string; chapter: number | null } | null;
  where: "title" | "text" | "footnote" | null;
  heading_id: string | null;
  note_id: string | null;
  block: number | null;
  start: number;
  end: number;
  /** The name is not there, so the tag goes on the word before the mark. */
  by_word: boolean;
  /** The records for which it has a tag with this subheading. */
  tagged: number[];
  /** Those for which it has only one with another subheading. */
  differs: number[];
}

export interface MarkedName {
  name: string;
  places: MarkedPlace[];
  /** The names that lead to this one with "see". */
  sees: string[];
  /** Those that had a subheading, which no pointer can have. */
  lost: string[];
  /** What it leads to beside its own places. */
  also: string[];
  /** The records in the list that it can be. */
  subject_ids: number[];
  /** Whether they have exactly this name. */
  is_sure: boolean;
  /** The other people with this last name. */
  kin: number[];
}

export interface WordFile {
  id: number;
  file_name: string;
}
export interface IndexMarks extends WordFile {
  names: MarkedName[];
  /** Whether it is known which marks are for a passage. */
  tells_passages: boolean;
  /** The chapters with places that are open for writing. */
  open: OpenPiece[];
}

/** What a name becomes: a record with this number, or something new. "" is nothing for now. */
export type Choice = "" | "person" | "place" | Thing | `is ${number}`;

export const asRecord = (id: number): Choice => `is ${id}`;
export const recordIn = (choice: Choice): number | null =>
  choice.startsWith("is ") ? Number(choice.slice(3)) : null;

export const newOnes: readonly [Exclude<Choice, "" | `is ${number}`>, string][] = [
  ["person", "New person"],
  ["place", "New place"],
  ["organization", "New organization"],
  ["event", "New event"],
  ["ministry", "New ministry"],
  ["publication", "New publication"],
  ["subject", "New subject"],
  ["other", "Something else that is new"],
];

type SubjectOf = (id: number) => Subject | null;

/** Those that a tag can be put on. */
const open = ({ places }: MarkedName) => places.filter(({ why }) => why === null);

/** The record that it is if nobody says otherwise: the only one with exactly this name. */
export const recordOf = (name: MarkedName): number | null =>
  name.is_sure && name.subject_ids.length === 1 ? (name.subject_ids[0] ?? null) : null;

/**
 * Whether something was made of it before, for this record. What is not there now may have been
 * taken off by hand, so it is not proposed to put it there again. After an undo no tag is left,
 * while the pointers stay with the record.
 */
export function isBegun(name: MarkedName, subject: Subject): boolean {
  const places = open(name);
  const others = name.sees.flatMap(
    (see) => subject.others.find((other) => alike(other.name) === alike(see)) ?? [],
  );
  return (
    places.some((place) => [...place.tagged, ...place.differs].includes(subject.id)) ||
    others.some(({ points }) => !points) ||
    (places.length === 0 && others.length > 0)
  );
}

/** What is chosen until somebody says otherwise. */
export function proposed(name: MarkedName, subjectOf: SubjectOf): Choice {
  if (name.subject_ids.length > 0) {
    const id = recordOf(name);
    const subject = id === null ? null : subjectOf(id);
    return subject === null || isBegun(name, subject) ? "" : asRecord(subject.id);
  }
  // "Avery, Thomas" is a person. "Avery, Thomas; Avery, Ruth" are two.
  const isPerson = /,\s*\S/.test(name.name) && !name.name.includes(";");
  return isPerson && open(name).length > 0 ? "person" : "";
}

export const NAME_LENGTH = 300;

/** What a new record says. A person has the name that an index prints: "Avery, Thomas". */
export function newContent(name: string, choice: Choice): Content | null {
  if (choice === "" || recordIn(choice) !== null) return null;
  const cut = Array.from(name).slice(0, NAME_LENGTH).join("").trim();
  const rest = { others: [], note: "" };
  if (choice === "person") return { kind: "person", thing: null, name: turned(cut), ...rest };
  if (choice === "place") return { kind: "place", thing: null, name: cut, ...rest };
  return { kind: "thing", thing: choice as Thing, name: cut, ...rest };
}

/** What is still to be done for a name that is this record, or a new one if that is null. */
export function leftFor(name: MarkedName, subject: Subject | null) {
  const has = (see: string) =>
    alike(subject?.name ?? "") === alike(see) ||
    subject?.others.some((other) => other.points && alike(other.name) === alike(see)) === true;
  return {
    tags: open(name).filter(({ tagged }) => subject === null || !tagged.includes(subject.id)),
    sees: name.sees.filter((see) => !has(see)),
  };
}

/**
 * The record that has all that can be made of it, or null. It is one with exactly this name, or
 * the one that somebody said it is.
 */
export function doneFor(name: MarkedName, subjectOf: SubjectOf, said?: number): Subject | null {
  const ids = [...(said === undefined ? [] : [said]), ...(name.is_sure ? name.subject_ids : [])];
  // Of several, one is only told by what it has.
  if (ids.length > 1 && open(name).length + name.sees.length === 0) return null;
  for (const id of ids) {
    const subject = subjectOf(id);
    if (subject === null) continue;
    const { tags, sees } = leftFor(name, subject);
    if (tags.length === 0 && sees.length === 0) return subject;
  }
  return null;
}

/** How many tags these make. Two names that are the same record tag no words twice. */
export function tagsFor(all: { places: MarkedPlace[]; record: string }[]): number {
  const kept: { on: string; start: number; end: number }[] = [];
  for (const { places, record } of all)
    for (const { piece, heading_id, note_id, block, start, end, sub } of places) {
      const on = JSON.stringify([record, sub, piece?.id, heading_id, note_id, block]);
      if (!kept.some((one) => one.on === on && one.start < end && start < one.end))
        kept.push({ on, start, end });
    }
  return kept.length;
}

export const linkToPlace = ({ piece, where, ...at }: MarkedPlace): ToText | null =>
  piece === null || where === null ? null : linkToText(piece.id, { ...at, where });

/** Why a place gets no tag, in words. */
export function whyWords({ why, was_in, piece }: MarkedPlace): string {
  const now = piece && numbered({ title: piece.title, number: piece.chapter });
  const title = `“${now ?? (was_in === "" ? "Untitled" : was_in)}”`;
  switch (why) {
    case "title":
      return `It stood in the title ${title}, where no tag can be. You can tag the name in the words of the chapter.`;
    case "start":
      return `It stood at the beginning of a line in ${title}, with no word before it.`;
    case "other":
      return `In ${title}. Only a part of another name is there, so it gets no tag by itself. You can tag it by hand.`;
    case "passage":
      return `In ${title}. A passage begins here, and it gets no tag by itself. You can select the whole passage and tag it by hand.`;
    case "trash":
      return `${title} is in the trash.`;
    default:
      return `Its line in ${title} was changed or is gone, or there are several like it. If it had its tag before that, it still has it. If not, you can tag it by hand.`;
  }
}

/** As the server takes it. */
export type NameChoice =
  /** The numbers of places that are to get no tag. */
  { name: string; without: number[] } & (
    { subject_id: number } | { new: Content & { key: string }; seen: number[] }
  );
