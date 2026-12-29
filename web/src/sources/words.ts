/** Names, dates, and whole sources in words, for lists and comparisons. */

import { fieldLabels, isDateField, isNameField, kinds, labelIn } from "./kinds";
import type { Content, FieldName, Fields, Kind, Name, Source, SourceDate } from "./types";

const joined = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(" ");

/** The last name with what belongs to it, as in "van Dyke". */
export const lastName = (name: Name) =>
  joined(name["dropping-particle"], name["non-dropping-particle"], name.family);

export const nameWords = (name: Name): string =>
  name.literal ?? joined(name.given, lastName(name), name.suffix);

/** As in a list by last names: "King, Martin, Jr." */
const listed = (name: Name): string =>
  name.literal ?? [lastName(name), name.given, name.suffix].filter(Boolean).join(", ");

/** The way Chicago lists several: only the first with the last name in front. */
function listedAll([first, second, ...rest]: Name[]): string {
  if (first === undefined) return "";
  if (second === undefined) return listed(first);
  return rest.length > 0
    ? `${listed(first)}, and ${rest.length + 1} others`
    : `${listed(first)}, and ${nameWords(second)}`;
}

const months = [
  ...["January", "February", "March", "April", "May", "June", "July"],
  ...["August", "September", "October", "November", "December"],
];
const seasons = ["Spring", "Summer", "Autumn", "Winter"];

function oneDate([year, month, day]: number[], withYear = true): string {
  if (month === undefined) return `${year}`;
  const name = `${months[month - 1]}${day === undefined ? "" : ` ${day}`}`;
  if (!withYear) return name;
  return `${name}${day === undefined ? "" : ","} ${year}`;
}

/**
 * A date as the formatter writes it, but from the first moment, before the formatter is loaded.
 * A test compares the two.
 */
export function dateWords(date: SourceDate): string {
  if ("literal" in date) return date.literal;
  const [first = [], last] = date["date-parts"];
  const about = date.circa ? "about " : "";
  if (last === undefined) {
    const season = date.season === undefined ? undefined : seasons[date.season - 1];
    return about + (season === undefined ? oneDate(first) : `${season} ${first[0]}`);
  }
  const sameYear = first[0] === last[0] && first.length > 1;
  if (sameYear && first[1] === last[1] && first.length > 2 && last.length > 2)
    return `${about}${oneDate(first, false)}–${last[2]}, ${last[0]}`;
  const dash = first.length > 2 ? " – " : "–";
  return `${about}${oneDate(first, !sameYear)}${dash}${oneDate(last)}`;
}

/** Only the year, or years, of a date. Empty if it has none. */
export function yearWords(date: SourceDate | undefined): string {
  if (date === undefined) return "";
  if ("literal" in date) return /\b\d{4}\b/.exec(date.literal)?.[0] ?? "";
  const years = [...new Set(date["date-parts"].map(([year]) => year))];
  return (date.circa ? "about " : "") + years.join("–");
}

/** The name of the site in an address, or the address as it is. */
export function hostOf(address: string): string {
  try {
    return new URL(address).hostname.replace(/^www\./, "");
  } catch {
    return address;
  }
}

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/** What a source without a title is called by. Never empty. */
function called(kind: Kind, fields: Fields): string {
  const { title, genre, recipient, interviewer, URL } = fields;
  const all = (names: Name[]) =>
    new Intl.ListFormat("en-US").format(names.map((name) => nameWords(name)));
  if (title !== undefined) return title;
  if (kind === "letter" && recipient !== undefined)
    return `${capital(genre ?? "letter")} to ${all(recipient)}`;
  if (kind === "interview" && interviewer !== undefined) return `Interview by ${all(interviewer)}`;
  if (fields["container-title"] !== undefined) return fields["container-title"];
  if (kind === "sermon" && fields["event-title"] !== undefined)
    return `${capital(genre ?? "sermon")}, ${fields["event-title"]}`;
  if (genre !== undefined) return capital(genre);
  if (URL !== undefined) return hostOf(URL);
  return fields.archive_collection ?? kinds[kind].label;
}

/** The author, or whoever stands in the author's place, and what they did. */
function maker(fields: Fields): string {
  if (fields.author !== undefined) return listedAll(fields.author);
  for (const [field, what] of [
    ["editor", "editor"],
    ["translator", "translator"],
  ] as const) {
    const names = fields[field];
    if (names !== undefined) return `${listedAll(names)}, ${what}${names.length > 1 ? "s" : ""}`;
  }
  return "";
}

/** A source in a list. Only `what` always says something. */
export function lineFor(source: Source): { who: string; what: string; when: string } {
  const { kind, fields } = source;
  return { who: maker(fields), what: called(kind, fields), when: yearWords(fields.issued) };
}

export const titleOf = (source: Source) => lineFor(source).what;

/** What a field holds, in words. Empty if it holds nothing. */
export function valueWords(field: FieldName, fields: Fields): string {
  if (isNameField(field)) return (fields[field] ?? []).map(nameWords).join("; ");
  if (isDateField(field)) {
    const date = fields[field];
    return date === undefined ? "" : dateWords(date);
  }
  return fields[field] ?? "";
}

export interface Difference {
  label: string;
  one: string;
  other: string;
}

/** What two states of a source do not have in common, in the order of the form. */
export function differences(one: Content, other: Content): Difference[] {
  const found: Difference[] = [];
  const compare = (label: string, a: string, b: string) => {
    if (a !== b) found.push({ label, one: a, other: b });
  };
  compare("Kind", kinds[one.kind].label, kinds[other.kind].label);
  const { fields, more } = kinds[one.kind];
  const order = new Set([
    ...[...fields, ...more].map(({ field }) => field),
    ...(Object.keys(fieldLabels) as FieldName[]),
  ]);
  for (const field of order)
    compare(
      labelIn(one.kind, field),
      valueWords(field, one.fields),
      valueWords(field, other.fields),
    );
  compare(
    "List it even if it is not cited",
    ...([one, other].map(({ always_listed }) => (always_listed ? "Yes" : "No")) as [
      string,
      string,
    ]),
  );
  compare("Notes to yourself", one.note ?? "", other.note ?? "");
  return found;
}

/** The same thing said with its parts in the same order, whatever order they came in. */
const inOrder = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(inOrder)
    : typeof value === "object" && value !== null
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([name, part]) => [name, inOrder(part)]),
        )
      : value;

/** Whether two states hold the same, also in what words do not show, such as parts of a name. */
export const isSame = (a: Content, b: Content): boolean => {
  const [one, other] = [a, b].map(({ kind, fields, note, always_listed }) =>
    JSON.stringify([kind, inOrder(fields), note ?? "", always_listed]),
  );
  return one === other;
};
