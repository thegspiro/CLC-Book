/**
 * What a note says, in words, where the formatter is not at hand: in a comparison, and for other
 * programs. No editor here, as the outline does not load it.
 */

import { leavesQuoteOpen, needsSpace } from "../../../../citations/src/spaces.ts";
import type { FootnoteAttrs, Part } from "./shape";

export interface NoteRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
}
/** What a source is called, or null if it is not known. */
export type NameOf = (source_id: number) => string | null;
const nobody: NameOf = () => null;
/** What a footnote says. */
export type Say = (note: Pick<FootnoteAttrs, "parts">) => readonly NoteRun[];

const LABELS = {
  ...{ page: "p.", time: "at", chapter: "chap.", section: "sec.", number: "no.", volume: "vol." },
};

/** With a space between two, where one belongs. */
const joined = (words: string, more: string, isQuoteOpen = false) =>
  needsSpace(words, more, isQuoteOpen) ? `${words} ${more}` : words + more;

function sourceWords(part: Extract<Part, { type: "source" }>, nameOf: NameOf): string {
  const { source_id, locator, prefix, suffix } = part;
  const name = nameOf(source_id) ?? "a source";
  const where = locator === null ? "" : `, ${LABELS[locator.type]} ${locator.value.trim()}`;
  return joined(joined(prefix, name + where), suffix);
}

export function runsOf(parts: readonly Part[], nameOf: NameOf = nobody): NoteRun[] {
  const runs: NoteRun[] = [];
  let typed = "";
  for (const part of parts) {
    const own: NoteRun[] =
      part.type === "source"
        ? [{ text: sourceWords(part, nameOf) }]
        : part.content.map(({ text, marks = [] }) => {
            const has = (type: string) => marks.some((mark) => mark.type === type);
            return { text, bold: has("bold"), italic: has("italic") };
          });
    const [first] = own;
    const before = wordsOf(runs);
    const words = part.type === "words" ? wordsOf(own) : "";
    if (first !== undefined)
      first.text = joined(before, first.text, leavesQuoteOpen(typed)).slice(before.length);
    typed += words;
    runs.push(...own);
  }
  return runs;
}

/** As words can say it that know no more of a source than its name. */
export const byName =
  (nameOf: NameOf = nobody): Say =>
  ({ parts }) =>
    runsOf(parts, nameOf);
export const plainly = byName();

/** What can be read of a note that is not as this page knows them. */
export function anyWords(value: unknown): string {
  if (typeof value !== "object" || value === null) return "";
  return Object.entries(value)
    .map(([key, one]) => (key === "text" && typeof one === "string" ? one : anyWords(one)))
    .filter((words) => words !== "")
    .join(" ");
}

/** A sentence about a note, and as runs only if some of it is bold or italic. */
export type Told = string | readonly NoteRun[];
export function told(...parts: Told[]): Told {
  const runs = parts.flatMap((one) => (typeof one === "string" ? [{ text: one }] : one));
  return runs.some(({ bold, italic }: NoteRun) => bold === true || italic === true)
    ? runs
    : wordsOf(runs);
}

export const wordsOf = (runs: readonly NoteRun[]) => runs.map(({ text }) => text).join("");

const escaped = (words: string) =>
  words
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** A footnote in HTML, with all of it for this page, and its number for any other program. */
export const footnoteHtml = (attrs: FootnoteAttrs, number: number | string) =>
  `<sup data-footnote="${escaped(JSON.stringify(attrs))}">[${number}]</sup>`;

/** A source that is needed, for this page. Its note is private, so only that it has one. */
export const neededHtml = (id: string, isNoted: boolean) =>
  `<span data-source-needed="" data-id="${escaped(id)}"${isNoted ? ' data-noted=""' : ""}></span>`;

/** The line of a note below what was copied. */
export const lineText = (number: number, runs: readonly NoteRun[]) =>
  `[${number}] ${wordsOf(runs)}`;
export function lineHtml(number: number, runs: readonly NoteRun[]): string {
  const words = runs.map(({ text, bold, italic }) => {
    const own = italic === true ? `<em>${escaped(text)}</em>` : escaped(text);
    return bold === true ? `<strong>${own}</strong>` : own;
  });
  return `<p data-note-line="">[${number}] ${words.join("")}</p>`;
}
