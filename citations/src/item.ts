// A source in the form that citeproc takes.
import { levelled } from "./dates.ts";
import { FIELDS_OF } from "./kinds.ts";
import { guarded, guardedExactly, opaque } from "./runs.ts";
import { DATE_FIELDS, NAME_FIELDS, TEXT_FIELDS } from "./types.ts";
import type { CslDate, Edition, Kind, Name, NameField, Source, TextField } from "./types.ts";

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

function typed(source: Source, field: TextField): string {
  return (source.fields[field] ?? "").trim();
}

/** The source with the fields that its kind prints. */
function printed(source: Source): Source {
  const used: readonly string[] = FIELDS_OF[source.kind];
  const fields = Object.entries(source.fields).filter(([field]) => used.includes(field));
  return { ...source, fields: Object.fromEntries(fields) };
}

function toName(name: Name): Record<string, string> | null {
  const literal = name.literal?.trim();
  if (literal) return { literal: guarded(literal) };
  // citeproc prints nothing, or not all, of a name with no family name: "John Paul II".
  if (!name.family?.trim()) {
    const words = nameWords(name);
    return words === "" ? null : { literal: guarded(words) };
  }
  const result: Record<string, string> = {};
  for (const part of NAME_PARTS) {
    const value = name[part]?.trim();
    if (value) result[part] = guarded(value);
  }
  return result;
}

function toDate(date: CslDate): object | null {
  if ("literal" in date) {
    return date.literal.trim() === "" ? null : { literal: guarded(date.literal.trim()) };
  }
  const parts = levelled(date["date-parts"]);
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

  const interviewer = firstName(source, "interviewer");
  if (has("interviewer") && interviewer !== "") {
    item.title = exactly(`Interview by ${interviewer}`);
    delete item.interviewer;
    return;
  }
  const from = TITLE_FROM.find(has);
  if (from) {
    item.title = item[from];
    Reflect.deleteProperty(item, from);
    return;
  }
  item.title = exactly(plainWords(source));
}

/** A few plain words for a source, from any of its fields, also those that its kind does not print. */
function plainWords(source: Source): string {
  const text = (field: TextField) => {
    const value: unknown = source.fields[field];
    return typeof value === "string" ? value.trim() : "";
  };
  const host = /^https?:\/\/(?:[^/?#@]*@)?([^/?#:]+)/i.exec(text("URL"))?.[1] ?? "";
  const names = NAME_FIELDS.map((field) => firstName(source, field));
  const found = [text("title"), text("container-title"), ...names, host, ...TEXT_FIELDS.map(text)];
  return found.find((words) => words !== "") ?? "[untitled]";
}

/** For a source that citeproc cannot print: only its title or name, so that the book goes on. */
export function plainItem(source: Source, id: string): Item {
  return { id, type: "webpage", title: opaque(plainWords(source)) };
}

function firstName(source: Source, field: NameField): string {
  const names: unknown = source.fields[field];
  if (!Array.isArray(names)) return "";
  return (
    (names as (Name | null)[])
      .map((name) => (name ? nameWords(name) : ""))
      .find((words) => words !== "") ?? ""
  );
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

export function toItem(whole: Source, id: string): Item {
  const source = printed(whole);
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
  giveTitle(item, whole);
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
export function cannotBeLookedUp(whole: Source, edition: Edition): boolean {
  const source = printed(whole);
  if (LOOKED_UP_BY.some((field) => typed(source, field) !== "")) return false;
  const type = TYPES[source.kind];
  return (
    ["interview", "personal_communication", "document", "manuscript"].includes(type) ||
    // New in the 18th edition.
    (type === "speech" && edition === "18")
  );
}
