/**
 * What a tag may hold: exactly what server/clcbook/writing/document.py accepts. It says which
 * person, place, or thing the words are about. No editor here, as the outline does not load it.
 */

import type { Part } from "../../../../citations/src/types.ts";
import { isId } from "../ids";
import { noteOf } from "../notes";
import { has, isText, type Things } from "../values";

export const TAG = "tag";
/** On the same words. */
export const MAX_TAGS = 20;
export const SUBHEADING_LENGTH = 200;
/**
 * In place of the record, for a tag on the clipboard. Any program can read that, so only the id is
 * there, and this browser keeps what the tag says: see clipboard.ts.
 */
export const KEPT = 0;

export interface TagAttrs {
  id: string;
  subject_id: number;
  /** "" for none. */
  sub: string;
  /** False for a passing mention, which the index leaves out. */
  listed: boolean;
}

/** `isCopied`: it comes from the clipboard. */
export const isTagAttrs = (value: unknown, isCopied = false): value is TagAttrs =>
  has(value, "id", "subject_id", "sub", "listed") &&
  isId(value.id) &&
  Number.isSafeInteger(value.subject_id) &&
  (Number(value.subject_id) >= 1 || (isCopied && value.subject_id === KEPT)) &&
  isText(value.sub, SUBHEADING_LENGTH) &&
  typeof value.listed === "boolean";

const isTag = (mark: unknown): mark is Things =>
  typeof mark === "object" && mark !== null && (mark as Things).type === TAG;

/** Whether all tags among these marks, which are on the same words, are as they must be. */
export function areTags(marks: readonly unknown[], isCopied = false): boolean {
  const tags = marks.filter(isTag);
  const ids = tags.map((mark) =>
    has(mark, "type", "attrs") && isTagAttrs(mark.attrs, isCopied) ? mark.attrs.id : null,
  );
  return tags.length <= MAX_TAGS && !ids.includes(null) && new Set(ids).size === ids.length;
}

/** A subheading as it can be stored: in one line, with no space around it. */
export const subheading = (words: string) =>
  noteOf(words.replaceAll(/\s+/g, " ").trim(), SUBHEADING_LENGTH);

// --- in the words of a footnote

type Words = Extract<Part, { type: "words" }>["content"];
type Word = Words[number];
export const tagsOn = ({ marks = [] }: Word): TagAttrs[] =>
  marks.filter(isTag).map((mark) => (mark as unknown as { attrs: TagAttrs }).attrs);

/** Every tag in a footnote, with the words that it stands on there. */
export const tagsInParts = (parts: readonly Part[]): { attrs: TagAttrs; text: string }[] =>
  parts.flatMap((part) =>
    part.type === "words"
      ? part.content.flatMap((word) => tagsOn(word).map((attrs) => ({ attrs, text: word.text })))
      : [],
  );

/**
 * The same footnote with other tags, or without those for which there is null. Words that only a
 * tag had divided are joined again.
 */
export function withTagsInParts(
  parts: readonly Part[],
  change: (tag: TagAttrs, others: readonly TagAttrs[]) => TagAttrs | null,
): Part[] {
  const changed = (word: Word): Word => {
    const { marks = [], ...rest } = word;
    const all = tagsOn(word);
    const kept = marks.flatMap((mark) => {
      if (!isTag(mark)) return [mark];
      const attrs = change((mark as unknown as { attrs: TagAttrs }).attrs, all);
      return attrs === null ? [] : [{ type: TAG, attrs }];
    });
    return kept.length === 0 ? rest : { ...rest, marks: kept };
  };
  return parts.map((part) => {
    if (part.type !== "words") return part;
    const content: Words = [];
    for (const word of part.content.map(changed)) {
      const last = content.at(-1);
      if (last !== undefined && JSON.stringify(last.marks) === JSON.stringify(word.marks))
        content[content.length - 1] = { ...last, text: last.text + word.text };
      else content.push(word);
    }
    return { ...part, content };
  });
}

/** For whatever is only about what a footnote says. */
export const withoutTags = (parts: readonly Part[]): Part[] => withTagsInParts(parts, () => null);
