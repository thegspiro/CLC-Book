/** Names said and listed, and whole records in words, for lists and comparisons. */

import type { Content, Kind, OtherName, Thing } from "./types";

export const kindLabels: Record<Kind, string> = {
  ...{ person: "Person", place: "Place", thing: "Thing" },
};
export const thingLabels: Record<Thing, string> = {
  ...{ organization: "Organization", event: "Event", ministry: "Ministry" },
  ...{ publication: "Publication", subject: "Subject", other: "Something else" },
};

/** What it is, in a list: a person, a place, or what kind of thing. */
export const kindOf = ({ kind, thing }: Pick<Content, "kind" | "thing">): string =>
  thing === null ? kindLabels[kind] : thingLabels[thing];

const SUFFIX = /^(?:[JS]r\.?|II|III|IV|VI{0,3}|IX)$/;
/** What belongs to the last name after it, as in "van Dyke" and "de la Cruz". */
const PARTICLE = /^(?:v[ao]n|de[lrn]?|della|d[aiou]|dos|l[ae]|te[nr]|zu[mr]?|st\.?)$/i;

const wordsIn = (name: string) => name.trim().split(/\s+/).filter(Boolean);

/**
 * The name of a person as the index has it: "Avery, Thomas" for "Thomas Avery". A name that is so
 * already, or that says itself no last name, stays as it is.
 */
export function turned(name: string): string {
  const said = wordsIn(name.replace(/,(?=\s*(?:[JS]r\.?)\s*$)/, ""));
  const suffix = said.length > 1 && SUFFIX.test(said.at(-1) ?? "") ? said.pop() : undefined;
  // "Catherine of Springfield" has no last name, and what is in brackets is none.
  if (said.length < 2 || said.some((word) => /^(?:of|the)$|[,()]/i.test(word))) return name;
  let at = said.length - 1;
  while (at > 0 && PARTICLE.test(said[at - 1] ?? "")) at -= 1;
  if (at === 0) return name; // all of it is a last name
  const parts = [said.slice(at).join(" "), said.slice(0, at).join(" "), suffix];
  return parts.filter(Boolean).join(", ");
}

/** The other way: "Thomas Avery" for "Avery, Thomas". Any other name stays as it is. */
export function spoken(name: string): string {
  const [last = "", first = "", suffix, ...more] = name.split(",").map((part) => part.trim());
  if (last === "" || first === "" || SUFFIX.test(first) || more.length > 0) return name;
  if (suffix !== undefined && !SUFFIX.test(suffix)) return name;
  return [first, last, suffix].filter(Boolean).join(" ");
}

const otherWords = (others: OtherName[]) =>
  others
    .map(({ name, points }) => (points ? `${name} (with a pointer in the index)` : name))
    .join("; ");

export interface Difference {
  label: string;
  one: string;
  other: string;
}

/** What two states of a record do not have in common, in the order of the form. */
export const differences = (one: Content, other: Content): Difference[] =>
  [
    { label: "Kind", one: kindOf(one), other: kindOf(other) },
    { label: "Name", one: one.name, other: other.name },
    { label: "Other names", one: otherWords(one.others), other: otherWords(other.others) },
    { label: "Private notes", one: one.note, other: other.note },
  ].filter(({ one, other }) => one !== other);

/** Whether two states hold the same. */
export const isSame = (a: Content, b: Content): boolean => {
  const [one, other] = [a, b].map(({ kind, thing, name, others, note }) =>
    JSON.stringify([kind, thing, name, others.map(({ name, points }) => [name, points]), note]),
  );
  return one === other;
};
