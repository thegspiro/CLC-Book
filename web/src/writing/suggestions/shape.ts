/**
 * What a suggestion may hold: exactly what server/clcbook/writing/document.py accepts. It is on the
 * words that it is for, and has the words that are proposed in their place. No editor here, as the
 * outline does not load it.
 */

import type { Part } from "../../../../citations/src/types.ts";
import { isId } from "../ids";
import { has, isList, isText, lengthOf, type Things } from "../values";

export const SUGGESTION = "suggestion";
/** On a change that only decides on suggestions: it has all that it is to have, and is no typing. */
export const DECIDED = "decided";
const BY_LENGTH = 100;
const WORDS_LENGTH = 20_000;

/** Some of the new words, with how they look. */
export interface NewWords {
  type: "text";
  text: string;
  marks?: { type: "bold" | "italic" }[];
}

export interface SuggestionAttrs {
  id: string;
  /** Who suggested it, or "". */
  by: string;
  /** The words that it is for, as they were then. */
  was: string;
  /** None if those are to go. */
  words: NewWords[];
}

function isNewWords(value: unknown): value is NewWords {
  if (!has(value, "type", "text") && !has(value, "type", "text", "marks")) return false;
  const { type, text, marks } = value;
  if (type !== "text" || !isText(text, WORDS_LENGTH) || text === "") return false;
  if (!("marks" in value)) return true;
  if (!isList(marks) || marks.length === 0) return false;
  const names = marks.map((mark) => (has(mark, "type") ? mark.type : null));
  return (
    new Set(names).size === names.length &&
    names.every((name) => name === "bold" || name === "italic")
  );
}

/** Texts with no more than bold and italic, so long at most together. There may be none. */
export const areWords = (value: unknown, most: number): value is NewWords[] =>
  isList(value) &&
  value.every(isNewWords) &&
  value.reduce((sum, { text }) => sum + lengthOf(text), 0) <= most;

export const isSuggestionAttrs = (value: unknown): value is SuggestionAttrs =>
  has(value, "id", "by", "was", "words") &&
  isId(value.id) &&
  isText(value.by, BY_LENGTH) &&
  isText(value.was, WORDS_LENGTH) &&
  value.was !== "" &&
  areWords(value.words, WORDS_LENGTH);

const isSuggestion = (mark: unknown): mark is Things =>
  typeof mark === "object" && mark !== null && (mark as Things).type === SUGGESTION;

/** Whether there is at most one among these marks, which are on the same words, and it is right. */
export function areSuggestions(marks: readonly unknown[]): boolean {
  const own = marks.filter(isSuggestion);
  return (
    own.length < 2 &&
    own.every((mark) => has(mark, "type", "attrs") && isSuggestionAttrs(mark.attrs))
  );
}

/** The same for two that say the same, down to how their words are divided, as the server asks. */
export const saysOf = ({ id, by, was, words }: SuggestionAttrs) =>
  JSON.stringify([id, by, was, words.map(({ text, marks }) => [text, marks?.map((m) => m.type)])]);

// --- from the clipboard

/** Any page can put anything there. */
export function suggestionIn(element: Element): SuggestionAttrs | false {
  try {
    const given = JSON.parse(element.getAttribute("data-suggestion") ?? "") as unknown;
    return isSuggestionAttrs(given) ? given : false;
  } catch {
    return false; // and the words are only words
  }
}

// --- in the words of a footnote

type Words = Extract<Part, { type: "words" }>["content"];
type Word = Words[number];
export const suggestionOn = ({ marks = [] }: { marks?: object[] }): SuggestionAttrs | null =>
  (marks.find(isSuggestion) as { attrs: SuggestionAttrs } | undefined)?.attrs ?? null;

/** Words that nothing divides any more are joined again. */
export function joined<One extends { type?: string; text?: string; marks?: object[] }>(
  words: readonly One[],
): One[] {
  const all: One[] = [];
  for (const word of words) {
    const last = all.at(-1);
    const isSame =
      last?.type === "text" &&
      word.type === "text" &&
      JSON.stringify(last.marks) === JSON.stringify(word.marks);
    if (isSame) all[all.length - 1] = { ...last, text: `${last.text ?? ""}${word.text ?? ""}` };
    else all.push(word);
  }
  return all;
}

/** With this suggestion in the place of the one on it, or with none. */
export function withSuggestion<One extends { marks?: object[] }>(
  word: One,
  to: SuggestionAttrs | null,
): One {
  const { marks = [], ...rest } = word;
  const others = marks.filter((mark) => !isSuggestion(mark));
  const all = to === null ? others : [...others, { type: SUGGESTION, attrs: to }];
  return (all.length === 0 ? rest : { ...rest, marks: all }) as One;
}

export const wordsIn = (part: Part): Words => (part.type === "words" ? part.content : []);
export const hasSuggestions = (parts: readonly Part[]) =>
  parts.some((part) => wordsIn(part).some((word) => suggestionOn(word) !== null));

/** The same footnote with other suggestions, or without those for which there is null. */
export function withSuggestionsInParts(
  parts: readonly Part[],
  change: (suggestion: SuggestionAttrs, word: Word, part: number) => SuggestionAttrs | null,
): Part[] {
  return parts.map((part, index) => {
    if (part.type !== "words") return part;
    const content = part.content.map((word) => {
      const own = suggestionOn(word);
      return own === null ? word : withSuggestion(word, change(own, word, index));
    });
    return { ...part, content: joined(content) };
  });
}

/** For whatever is only about what a footnote says. */
export const withoutSuggestions = (parts: readonly Part[]): Part[] =>
  hasSuggestions(parts) ? withSuggestionsInParts(parts, () => null) : [...parts];

// --- in a text as it is stored

interface Stored {
  type?: string;
  text?: string;
  content?: Stored[];
  attrs?: object;
  marks?: object[];
}

/** The text as it is without them, and with nothing divided. Other texts stay as they are. */
export function plainOf<Text extends object>(text: Text): Text {
  const look = (node: Stored): Stored => {
    let own = suggestionOn(node) === null ? node : withSuggestion(node, null);
    if (node.type === "footnote" && own.attrs !== undefined && "parts" in own.attrs)
      own = {
        ...own,
        attrs: { ...own.attrs, parts: withoutSuggestions(own.attrs.parts as Part[]) },
      };
    return own.content === undefined ? own : { ...own, content: joined(own.content.map(look)) };
  };
  return look(text) as Text;
}
