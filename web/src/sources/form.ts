/** What is typed in the form of a source, and what of a source that makes. */

import { newId } from "../writing/ids";
import { dateWords, parseDate } from "./formatter";
import { isNameField } from "./kinds";
import type {
  Content,
  DateField,
  FieldName,
  Fields,
  Kind,
  Name,
  NameField,
  TextField,
} from "./types";
import { nameFields, textFields } from "./types";
import { lastName, valueWords } from "./words";

/** One name as it is typed. */
export interface TypedName {
  /** To know it by when it moves. */
  id: string;
  /** Whether it is a church or another group, with only one name. */
  group: boolean;
  first: string;
  last: string;
  whole: string;
  /** What it was before anyone typed, with parts that the form does not show one by one. */
  was?: Name;
}

export interface Form {
  kind: Kind;
  text: { [F in TextField]?: string };
  names: { [F in NameField]?: TypedName[] };
  dates: { [F in DateField]?: string };
  note: string;
  always_listed: boolean;
}

export const emptyForm = (): Form => ({
  kind: "book",
  ...{ text: {}, names: {}, dates: {} },
  ...{ note: "", always_listed: false },
});

export const emptyName = (): TypedName => ({
  id: newId(),
  group: false,
  ...{ first: "", last: "", whole: "" },
});

const typedName = (name: Name): TypedName => ({
  ...emptyName(),
  ...(name.literal !== undefined
    ? { group: true, whole: name.literal }
    : {
        first: name.given ?? "",
        last: [lastName(name), name.suffix].filter(Boolean).join(" "),
      }),
  was: name,
});

export function formOf({ kind, fields, note, always_listed }: Content): Form {
  const form: Form = { ...emptyForm(), kind, note: note ?? "", always_listed };
  for (const field of textFields) {
    const text = fields[field];
    if (text !== undefined) form.text[field] = text;
  }
  for (const field of nameFields) {
    const names = fields[field];
    if (names !== undefined) form.names[field] = names.map(typedName);
  }
  if (fields.issued !== undefined) form.dates.issued = dateWords(fields.issued);
  if (fields.accessed !== undefined) form.dates.accessed = dateWords(fields.accessed);
  return form;
}

/** A person who becomes a group, or the other way, keeps all that was typed. */
export function asGroup(name: TypedName, group: boolean): TypedName {
  if (group === name.group) return name;
  if (group) return { ...name, group, whole: tidy(`${name.first} ${name.last}`) || name.whole };
  const whole = tidy(name.whole);
  const at = whole.lastIndexOf(" ");
  return whole === tidy(`${name.first} ${name.last}`)
    ? { ...name, group }
    : { ...name, group, first: whole.slice(0, Math.max(at, 0)), last: whole.slice(at + 1) };
}

/** The same without what is in this one field. */
export function without(form: Form, field: FieldName): Form {
  const rest = <T extends object>(all: T) =>
    Object.fromEntries(Object.entries(all).filter(([name]) => name !== field)) as T;
  return { ...form, text: rest(form.text), names: rest(form.names), dates: rest(form.dates) };
}

/** In one line, without half letters and what is not a letter or a sign, as a paste can bring along. */
export const tidy = (words: string) => words.replace(/[\p{Cc}\p{Cs}\s]+/gu, " ").trim();

const SUFFIX = /^(.+?),?\s+([JS]r\.?|II|III|IV)$/;

function nameOf(typed: TypedName): Name | null {
  const [first, last, whole] = [tidy(typed.first), tidy(typed.last), tidy(typed.whole)];
  if (typed.group) return whole === "" ? null : { literal: whole };
  if (typed.was !== undefined) {
    const before = typedName(typed.was);
    if (!before.group && before.first === first && before.last === last) return typed.was;
  }
  const [, family = last, suffix] = SUFFIX.exec(last) ?? [];
  const name: Name = {};
  if (family !== "") name.family = family;
  if (first !== "") name.given = first;
  if (suffix !== undefined) name.suffix = suffix;
  return family === "" && first === "" ? null : name;
}

/** An address as it was meant. Few people type the beginning of one. */
export function address(typed: string): string {
  const words = tidy(typed);
  if (words === "" || /^[a-z][a-z\d+.-]*:/i.test(words)) return words;
  return /^[^\s/]+\.[^\s/]+/.test(words) ? `https://${words}` : words;
}

function textOf(field: TextField, typed: string): string {
  if (field === "URL") return address(typed);
  const words = tidy(typed);
  // Copied as an address, but it is printed as one by itself.
  return field === "DOI" ? words.replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/i, "") : words;
}

/**
 * What would be saved. `before` is what is there now: a date in it that nobody has touched stays
 * exactly as it is, unless it was saved as plain words and can be read as a date.
 */
export function contentOf(form: Form, before?: Fields): Content {
  const fields: Fields = {};
  for (const field of textFields) {
    const text = textOf(field, form.text[field] ?? "");
    if (text !== "") fields[field] = text;
  }
  for (const field of nameFields) {
    const names = (form.names[field] ?? []).map(nameOf).filter((name) => name !== null);
    if (names.length > 0) fields[field] = names;
  }
  for (const field of ["issued", "accessed"] as const) {
    const words = tidy(form.dates[field] ?? "");
    const old = before?.[field];
    const isAsBefore = old !== undefined && !("literal" in old) && dateWords(old) === words;
    const date = isAsBefore ? old : parseDate(words);
    if (date !== null) fields[field] = date;
  }
  return {
    kind: form.kind,
    fields,
    note: form.note.replace(/[\0\p{Cs}]/gu, "").trim(),
    always_listed: form.always_listed,
  };
}

/** Whether there is anything to find it by, without which the server takes no source. */
export const canBeFound = ({ fields }: Content): boolean =>
  [fields.title, fields["container-title"], fields.URL].some((one) => one !== undefined) ||
  nameFields.some((field) => fields[field] !== undefined);

const TEXT_LENGTH = 2_000;
export const NOTE_LENGTH = 20_000;

const MOST_NAMES = 100;

/** What the server would refuse, by the field in which it is. */
export function problemsOf({ fields, note }: Content): Map<string, string> {
  const problems = new Map<string, string>();
  const isLong = (words: string) => words.length > TEXT_LENGTH;
  let names = 0;
  for (const field of Object.keys(fields) as FieldName[]) {
    const all = isNameField(field) ? (fields[field] ?? []) : [];
    names += all.length;
    if (names > MOST_NAMES && all.length > 0)
      problems.set(field, `There is room for ${MOST_NAMES} names in all. Take some of them out.`);
    else if (all.some((name) => Object.values(name).some(isLong)))
      problems.set(field, "One of these names is too long.");
    if (!isNameField(field) && isLong(valueWords(field, fields)))
      problems.set(field, "This is too long. Put the longer part in your notes.");
  }
  if (fields.URL !== undefined && !/^https?:\/\/[^\s/?#]\S*$/.test(fields.URL))
    problems.set("URL", "A web address begins with https:// and has no spaces.");
  if ((note ?? "").length > NOTE_LENGTH)
    problems.set("note", "This is too long. Shorten it a little.");
  return problems;
}
