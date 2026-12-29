/** Counts and names in words. */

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
