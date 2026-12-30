/** What is typed in the form of a record, and what of a record that makes. */

import { NOTE_LENGTH, tidy } from "../sources/form";
import { newId } from "../writing/ids";
import { factOf, storyLabels, typedFact, type TypedFact } from "./facts";
import type { Content, Facts, Kind, OtherName } from "./types";

/** One other name as it is typed. */
export interface TypedOther extends OtherName {
  /** To know it by when one before it goes. */
  id: string;
}

export interface Form extends Omit<Content, "others" | "facts"> {
  others: TypedOther[];
  facts: TypedFact[];
  story: string;
}

export const emptyOther = (): TypedOther => ({ id: newId(), name: "", points: false });

export const emptyForm = (): Form => ({
  ...{ kind: "person", thing: null, name: "", others: [], facts: [], story: "", note: "" },
});

export const formOf = ({ kind, thing, name, others, note, facts }: Content): Form => ({
  ...{ kind, thing, name, note },
  others: others.map(({ name, points }) => ({ id: newId(), name, points })),
  facts: (facts?.rows ?? []).map(typedFact),
  story: facts?.story ?? "",
});

type Begun = Omit<Form, "facts" | "story"> & Partial<Pick<Form, "facts" | "story">>;

/**
 * Unsaved words with all that the form has. Those from before there were any facts say nothing
 * of them, and must not take away what is saved.
 */
export function completed(form: Begun, saved: Content | null): Form {
  const now = saved === null ? emptyForm() : formOf(saved);
  const { facts = now.facts, story = now.story } = form;
  return { ...form, facts, story };
}

/** Without half letters, and what is around it. */
const longText = (words: string) => words.replace(/[\0\p{Cs}]/gu, "").trim();

function factsOf({ facts, story: typed }: Form): Facts {
  const [rows, story] = [facts.flatMap(factOf), longText(typed)];
  return rows.length === 0 && story === "" ? {} : { story, rows };
}

/** What would be saved. */
export const contentOf = (form: Form): Content => ({
  ...{ kind: form.kind, thing: form.thing, name: tidy(form.name) },
  others: form.others
    .map(({ name, points }) => ({ name: tidy(name), points }))
    .filter(({ name }) => name !== ""),
  note: longText(form.note),
  facts: factsOf(form),
});

const NAME_LENGTH = 300;
const WORDS_LENGTH = 500;
const DATE_LENGTH = 2_000;
const PAGES_LENGTH = 100;
export const STORY_LENGTH = 100_000;
export const MOST_FACTS = 200;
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
  const facts = form.facts.filter((fact) => factOf(fact).length > 0);
  if (facts.length > MOST_FACTS)
    problems.set("facts", `There is room for ${MOST_FACTS} facts. Take some of them out.`);
  for (const { id, words, from, to, source_id, pages } of facts) {
    const lengths = {
      words: WORDS_LENGTH,
      from: DATE_LENGTH,
      to: DATE_LENGTH,
      pages: PAGES_LENGTH,
    };
    const typed = { words, from, to, pages: source_id === null ? "" : pages };
    for (const part of ["words", "from", "to", "pages"] as const)
      if (lengthOf(tidy(typed[part])) > lengths[part])
        problems.set(`fact-${id}-${part}`, "This is too long. Put the longer part below.");
  }
  if (lengthOf(longText(form.story)) > STORY_LENGTH)
    problems.set("story", "This is too long. Shorten it a little.");
  if (lengthOf(note) > NOTE_LENGTH) problems.set("note", "This is too long. Shorten it a little.");
  return problems;
}

/** What a field is called on the screen. */
export function labelOf(field: string, kind: Kind): string {
  if (field.startsWith("other-")) return "Other name";
  if (field.startsWith("fact")) return "Facts";
  if (field === "story") return storyLabels[kind];
  return { name: "Name", others: "Other names", note: "Private notes" }[field] ?? field;
}
