// A source in the form that citeproc takes.
import { guarded, guardedExactly } from "./runs.ts";
import { DATE_FIELDS, NAME_FIELDS, TEXT_FIELDS } from "./types.ts";
import type { CslDate, Edition, Kind, Name, Source, TextField } from "./types.ts";

const TYPES: Record<Kind, string> = {
  book: "book",
  chapter: "chapter",
  journal: "article-journal",
  magazine: "article-magazine",
  newspaper: "article-newspaper",
  letter: "personal_communication",
  sermon: "speech",
  interview: "interview",
  church_record: "document",
  archive: "manuscript",
  website: "webpage",
  other: "document",
};

const GENRES: { [K in Kind]?: string } = { letter: "letter", sermon: "sermon" };

const NAME_PARTS = [
  "family",
  "given",
  "suffix",
  "non-dropping-particle",
  "dropping-particle",
] as const;

export type Item = Record<string, unknown> & { id: string; type: string };

export function typed(source: Source, field: TextField): string {
  return (source.fields[field] ?? "").trim();
}

function toName(name: Name): Record<string, string> | null {
  const literal = name.literal?.trim();
  if (literal) return { literal: guarded(literal) };
  const result: Record<string, string> = {};
  for (const part of NAME_PARTS) {
    const value = name[part]?.trim();
    if (value) result[part] = guarded(value);
  }
  // citeproc prints nothing for a name with no family name.
  if (result.family === undefined) {
    return result.given === undefined ? null : { literal: result.given };
  }
  return result;
}

function toDate(date: CslDate): object | null {
  if ("literal" in date) {
    return date.literal.trim() === "" ? null : { literal: guarded(date.literal.trim()) };
  }
  const parts = date["date-parts"].filter((part) => part.length > 0);
  if (parts.length === 0) return null;
  return {
    "date-parts": parts,
    ...(date.season === undefined ? {} : { season: date.season }),
    ...(date.circa === true ? { circa: true } : {}),
  };
}

// What can be the name of a source that has no title, the best first. The larger work is what it
// came out in, so it is named once, as the title.
const TITLE_FROM: TextField[] = [
  "container-title",
  "collection-title",
  "event-title",
  "publisher",
  "archive",
  "archive_collection",
];

/**
 * A footnote further on gives a source's author and title, so one with neither would print as an
 * error there. Something else that is known then becomes the title.
 */
function giveTitle(item: Item, source: Source): void {
  const has = (field: string) => item[field] !== undefined;
  if (["title", "author", "editor", "translator", "genre"].some(has)) return;
  if (source.kind === "letter" && has("recipient")) return;
  const periodical = source.kind === "magazine" || source.kind === "newspaper";
  if ((periodical || source.kind === "website") && has("container-title")) return;

  const interviewer = source.fields.interviewer?.find((name) => toName(name) !== null);
  if (interviewer) {
    item.title = exactly(`interview by ${nameWords(interviewer)}`);
    delete item.interviewer;
    return;
  }
  const from = TITLE_FROM.find(has);
  if (from) {
    item.title = item[from];
    Reflect.deleteProperty(item, from);
    return;
  }
  const host = /^https?:\/\/(?:[^/?#@]*@)?([^/?#:]+)/i.exec(typed(source, "URL"))?.[1];
  const recipient = source.fields.recipient?.find((name) => toName(name) !== null);
  const rest = TEXT_FIELDS.map((field) => typed(source, field)).find((text) => text !== "");
  const title = host ?? (recipient ? nameWords(recipient) : rest);
  if (title !== undefined) item.title = exactly(title);
}

function nameWords(name: Name): string {
  if (name.literal?.trim()) return name.literal.trim();
  const { given, family, suffix } = name;
  const particles = [name["dropping-particle"], name["non-dropping-particle"]];
  return [given, ...particles, family, suffix]
    .map((part) => part?.trim())
    .filter((part) => part)
    .join(" ");
}

/** A title without the capital letters that the style gives to one. */
function exactly(title: string): string {
  return `<span class="nocase">${guarded(title)}</span>`;
}

export function toItem(source: Source, id: string): Item {
  const item: Item = { id, type: TYPES[source.kind] };
  for (const field of TEXT_FIELDS) {
    const value = typed(source, field);
    if (value === "") continue;
    item[field] = field === "URL" || field === "DOI" ? guardedExactly(value) : guarded(value);
  }
  for (const field of NAME_FIELDS) {
    const names = (source.fields[field] ?? []).map(toName).filter((name) => name !== null);
    if (names.length > 0) item[field] = names;
  }
  for (const field of DATE_FIELDS) {
    const date = source.fields[field];
    const value = date && toDate(date);
    if (value) item[field] = value;
  }
  giveTitle(item, source);
  const genre = GENRES[source.kind];
  if (genre !== undefined) item.genre ??= genre;
  return item;
}

const LOOKED_UP_BY: TextField[] = [
  "archive",
  "archive-place",
  "container-title",
  "DOI",
  "number",
  "publisher",
  "URL",
];

/**
 * Whether Chicago leaves it out of the bibliography, because no reader could look it up. The style
 * files have this rule too. It is taken out of them, as `always_listed` could not overrule it there.
 */
export function cannotBeLookedUp(source: Source, edition: Edition): boolean {
  if (LOOKED_UP_BY.some((field) => typed(source, field) !== "")) return false;
  const type = TYPES[source.kind];
  return (
    ["interview", "personal_communication", "document", "manuscript"].includes(type) ||
    // New in the 18th edition.
    (type === "speech" && edition === "18")
  );
}
