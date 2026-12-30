/** What is typed in the form of a record, and what of a record that makes. */

import { NOTE_LENGTH, tidy } from "../sources/form";
import { newId } from "../writing/ids";
import type { Content, OtherName } from "./types";

/** One other name as it is typed. */
export interface TypedOther extends OtherName {
  /** To know it by when one before it goes. */
  id: string;
}

export interface Form extends Omit<Content, "others"> {
  others: TypedOther[];
}

export const emptyOther = (): TypedOther => ({ id: newId(), name: "", points: false });

export const emptyForm = (): Form => ({
  ...{ kind: "person", thing: null, name: "", others: [], note: "" },
});

export const formOf = ({ kind, thing, name, others, note }: Content): Form => ({
  ...{ kind, thing, name, note },
  others: others.map(({ name, points }) => ({ id: newId(), name, points })),
});

/** What would be saved. */
export const contentOf = ({ kind, thing, name, others, note }: Form): Content => ({
  ...{ kind, thing, name: tidy(name) },
  others: others
    .map(({ name, points }) => ({ name: tidy(name), points }))
    .filter(({ name }) => name !== ""),
  note: note.replace(/[\0\p{Cs}]/gu, "").trim(),
});

const NAME_LENGTH = 300;
export const MOST_OTHERS = 50;

/**
 * The same for two names that differ in letter case only, or in how an accent is stored. It takes
 * the same ones together as casefold() on the server, which toLowerCase() alone does not: "ß" is
 * "ss" there, both small sigmas are one letter, and the "ı" without a dot is not an "i".
 */
export const alike = (name: string) =>
  name
    .normalize("NFC")
    .replace(/[^ı]/gu, (letter) => letter.toLowerCase().toUpperCase().toLowerCase())
    .replaceAll("ς", "σ");

/** As the server counts, for which a letter outside the common ones is one and not two. */
const lengthOf = (words: string) => Array.from(words).length;
const isLong = (name: string) => lengthOf(name) > NAME_LENGTH;
const tooLong = "This is too long. Put the longer part in your notes.";

/** What the server would refuse, by the field in which it is, from the top of the form. */
export function problemsOf(form: Form): Map<string, string> {
  const problems = new Map<string, string>();
  const { name, others, note } = contentOf(form);
  if (name === "") problems.set("name", "Fill in the name first.");
  else if (isLong(name)) problems.set("name", tooLong);
  if (others.length > MOST_OTHERS)
    problems.set("others", `There is room for ${MOST_OTHERS} other names. Take some of them out.`);
  const before = new Set<string>();
  for (const { id, name } of form.others) {
    const words = tidy(name);
    if (words === "") continue;
    if (isLong(words)) problems.set(`other-${id}`, tooLong);
    else if (before.has(alike(words))) problems.set(`other-${id}`, "This name is here twice.");
    before.add(alike(words));
  }
  if (lengthOf(note) > NOTE_LENGTH) problems.set("note", "This is too long. Shorten it a little.");
  return problems;
}

/** What a field is called on the screen. */
export function labelOf(field: string): string {
  if (field.startsWith("other-")) return "Other name";
  return { name: "Name", others: "Other names", note: "Private notes" }[field] ?? field;
}
