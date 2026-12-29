/**
 * What a footnote, and the mark for a source that is still needed, may hold: exactly what
 * server/clcbook/writing/document.py accepts. No editor here, as the outline does not load it.
 */

import type { Footnote as FootnoteAttrs, Part } from "../../../../citations/src/types.ts";
import { isId } from "../ids";
import { MARK_NOTE_LENGTH } from "../notes";

export type { FootnoteAttrs, Part };
export interface NeededAttrs {
  id: string;
  note: string;
}

const PARTS = 20;
export const WORDS_LENGTH = 10_000;
export const BESIDE_LENGTH = 500;
export const PLACE_LENGTH = 100;
const PLACES = ["page", "time", "chapter", "section", "number", "volume"];

// --- what they may hold

type Things = Record<string, unknown>;
/** Exactly these keys, and no other: one that is not known here would be lost without a word. */
const has = (value: unknown, ...keys: string[]): value is Things =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
const isList = (value: unknown): value is unknown[] => Array.isArray(value);

/** The server counts characters, of which some are two here. */
const lengthOf = (words: string) => Array.from(words).length;
export const isText = (value: unknown, most: number): value is string =>
  typeof value === "string" && !/[\p{Surrogate}\0]/u.test(value) && lengthOf(value) <= most;

function isWords(value: unknown): value is { text: string } {
  const keys = ["type", "text"];
  if (!has(value, ...keys) && !has(value, ...keys, "marks")) return false;
  const { type, text, marks = [{ type: "bold" }] } = value;
  if (type !== "text" || !isText(text, WORDS_LENGTH) || text === "") return false;
  if (!isList(marks) || marks.length === 0) return false;
  const names = marks.map((mark) => (has(mark, "type") ? mark.type : null));
  return new Set(names).size === names.length && names.every((n) => n === "bold" || n === "italic");
}

function isPlace(value: unknown): boolean {
  if (!has(value, "type", "value") || !PLACES.includes(value.type as string)) return false;
  return isText(value.value, PLACE_LENGTH) && !/^\p{White_Space}*$/u.test(value.value);
}

function isPart(value: unknown): value is Part {
  if (has(value, "type", "content"))
    return (
      value.type === "words" &&
      isList(value.content) &&
      value.content.length > 0 &&
      value.content.every(isWords)
    );
  if (!has(value, "type", "source_id", "locator", "prefix", "suffix")) return false;
  const { type, source_id, locator, prefix, suffix } = value;
  if (type !== "source" || !Number.isSafeInteger(source_id) || Number(source_id) < 1) return false;
  return (
    (locator === null || isPlace(locator)) &&
    isText(prefix, BESIDE_LENGTH) &&
    isText(suffix, BESIDE_LENGTH)
  );
}

export function areParts(value: unknown): value is Part[] {
  if (!isList(value) || value.length < 1 || value.length > PARTS || !value.every(isPart))
    return false;
  const words = value.flatMap((part) => (part.type === "words" ? part.content : []));
  return words.reduce((sum, { text }) => sum + lengthOf(text), 0) <= WORDS_LENGTH;
}

export const isFootnote = (value: unknown): value is FootnoteAttrs =>
  has(value, "id", "unsure", "parts") &&
  isId(value.id) &&
  typeof value.unsure === "boolean" &&
  areParts(value.parts);
const isNeeded = (value: unknown): value is NeededAttrs =>
  has(value, "id", "note") && isId(value.id) && isText(value.note, MARK_NOTE_LENGTH);

/**
 * Throws if a text, as it is stored, has a note with something in it that is not known here. The
 * editor would leave that out in silence, and the next save would lose it.
 */
export function checkNotes(node: object): void {
  const { type, content } = node as { type?: unknown; content?: unknown };
  if (type === "footnote" || type === "sourceNeeded") {
    const isRight =
      (has(node, "type", "attrs") || has(node, "type", "attrs", "marks")) &&
      (type === "footnote" ? isFootnote(node.attrs) : isNeeded(node.attrs)) &&
      (!("marks" in node) || (isList(node.marks) && node.marks.length > 0));
    if (!isRight) throw new RangeError(`There is more, or less, in a ${type} than is known here`);
  } else if (isList(content))
    for (const child of content) if (typeof child === "object" && child !== null) checkNotes(child);
}

/**
 * The same parts without what cannot be stored: halves of a character, words that are none, and
 * places that are empty. Null if they are too long, or nothing is left.
 */
export function cleanParts(parts: readonly Part[]): Part[] | null {
  const clean = (words: string) => words.replaceAll(/[\p{Surrogate}\0]/gu, "");
  const kept = parts.flatMap((part): Part[] => {
    if (part.type === "words") {
      const content = part.content
        .map((node) => ({ ...node, text: clean(node.text) }))
        .filter(({ text }) => text !== "");
      return content.length === 0 ? [] : [{ ...part, content }];
    }
    const { locator, prefix, suffix } = part;
    const value = clean(locator?.value ?? "");
    const isEmpty = locator === null || /^\p{White_Space}*$/u.test(value);
    return [
      {
        ...{ ...part, prefix: clean(prefix), suffix: clean(suffix) },
        locator: isEmpty ? null : { ...locator, value },
      },
    ];
  });
  return areParts(kept) ? kept : null;
}
