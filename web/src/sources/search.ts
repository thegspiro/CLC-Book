/** Finding a source by any words of it, while they are typed. */

import type { Name, Source } from "./types";
import { lineFor, nameWords, valueWords, yearWords } from "./words";

// Letters that are no other letter with a mark on it.
const plainer: Record<string, string> = { ø: "o", æ: "ae", œ: "oe", ß: "ss", đ: "d", ł: "l" };

/** The same for "Émile’s mid–week" as for "emiles mid-week". */
export const folded = (words: string): string =>
  words
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/[øæœßđł]/g, (letter) => plainer[letter] ?? letter)
    // Also without any, as few type them in a search. Quotation marks are only around words.
    .replace(/['‘’ʼʻ`´′"“”„«»]/g, "")
    .replace(/[\u2010-\u2015\u2212]/g, "-");

interface Known {
  /** The title and the names, also as they stand in the list. */
  first: string;
  all: string;
  order: [string, string, string];
}

// A source is never changed, only replaced, so this stays true.
const known = new WeakMap<Source, Known>();

function know(source: Source): Known {
  const before = known.get(source);
  if (before !== undefined) return before;
  const { fields, note } = source;
  const names = (["author", "editor", "translator", "recipient", "interviewer"] as const)
    .flatMap((field): Name[] => fields[field] ?? [])
    .map(nameWords);
  const { who, what, when } = lineFor(source);
  const first = folded([fields.title, what, who, ...names].filter(Boolean).join("\n"));
  const rest = [
    ...[fields["container-title"], fields["collection-title"], fields["event-title"]],
    ...[fields.publisher, fields["publisher-place"]],
    ...[fields.archive, fields.archive_collection, fields.archive_location],
    ...[fields["archive-place"], yearWords(fields.issued), valueWords("issued", fields)],
    ...[fields.URL, note],
  ];
  const found: Known = {
    first,
    all: `${first}\n${folded(rest.filter(Boolean).join("\n"))}`,
    // As in a bibliography, an article at the start of a title does not count.
    order: [folded(who), folded(what).replace(/^(an?|the) /, ""), when],
  };
  known.set(source, found);
  return found;
}

const collator = new Intl.Collator("en", { numeric: true });

/** By author and then title. Those without an author come last, by title. */
function inOrder(a: Source, b: Source): number {
  const [one, other] = [know(a).order, know(b).order];
  if ((one[0] === "") !== (other[0] === "")) return one[0] === "" ? 1 : -1;
  for (const at of [0, 1, 2] as const) {
    const difference = collator.compare(one[at], other[at]);
    if (difference !== 0) return difference;
  }
  return a.id - b.id;
}

/**
 * Those in which every one of these words is somewhere, by author and then title. Those with all
 * of them in the title or in a name come first. No words find everything.
 */
export function searchSources(sources: Source[], words: string): Source[] {
  const wanted = folded(words)
    .split(/\s+/)
    // "Roe, Bo" also finds Bo Roe.
    .map((word) => word.replace(/[,;]+$/, ""))
    .filter((word) => /[\p{L}\p{N}]/u.test(word));
  const hasAll = (text: string) => wanted.every((word) => text.includes(word));
  const found = sources.filter((source) => hasAll(know(source).all)).sort(inOrder);
  const isFirst = (source: Source) => hasAll(know(source).first);
  return [...found.filter(isFirst), ...found.filter((source) => !isFirst(source))];
}
