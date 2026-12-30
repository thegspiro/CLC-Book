/** What is typed in the form of a record, and what of a record that makes. */

import { NOTE_LENGTH, tidy } from "../sources/form";
import { newId } from "../writing/ids";
import { factOf, storyLabels, typedFact, type TypedFact } from "./facts";
import type { Content, Facts, Kind, OtherName } from "./types";

/** One other name as it is typed. */
export interface TypedOther extends Required<OtherName> {
  /** To know it by when one before it goes. */
  id: string;
}

export interface Form extends Omit<Content, "published" | "others" | "facts"> {
  published: string;
  others: TypedOther[];
  facts: TypedFact[];
  story: string;
}

export const emptyOther = (): TypedOther => ({
  ...{ id: newId(), name: "", points: false, published: "" },
});

export const emptyForm = (): Form => ({
  ...{
    kind: "person",
    thing: null,
    name: "",
    published: "",
    others: [],
    facts: [],
    story: "",
    note: "",
  },
});

export const formOf = (content: Content): Form => ({
  ...{ kind: content.kind, thing: content.thing, name: content.name, note: content.note },
  published: content.published ?? "",
  others: content.others.map(({ name, points, published = "" }) => ({
    ...{ id: newId(), name, points, published },
  })),
  facts: (content.facts?.rows ?? []).map(typedFact),
  story: content.facts?.story ?? "",
});

type Later = "facts" | "story" | "published";
type Begun = Omit<Form, Later | "others"> &
  Partial<Pick<Form, Later>> & {
    others: (Omit<TypedOther, "published"> & { published?: string })[];
  };

/**
 * Unsaved words with all that the form has. Those from before there were any facts, or any
 * published names, say nothing of them, and must not take away what is saved.
 */
export function completed(form: Begun, saved: Content | null): Form {
  const now = saved === null ? emptyForm() : formOf(saved);
  const { facts = now.facts, story = now.story, published = now.published } = form;
  const others = form.others.map((other) => {
    const its = now.others.find(({ name }) => alike(name) === alike(tidy(other.name)));
    return { ...other, published: other.published ?? its?.published ?? "" };
  });
  return { ...form, facts, story, published, others };
}

/** Without half letters, and what is around it. */
const longText = (words: string) => words.replace(/[\0\p{Cs}]/gu, "").trim();

function factsOf({ facts, story: typed }: Form): Facts {
  const [rows, story] = [facts.flatMap(factOf), longText(typed)];
  return rows.length === 0 && story === "" ? {} : { story, rows };
}

/**
 * Whether the other names have room for what stands in for them. It is also there when only they
 * have one, as nothing may be saved that is not on the screen.
 */
export const hasStandIns = ({ kind, published, others }: Form): boolean =>
  kind === "person" && [published, ...others.map((other) => other.published)].some(tidy);

/** What would be saved. */
export const contentOf = (form: Form): Content => ({
  ...{ kind: form.kind, thing: form.thing, name: tidy(form.name) },
  published: form.kind === "person" ? tidy(form.published) : "",
  others: form.others
    .map(({ name, points, published }) => ({
      ...{ name: tidy(name), points },
      ...(form.kind === "person" && tidy(published) !== "" && { published: tidy(published) }),
    }))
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
  const { name, published = "", others, note } = contentOf(form);
  if (name === "") problems.set("name", "Fill in the name first.");
  else if (isLong(name)) problems.set("name", tooLong);
  if (isLong(published)) problems.set("published", tooLong);
  if (others.length > MOST_OTHERS)
    problems.set("others", `There is room for ${MOST_OTHERS} other names. Take some of them out.`);
  const before = new Set<string>();
  for (const { id, name, published } of form.others) {
    const words = tidy(name);
    if (words === "") continue;
    if (isLong(words)) problems.set(`other-${id}`, tooLong);
    else if (before.has(alike(words))) problems.set(`other-${id}`, "This name is here twice.");
    before.add(alike(words));
    if (form.kind === "person" && isLong(tidy(published))) problems.set(`stand-in-${id}`, tooLong);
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
  if (field.startsWith("stand-in-")) return "Stand-in";
  if (field.startsWith("fact")) return "Facts";
  if (field === "story") return storyLabels[kind];
  const labels: Record<string, string> = {
    ...{ name: "Name", published: "Published name" },
    ...{ others: "Other names", note: "Private notes" },
  };
  return labels[field] ?? field;
}
