/**
 * What a note says, in words, where the formatter is not at hand: in a comparison, and for other
 * programs. No editor here, as the outline does not load it.
 */

import type { FootnoteAttrs, Part } from "./shape";

export interface NoteRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
}
/** What a source is called, or null if it is not known. */
export type NameOf = (source_id: number) => string | null;
export const nobody: NameOf = () => null;

const LABELS = {
  ...{ page: "p.", time: "at", chapter: "chap.", section: "sec.", number: "no.", volume: "vol." },
};

/** With a space between two, where one belongs. */
const joined = (words: string, more: string) =>
  words === "" || more === "" || /\s$/.test(words) || /^[\s,.;:!?)\]”’]/.test(more)
    ? words + more
    : `${words} ${more}`;

function sourceWords(part: Extract<Part, { type: "source" }>, nameOf: NameOf): string {
  const { source_id, locator, prefix, suffix } = part;
  const name = nameOf(source_id) ?? "a source";
  const where = locator === null ? "" : `, ${LABELS[locator.type]} ${locator.value.trim()}`;
  return joined(joined(prefix, name + where), suffix);
}

export function runsOf(parts: readonly Part[], nameOf: NameOf = nobody): NoteRun[] {
  const runs: NoteRun[] = [];
  for (const part of parts) {
    const own: NoteRun[] =
      part.type === "source"
        ? [{ text: sourceWords(part, nameOf) }]
        : part.content.map(({ text, marks = [] }) => {
            const has = (type: string) => marks.some((mark) => mark.type === type);
            return { text, bold: has("bold"), italic: has("italic") };
          });
    const [first] = own;
    const last = runs.at(-1);
    if (first !== undefined && last !== undefined)
      first.text = joined(last.text, first.text).slice(last.text.length);
    runs.push(...own);
  }
  return runs;
}

/** What can be read of a note that is not as this page knows them. */
export function anyWords(value: unknown): string {
  if (typeof value !== "object" || value === null) return "";
  return Object.entries(value)
    .map(([key, one]) => (key === "text" && typeof one === "string" ? one : anyWords(one)))
    .filter((words) => words !== "")
    .join(" ");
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
