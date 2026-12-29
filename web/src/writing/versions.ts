/** The earlier versions of a text as they are listed: by the reader's own days and hours. */

import { titled } from "./tree";
import type { Version } from "./types";

export type VersionRow =
  | { is: "version"; version: Version; time: string }
  /** The others of an hour, by the moment in which it began. */
  | { is: "more"; hour: string; count: number; span: string; isOpen: boolean };

export interface Day {
  key: string;
  /** "Today, December 28", or "Tuesday, December 22". */
  label: string;
  rows: VersionRow[];
}

const LOCALE = "en-US";
const clock = { hour: "numeric", minute: "2-digit" } as const;
const day = { month: "long", day: "numeric" } as const;

const dayOf = (date: Date, more = 0) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + more);
/** Whether the clocks are changed on that day, so that an hour can come twice. */
const isChanged = (date: Date) =>
  dayOf(date).getTimezoneOffset() !== dayOf(date, 1).getTimezoneOffset();
const nameOf = (date: Date, now: number) => {
  const time = dayOf(date).getTime();
  if (time === dayOf(new Date(now)).getTime()) return "today";
  return time === dayOf(new Date(now), -1).getTime() ? "yesterday" : null;
};
const yearOf = (date: Date, now: number) =>
  date.getFullYear() === new Date(now).getFullYear() ? {} : ({ year: "numeric" } as const);

const zoneOf = (date: Date) => (isChanged(date) ? ({ timeZoneName: "short" } as const) : {});

/** For a heading or a sentence: "today, 2:05 PM", or "Tuesday, December 22, 2:05 PM". */
export function whenLabel(created_at: string, now: number): string {
  const date = new Date(created_at);
  const time = new Intl.DateTimeFormat(LOCALE, { ...clock, ...zoneOf(date) }).format(date);
  const name = nameOf(date, now);
  if (name !== null) return `${name}, ${time}`;
  const options = { weekday: "long", ...day, ...yearOf(date, now) } as const;
  return `${new Intl.DateTimeFormat(LOCALE, options).format(date)}, ${time}`;
}

/** Why it was kept. */
export function whyOf({ reason, device }: Version): string {
  if (reason === "unsent") return device === null ? "Unsent words" : `Unsent words from ${device}`;
  return {
    writing: "Kept while writing",
    outline: "Before the outline changed",
    restore: "Before a restore",
    named: "Kept by hand",
  }[reason];
}

/** One of many that were kept while someone wrote on. */
const isPlain = ({ reason, name, from_title }: Version) =>
  reason === "writing" && name === null && from_title === null;

/**
 * Of each hour of writing only the last version is shown, and a row for the others. `open` are the
 * hours whose others are shown too. One that is `chosen` is never hidden.
 */
export function daysOf(
  versions: readonly Version[],
  now: number,
  open: ReadonlySet<string>,
  chosen: ReadonlySet<number>,
): Day[] {
  // Made once, as they cost more than all the rest.
  const time = new Intl.DateTimeFormat(LOCALE, clock);
  const timeInZone = new Intl.DateTimeFormat(LOCALE, { ...clock, timeZoneName: "short" });
  const hourOnly = new Intl.DateTimeFormat(LOCALE, { hour: "numeric" });
  const hourInZone = new Intl.DateTimeFormat(LOCALE, { hour: "numeric", timeZoneName: "short" });

  const all = versions.map((version) => {
    const date = new Date(version.created_at);
    // By the moment, since at the end of summer one hour comes twice.
    const start = date.getTime() - (date.getTime() % 60_000) - date.getMinutes() * 60_000;
    return { version, date, start, hour: `${start}` };
  });
  /** The writing of each hour, the last first. */
  const plain = new Map<string, Version[]>();
  for (const { version, hour } of all)
    if (isPlain(version)) plain.set(hour, [...(plain.get(hour) ?? []), version]);
  const days: Day[] = [];
  for (const { version, date, start, hour } of all) {
    const key = `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
    const hasZone = isChanged(date);
    let last = days.at(-1);
    if (last?.key !== key) {
      const name = nameOf(date, now);
      const words = new Intl.DateTimeFormat(LOCALE, {
        ...(name === null ? { weekday: "long" } : {}),
        ...{ ...day, ...yearOf(date, now) },
      }).format(date);
      const label = name === null ? words : `${name === "today" ? "Today" : "Yesterday"}, ${words}`;
      last = { key, label, rows: [] };
      days.push(last);
    }
    const row = {
      is: "version",
      version,
      time: (hasZone ? timeInZone : time).format(date),
    } as const;
    const group = isPlain(version) ? (plain.get(hour) ?? []) : [];
    const isOpen = open.has(hour) || group.slice(1).some(({ id }) => chosen.has(id));
    if (group[0] === version) {
      last.rows.push(row);
      const name = (at: number) => (hasZone ? hourInZone : hourOnly).format(at);
      const span = `between ${name(start)} and ${name(start + 3_600_000)}`;
      if (group.length > 1)
        last.rows.push({ is: "more", hour, count: group.length - 1, span, isOpen });
    } else if (group.length === 0 || isOpen) last.rows.push(row);
  }
  return days;
}

/** For one that belongs to a piece which is a part of this one now. */
export const fromOf = ({ from_title }: Version) =>
  `Of “${titled(from_title ?? "")}”, which is part of this now`;

/** The address of a version, or of what changed between it and another one, or the text now. */
export function versionsPath(piece: number, version?: number, other?: number | "now"): string {
  const asked = new URLSearchParams();
  if (version !== undefined) asked.set("version", `${version}`);
  if (other !== undefined) asked.set("with", `${other}`);
  return `/write/${piece}/versions${asked.size > 0 ? `?${asked}` : ""}`;
}
