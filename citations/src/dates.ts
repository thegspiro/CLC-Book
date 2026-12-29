import type { CslDate } from "./types.ts";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
// "Fall" is not among them: a date is printed as "Autumn", so "Fall 1987" is kept as typed.
const SEASONS = ["Spring", "Summer", "Autumn", "Winter"];

const CIRCA = /^(?:about|around|circa|ca?\.) */i;

/** What one side of a range says. "June 3" says no year; the other side may. */
interface Side {
  year?: number;
  month?: number;
  day?: number;
}

function monthNumber(word: string): number | undefined {
  const short = word
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^sept$/, "sep");
  if (short.length < 3) return undefined;
  const at = MONTHS.findIndex((month) => {
    const name = month.toLowerCase();
    return short === name || short === name.slice(0, 3);
  });
  return at < 0 ? undefined : at + 1;
}

function exists(year: number, month = 1, day = 1): boolean {
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= (days[month - 1] ?? 0);
}

function readSide(words: string): Side | null {
  const iso = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(words);
  // 1998-99 is a range.
  if (iso && Number(iso[2]) <= 12) {
    const side = { year: Number(iso[1]), month: Number(iso[2]) };
    return iso[3] === undefined ? side : { ...side, day: Number(iso[3]) };
  }
  const american = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(words);
  if (american) {
    return { year: Number(american[3]), month: Number(american[1]), day: Number(american[2]) };
  }
  if (/^\d{3,4}$/.test(words)) return { year: Number(words) };

  // June | June 14 | 14 June | 14, each with a year after it or without one.
  const named =
    /^(?:(\d{1,2})(?:st|nd|rd|th)? ?)?(?:([a-z]+\.?)(?: (\d{1,2})(?:st|nd|rd|th)?)?)?(?:(?:^|,| ) ?(\d{3,4}))?$/i.exec(
      words,
    );
  if (!named || (named[1] !== undefined && named[3] !== undefined)) return null;
  const side: Side = {};
  const day = named[1] ?? named[3];
  if (day !== undefined) side.day = Number(day);
  if (named[2] !== undefined) {
    const month = monthNumber(named[2]);
    if (month === undefined) return null;
    side.month = month;
  }
  if (named[4] !== undefined) side.year = Number(named[4]);
  return side;
}

function parts(side: Side): number[] | null {
  const { year, month, day } = side;
  if (year === undefined || !exists(year, month, day)) return null;
  if (month === undefined) return day === undefined ? [year] : null;
  return day === undefined ? [year, month] : [year, month, day];
}

function isBefore(a: number[], b: number[]): boolean {
  for (const [at, value] of a.entries()) {
    const other = b[at] ?? 0;
    if (value !== other) return value < other;
  }
  return false;
}

function readRange(words: string): number[][] | null {
  // 1998-99. With a hyphen, 1998-06 has been read as a month before this.
  const years = /^(\d\d)(\d\d) ?[-–/] ?(\d\d)$/.exec(words);
  if (years) {
    const [first, last] = [Number(`${years[1]}${years[2]}`), Number(`${years[1]}${years[3]}`)];
    return first < last ? [[first], [last]] : null;
  }
  const halves = words.split(/ ?[–—] ?| - |(?<=[a-z\d.])-(?=[a-z\d])|(?<=[a-z.]) ?\/ ?(?=[a-z])/i);
  if (halves.length !== 2) return null;
  const from = readSide(halves[0] ?? "");
  const to = readSide(halves[1] ?? "");
  if (!from || !to) return null;
  // "May–June 1998" and "June 3–5, 1998" say once what holds for both.
  if (from.year === undefined && to.year !== undefined) from.year = to.year;
  if (from.day !== undefined && to.day !== undefined) {
    if (to.month === undefined && from.month !== undefined) to.month = from.month;
    else if (from.month === undefined && to.month !== undefined) from.month = to.month;
  }
  const [first, last] = [parts(from), parts(to)];
  if (!first || !last || first.length !== last.length || !isBefore(first, last)) return null;
  return [first, last];
}

/** Reads a date as people write it. What is no date is kept as typed. Null when empty. */
export function parseDate(words: string): CslDate | null {
  const typed = words.trim().replace(/\s+/g, " ");
  if (typed === "") return null;
  const about = CIRCA.test(typed);
  const rest = typed.replace(CIRCA, "");
  const circa = about ? { circa: true } : {};

  const season = /^([a-z]+),? (\d{4})$/i.exec(rest);
  if (season) {
    const at = SEASONS.findIndex((name) => name.toLowerCase() === season[1]?.toLowerCase());
    const year = Number(season[2]);
    if (at >= 0 && exists(year)) return { "date-parts": [[year]], season: at + 1, ...circa };
  }
  const side = readSide(rest);
  const one = side && parts(side);
  if (one) return { "date-parts": [one], ...circa };
  const range = side ? null : readRange(rest);
  if (range) return { "date-parts": range, ...circa };
  return { literal: typed };
}

function oneDate([year, month, day]: number[], withYear = true): string {
  if (month === undefined) return String(year);
  const name = MONTHS[month - 1] ?? "";
  if (day === undefined) return withYear ? `${name} ${year}` : name;
  return withYear ? `${name} ${day}, ${year}` : `${name} ${day}`;
}

/**
 * A date with its two ends as exact as each other, as citeproc cannot print "May 1998–1999". What
 * is left of it is still true. Two ends that say the same are one date.
 */
export function levelled(parts: number[][]): number[][] {
  const [first, last] = parts.filter((part) => part.length > 0);
  if (!first || !last) return first ? [first] : [];
  const shared = Math.min(first.length, last.length);
  const [from, to] = [first.slice(0, shared), last.slice(0, shared)];
  return isBefore(from, to) ? [from, to] : [from];
}

/** A date as it is shown in a form. parseDate reads it back as the same date. */
export function dateWords(date: CslDate): string {
  if ("literal" in date) return date.literal;
  const [first, last] = levelled(date["date-parts"]);
  if (first === undefined) return "";
  let words: string;
  if (last !== undefined) {
    const sameYear = first[0] === last[0] && first.length > 1;
    const sameMonth = sameYear && first[1] === last[1] && first.length > 2 && last.length > 2;
    const from = oneDate(first, !sameYear);
    // Between two dates with spaces in them the dash has spaces too.
    const dash = first.length > 2 && !sameMonth ? " – " : "–";
    words = `${from}${dash}${sameMonth ? `${last[2]}, ${last[0]}` : oneDate(last)}`;
  } else {
    const season = date.season === undefined ? undefined : SEASONS[date.season - 1];
    words = season === undefined ? oneDate(first) : `${season} ${first[0]}`;
  }
  return date.circa === true ? `about ${words}` : words;
}
