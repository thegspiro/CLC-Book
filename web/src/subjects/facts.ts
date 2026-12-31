/** What is known of a person, a place, or a thing: which facts there are, and how each is typed. */

import { tidy } from "../sources/form";
import { dateWords, parseDate } from "../sources/formatter";
import type { SourceDate } from "../sources/types";
import { newId } from "../writing/ids";
import type { Fact, FactKind, Kind } from "./types";

interface FactLook {
  label: string;
  /** What its words are called in the form. */
  words: string;
  from: string;
  /** Only for what can last. */
  to?: string;
  /** Whether a first date alone means "from then on". */
  lasts?: boolean;
}

const lasting = { from: "From", to: "To", lasts: true };

/** In the order in which they stand in a record. The server has the same: see subjects/facts.py. */
export const factLooks: Record<FactKind, FactLook> = {
  born: { label: "Born", words: "Where, and what else is known", from: "Date" },
  died: { label: "Died", words: "Where, and what else is known", from: "Date" },
  role: { label: "Role", words: "What the role was", ...lasting },
  address: { label: "Address", words: "Street and town", ...lasting },
  in_use: { label: "In use", words: "By whom, and what else is known", ...lasting },
  used_for: { label: "Used for", words: "What it was used for", ...lasting },
  date: { label: "Date", words: "What happened then", from: "Date" },
  place_now: {
    label: "Where it is now",
    words: "Where, or who has it",
    from: "Date you learned it",
  },
  other: {
    label: "Something else",
    words: "What is known",
    from: "Date",
    to: "Until, if it lasted",
  },
};
export const factKinds = Object.keys(factLooks) as FactKind[];

/** Those that are offered. Any other that a record has is shown too. */
export const factsOf: Record<Kind, FactKind[]> = {
  person: ["born", "died", "role", "other"],
  place: ["address", "in_use", "used_for", "other"],
  thing: ["date", "place_now", "other"],
};

/** What the long text is called. */
export const storyLabels: Record<Kind, string> = {
  ...{ person: "Biography", place: "History", thing: "Description" },
};

/** One fact as it is typed. */
export interface TypedFact extends Omit<Fact, "from" | "to"> {
  from: string;
  to: string;
  /** Its dates before anyone typed, which may say more than the words for them. */
  was?: Pick<Fact, "from" | "to">;
}

export const emptyFact = (kind: FactKind): TypedFact => ({
  ...{ id: newId(), kind, words: "", from: "", to: "" },
  ...{ source_id: null, pages: "" },
});

export const typedFact = ({ from, to, ...fact }: Fact): TypedFact => ({
  ...fact,
  from: from === null ? "" : dateWords(from),
  to: to === null ? "" : dateWords(to),
  was: { from, to },
});

/** As in the form of a source, a date that nobody has touched stays exactly as it is. */
export function dateOf(typed: string, before: SourceDate | null | undefined): SourceDate | null {
  const words = tidy(typed);
  const isAsBefore = before && !("literal" in before) && dateWords(before) === words;
  return isAsBefore ? before : parseDate(words);
}

/** What would be saved of it, or nothing if nothing is in it. */
export function factOf({ was, ...typed }: TypedFact): Fact[] {
  const { id, kind, source_id } = typed;
  const [from, to] = [dateOf(typed.from, was?.from), dateOf(typed.to, was?.to)];
  const [words, pages] = [tidy(typed.words), source_id === null ? "" : tidy(typed.pages)];
  if (words === "" && from === null && to === null && source_id === null) return [];
  return [{ id, kind, words, from, to, source_id, pages }];
}

/** With a new one after those of its kind and of those before it. */
export function putIn(facts: TypedFact[], fact: TypedFact): TypedFact[] {
  const place = (kind: FactKind) => factKinds.indexOf(kind);
  const at = facts.findLastIndex(({ kind }) => place(kind) <= place(fact.kind));
  return facts.toSpliced(at + 1, 0, fact);
}
