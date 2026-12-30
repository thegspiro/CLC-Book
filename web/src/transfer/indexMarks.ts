/** The marks for the index in a Word file, as the server sends them and as they are chosen. */

import type { ToText } from "../find/links";
import { linkToText } from "../find/links";
import type { OpenPiece } from "../mentions/types";
import { alike } from "../subjects/form";
import type { Content, Subject, Thing } from "../subjects/types";
import { turned } from "../subjects/words";

/** See server/clcbook/transfer/index_marks.py. */
export type Why = "title" | "start" | "trash" | "gone";

export interface MarkedPlace {
  sub: string;
  before: string;
  words: string;
  after: string;
  /** What the chapter was called in Word. */
  was_in: string;
  /** Why it gets no tag, or null if it can have one. Then the rest says where it is now. */
  why: Why | null;
  piece: { id: number; title: string; chapter: number | null } | null;
  where: "title" | "text" | "footnote" | null;
  heading_id: string | null;
  note_id: string | null;
  block: number | null;
  start: number;
  end: number;
  /** The records for which it has a tag with this subheading. */
  tagged: number[];
}

export interface MarkedName {
  name: string;
  places: MarkedPlace[];
  /** The names that lead to this one with "see". */
  sees: string[];
  /** Those that had a subheading, which no pointer can have. */
  lost: string[];
  /** The records in the list that it can be. */
  subject_ids: number[];
  /** Whether they have exactly this name. */
  is_sure: boolean;
}

export interface WordFile {
  id: number;
  file_name: string;
}
export interface IndexMarks extends WordFile {
  names: MarkedName[];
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

/** Those that a tag can be put on. */
const open = ({ places }: MarkedName) => places.filter(({ why }) => why === null);

/** What is chosen until somebody says otherwise. */
export function proposed(name: MarkedName): Choice {
  const [only, ...more] = name.subject_ids;
  if (only !== undefined) return name.is_sure && more.length === 0 ? asRecord(only) : "";
  // "Avery, Thomas" is a person. "Avery, Thomas; Avery, Ruth" are two.
  const isPerson = /,\s*\S/.test(name.name) && !name.name.includes(";");
  return isPerson && open(name).length > 0 ? "person" : "";
}

const NAME_LENGTH = 300;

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

/** Whether all that can be made of it is there. */
export function isDone(name: MarkedName, subjectOf: (id: number) => Subject | null): boolean {
  const id = recordIn(proposed(name));
  const subject = id === null ? null : subjectOf(id);
  if (subject === null) return false;
  const { tags, sees } = leftFor(name, subject);
  return tags.length === 0 && sees.length === 0;
}

export const linkToPlace = ({ piece, where, ...at }: MarkedPlace): ToText | null =>
  piece === null || where === null ? null : linkToText(piece.id, { ...at, where });

/** Why a place gets no tag, in words. */
export function whyWords({ why, was_in, piece }: MarkedPlace): string {
  const title = `“${piece?.title ?? (was_in === "" ? "Untitled" : was_in)}”`;
  switch (why) {
    case "title":
      return `It stood in the title ${title}, where no tag can be. You can tag the name in the words of the chapter.`;
    case "start":
      return `It stood at the beginning of a line in ${title}, with no word before it.`;
    case "trash":
      return `${title} is in the trash.`;
    default:
      return `Its line in ${title} was changed or is gone, or there are several like it. You can tag it by hand.`;
  }
}

/** As the server takes it. */
export type NameChoice =
  | { name: string; subject_id: number }
  | { name: string; new: Content & { key: string }; seen: number[] };
