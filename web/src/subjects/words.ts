/** Names said and listed, and whole records in words, for lists and comparisons. */

import type { Difference } from "../forms/useEditor";
import { dateWords } from "../sources/formatter";
import { inOrder } from "../sources/words";
import { factLooks, storyLabels } from "./facts";
import type { Content, Fact, Facts, Kind, OtherName, Thing } from "./types";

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

// The server finds mentions by the same rules: see shared/subjects/name-cases.json.
const SUFFIX = /^(?:[JS]r\.?|[JS]R\.?|[js]r\.?|II|III|IV|VI{0,3}|IX)$/;
/** What belongs to the last name after it, as in "van Dyke" and "de los Santos". */
const PARTICLE = /^(?:v[ao]n|de[lrn]?|della|d[aiou]|dos|l[ae]|l[ao]s|te[nr]|zu[mr]?|st\.?)$/i;
/** What stands after a whole name, without its dots. */
const DEGREE = /^(?:MD|DDS|DVM|RN|PhD|EdD|JD|LLD|DD|ThD|ThM|STD|DMin|MDiv|BD|BA|BS|MA|MS|MBA|Esq)$/;

const wordsIn = (name: string) => name.trim().split(/\s+/).filter(Boolean);

/** "Thomas Avery Jr." for "Thomas Avery, Jr.": what comes after the comma is no first name. */
const withoutComma = (name: string) => {
  const at = name.lastIndexOf(",");
  return at > 0 && SUFFIX.test(name.slice(at + 1).trim())
    ? `${name.slice(0, at)} ${name.slice(at + 1)}`
    : name;
};

/**
 * The name of a person as the index has it: "Avery, Thomas" for "Thomas Avery". A name that is so
 * already, or that says itself no last name, stays as it is.
 */
export function turned(name: string): string {
  const said = wordsIn(withoutComma(name));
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
  // "Ann Lee, M.D." is said so already, but in "Lee, M.D." these are the letters of first names.
  if (DEGREE.test(first.replace(/[.\s]/g, "")) && turned(last) !== last) return name;
  const given = wordsIn(first);
  const its = suffix ?? (given.length > 1 && SUFFIX.test(given.at(-1) ?? "") ? given.pop() : "");
  return [...given, last, its].filter(Boolean).join(" ");
}

const otherWords = (others: OtherName[]) =>
  others
    .map(({ name, points, published = "" }) =>
      [name, published && `(published as ${published})`, points && "(with a pointer in the index)"]
        .filter(Boolean)
        .join(" "),
    )
    .join("; ");

/** When it was: a date, or from one to another. */
export function whenWords({ kind, from, to }: Fact): string {
  if (from !== null && to !== null) return `${dateWords(from)} to ${dateWords(to)}`;
  if (to !== null) return `until ${dateWords(to)}`;
  if (from === null) return "";
  return `${factLooks[kind].lasts ? "from " : ""}${dateWords(from)}`;
}

/** The name of a source in words. Without the library it is only known that there is one. */
export type SourceNames = (id: number) => string;
const someSource: SourceNames = () => "named";

/** A fact without its label. The file of everything says it so too: see subjects/in_words.py. */
export function factWords(fact: Fact, nameOf: SourceNames = someSource): string {
  const { words, source_id, pages } = fact;
  const said = [whenWords(fact), words].filter(Boolean).join(", ");
  if (source_id === null) return said;
  const source = [nameOf(source_id), pages].filter(Boolean).join(", ");
  return `${said} (Source: ${source})`.trim();
}

const allFacts = (facts: Facts | undefined, nameOf: SourceNames | undefined) =>
  (facts?.rows ?? [])
    .map((fact) => `${factLooks[fact.kind].label}: ${factWords(fact, nameOf)}`)
    .join("\n");

/** What two states of a record do not have in common, in the order of the form. */
export const differences = (one: Content, other: Content, nameOf?: SourceNames): Difference[] =>
  [
    { label: "Kind", one: kindOf(one), other: kindOf(other) },
    { label: "Name", one: one.name, other: other.name },
    { label: "Published name", one: one.published ?? "", other: other.published ?? "" },
    { label: "Other names", one: otherWords(one.others), other: otherWords(other.others) },
    { label: "Facts", one: allFacts(one.facts, nameOf), other: allFacts(other.facts, nameOf) },
    {
      label: storyLabels[one.kind],
      ...{ one: one.facts?.story ?? "", other: other.facts?.story ?? "" },
    },
    { label: "Private notes", one: one.note, other: other.note },
  ].filter(({ one, other }) => one !== other);

const factsKey = (facts: Facts | undefined) => JSON.stringify(inOrder(facts));

/** Whether two states hold the same. One that says nothing of the facts, or of a published name,
 * leaves them as they are. */
export const isSame = (a: Content, b: Content): boolean => {
  const [one, other] = [a, b].map(({ kind, thing, name, others, note }) =>
    JSON.stringify([kind, thing, name, others.map(({ name, points }) => [name, points]), note]),
  );
  const standIns = ({ published = "", others }: Content) =>
    JSON.stringify([published, others.map((other) => other.published ?? "")]);
  const saysNames = a.published !== undefined && b.published !== undefined;
  if (saysNames && standIns(a) !== standIns(b)) return false;
  const saysAll = a.facts !== undefined && b.facts !== undefined;
  return one === other && (!saysAll || factsKey(a.facts) === factsKey(b.facts));
};
