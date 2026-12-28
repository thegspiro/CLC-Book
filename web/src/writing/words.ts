/** Counts and names in words, and the count of words. */

import { titled, type Row } from "./tree";

const number = new Intl.NumberFormat("en-US");
export const count = (n: number) => number.format(n);
export const counted = (n: number, one: string, many = `${one}s`) =>
  `${count(n)} ${n === 1 ? one : many}`;

export const statuses = {
  not_started: "Not started",
  drafting: "Drafting",
  ready: "Ready for review",
  done: "Done",
} as const;

/** What a row is, for those who cannot see how far in it stands. */
export const kindOf = (row: Row) =>
  row.type !== "piece" ? row.type : row.shelf === "body" ? "chapter" : "page";

export const nameOfRow = (row: Row) => titled(row.title);

const DAY = 86_400_000;

export function daysLeft(removedAt: string, now = Date.now()): string {
  const days = Math.ceil((new Date(removedAt).getTime() - now) / DAY);
  return days < 1 ? "Less than a day left" : `${counted(days, "day")} left`;
}

// The same rule as in server/clcbook/writing/document.py, which says it in words.
const BETWEEN = /[\p{White_Space}\u2014]+|(?<!\p{Nd})\u2013|\u2013(?!\p{Nd})/u;
const COUNTS = /[\p{L}\p{N}]/u;

/** How many words there are in one paragraph or heading. */
export function wordsIn(text: string): number {
  let found = 0;
  for (const piece of text.split(BETWEEN)) if (COUNTS.test(piece)) found += 1;
  return found;
}
