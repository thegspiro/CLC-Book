/** Pages and times in words, and back. */

import type { Locator } from "../../../citations/src/types.ts";
import { counted } from "../writing/words";
import type { FileKind, Range, SourceFile } from "./types";

/** Such as 0:05, 12:34, or 1:02:03. */
export function timeWords(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const [hours, minutes] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60];
  const two = (n: number) => String(n).padStart(2, "0");
  return `${hours > 0 ? `${hours}:${two(minutes)}` : minutes}:${two(seconds % 60)}`;
}

/** Where a time that was typed begins, such as 12:34 or 1:02:03–1:05:00. Null if it is none. */
export function msOf(words: string): number | null {
  const found = /^\s*(?:(\d{1,2}):)?(\d{1,3}):(\d{2})(?![\d:])/.exec(words);
  if (found === null) return null;
  const [hours, minutes, seconds] = [found[1] ?? "0", found[2], found[3]].map(Number);
  if (seconds === undefined || seconds > 59 || minutes === undefined || hours === undefined)
    return null;
  return ((hours * 60 + minutes) * 60 + seconds) * 1000;
}

const TIME = String.raw`(?:\d{1,2}:)?\d{1,3}:\d{2}(?![\d:])`;
const RANGE = new RegExp(
  String.raw`^\s*(?:at\s+)?(${TIME})(?:\s*(?:[-‐‑–—−]|to)\s*(${TIME})[\s.,;]*$)?`,
  "i",
);

/** From when to when, in seconds, as in 12:34–13:10. `ends` is null where only one time stands. */
export function timesIn(words: string): { starts: number; ends: number | null } | null {
  const found = RANGE.exec(words);
  const [starts, ends] = [msOf(found?.[1] ?? ""), msOf(found?.[2] ?? "")];
  return starts === null
    ? null
    : { starts: starts / 1000, ends: ends === null ? null : ends / 1000 };
}

export const rangeWords = ({ starts, ends }: Range) =>
  `${timeWords(starts * 1000)}–${timeWords(ends * 1000)}`;

/**
 * Whole seconds with all of these thousandths in them, or null without an end. Something that is
 * over at once lasts a second.
 */
export function rangeOver(starts: number, ends: number | null): Range | null {
  if (ends === null) return null;
  const first = Math.floor(starts / 1000);
  return { starts: first, ends: Math.max(first + 1, Math.ceil(ends / 1000)) };
}

type Paged = Pick<SourceFile, "has_pages" | "first_page" | "parts">;

/** The number printed on this page, or null on one from before number 1, or without pages. */
export function pageOf(file: Paged, n: number): number | null {
  const number = file.first_page + n;
  return file.has_pages && number >= 1 ? number : null;
}

/** Which page is meant by "12" or "45–47", or null if it is not in this file. */
export function partAt(file: Paged, words: string): number | null {
  const typed = /^\s*(\d{1,6})(?!\d)/.exec(words)?.[1];
  if (typed === undefined || !file.has_pages) return null;
  const n = Number(typed) - file.first_page;
  return n >= 0 && n < file.parts && Number(typed) >= 1 ? n : null;
}

/** What a place in a file is called, such as "Page 12" or "Part 3". */
export function placeName(file: Paged, n: number): string {
  const page = pageOf(file, n);
  if (page !== null) return `Page ${page}`;
  // Those before number 1 have numbers of their own, which nobody has told.
  return file.has_pages ? `Before page 1, sheet ${n + 1}` : `Part ${n + 1}`;
}

/** Where to cite what begins here, or null if it can only be cited as a whole. */
export function locatorAt(
  file: Paged & Pick<SourceFile, "kind">,
  {
    n,
    last = n,
    ms,
    ends = null,
  }: { n: number; last?: number; ms: number | null; ends?: number | null },
): Locator | null {
  if (file.kind !== "text") {
    if (ms === null) return null;
    const range = rangeOver(ms, ends);
    return { type: "time", value: range === null ? timeWords(ms) : rangeWords(range) };
  }
  const [first, end] = [pageOf(file, n), pageOf(file, last)];
  if (first === null) return null;
  return { type: "page", value: end === null || end === first ? `${first}` : `${first}–${end}` };
}

/** In a sentence, such as "page 12" or "12:34". Empty for the whole. */
export const locatorWords = (locator: Locator | null) =>
  locator === null
    ? ""
    : locator.type === "page"
      ? `${/[-–,]/.test(locator.value) ? "pages" : "page"} ${locator.value}`
      : locator.value;

export const kindWords: Record<FileKind, string> = {
  ...{ text: "Text", recording: "Recording", transcript: "Transcript" },
};

export const sizeWords = ({ kind, has_pages, parts }: SourceFile): string =>
  kind === "transcript" ? counted(parts, "line") : counted(parts, has_pages ? "page" : "part");

/** Whether more of it comes by itself. */
export const isAtWork = ({ is_ready, waiting, error }: SourceFile) =>
  error === null && (!is_ready || waiting > 0);
