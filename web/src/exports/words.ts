/** What the Export screen says, in words. */

import type { News } from "../writing/desks";
import {
  everyPiece,
  findHeading,
  findPiece,
  flat,
  isPart,
  numbered,
  titled,
} from "../writing/tree";
import type { OutlineData } from "../writing/types";
import type { Unsaved } from "../writing/unsaved";
import { count, counted } from "../writing/words";
import type { Check, CheckPlace, Kind, Names, Pdf, Scope } from "./types";

const looks: Record<string, { name: string; about: string }> = {
  open: { name: "Plain and open", about: "Wide spaces, and chapter titles in the middle" },
  old_style: { name: "Old style", about: "Letters like those of old books, and a small ornament" },
  modern: { name: "Clean and modern", about: "Plain headings, set to the left" },
};
export const lookName = (look: string) => looks[look]?.name ?? look;
export const lookAbout = (look: string) => looks[look]?.about ?? "";

/** "6x9" */
export const sizeName = (size: string) => `${size.replace("x", " × ")} inches`;

export function sizeOf(bytes: number): string {
  const megabytes = bytes / 1_000_000;
  if (megabytes < 1) return `${count(Math.max(1, Math.round(bytes / 1000)))} KB`;
  const isLarge = megabytes >= 999.95; // which would be printed as 1,000 MB
  const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
  return isLarge ? `${number.format(megabytes / 1000)} GB` : `${number.format(megabytes)} MB`;
}

/** The first three, and how many more there are. */
export function listed(names: readonly string[]): string {
  const more = names.length - 3;
  const shown = more > 0 ? [...names.slice(0, 3), `${count(more)} more`] : names;
  return new Intl.ListFormat("en-US").format(shown);
}

const kinds: Record<Pdf["layout"], string> = {
  ...{ draft: "PDF", reading: "PDF", word: "Word file", everything: "file of everything" },
};
const formats: Record<Pdf["layout"], string> = {
  ...{ draft: "Editing draft (PDF)", reading: "Reading copy (PDF)" },
  ...{ word: "Word file", everything: "Zip file" },
};
export const kindName = (kind: Pdf["layout"]) => kinds[kind];
/** Beside what is in it, which says "Everything" already. */
export const formatName = (kind: Pdf["layout"], names: Names | null = null) =>
  `${formats[kind]}${names === null ? "" : ` with ${names} names`}`;

export function contentsOf({
  layout,
  pieces,
  only,
  without_photos,
}: Pick<Pdf, "layout" | "pieces" | "only" | "without_photos">): string {
  if (layout === "everything")
    return without_photos === true ? "Everything, without the photos" : "Everything";
  if (only !== null)
    return {
      ...{ index: "The index", bibliography: "The bibliography" },
      photos: "The photo list",
    }[only];
  return pieces === null ? "The whole book" : listed(pieces.map(({ title }) => titled(title)));
}

/** What to know about a file that was made. */
export function noticeOf(notice: string): string {
  const [code = "", number] = notice.split(":");
  if (code === "check_pages")
    return "Look over the page numbers in the contents before you rely on them.";
  if (code === "check_index")
    return "Look over the page numbers in the index before you rely on them.";
  if (code === "photo_unread")
    return Number(number) === 1
      ? "1 photo could not be read. A box with its caption is in its place."
      : `${count(Number(number))} photos could not be read. A box with the caption is in the place of each.`;
  if (code === "file_missing")
    return Number(number) === 1
      ? "1 file is missing from it, because the server could not find or read it. “Read me” in the zip file says which one. It may still be in the backups."
      : `${count(Number(number))} files are missing from it, because the server could not find or read them. “Read me” in the zip file says which ones. They may still be in the backups.`;
  if (code === "file_damaged")
    return Number(number) === 1
      ? "1 file in it is damaged: it is no longer the same as when it was sent. “Read me” in the zip file says which one. It may still be whole in the backups."
      : `${count(Number(number))} files in it are damaged: they are no longer the same as when they were sent. “Read me” in the zip file says which ones. They may still be whole in the backups.`;
  return "Look it over before you rely on it.";
}

// --- the checks

export interface CheckLine {
  key: string;
  words: string;
  /** Those that are missing, to be shown after the words. */
  characters: string[];
  count: number;
  /** `about` says which of two kinds it is, where a line has both. */
  places: (CheckPlace & { about: string | null })[];
}

const wordsFor: Record<string, (count: number) => string> = {
  source_needed: (n) =>
    n === 1
      ? "1 place where a source is needed. It prints as [source needed]."
      : `${count(n)} places where a source is needed. They print as [source needed].`,
  source_removed: (n) =>
    n === 1
      ? "1 place cites a source that was removed from your list. It still prints."
      : `${count(n)} places cite a source that was removed from your list. They still print.`,
  source_missing: (n) =>
    n === 1
      ? "1 place cites a source that is not there. It prints as [source missing]."
      : `${count(n)} places cite a source that is not there. They print as [source missing].`,
  subject_removed: (n) =>
    n === 1
      ? "1 tag is for a person, place, or thing that was removed. The index leaves it out."
      : `${count(n)} tags are for people, places, or things that were removed. The index leaves them out.`,
  subject_missing: (n) =>
    n === 1
      ? "1 tag is for a person, place, or thing that is not there. The index leaves it out."
      : `${count(n)} tags are for people, places, or things that are not there. The index leaves them out.`,
  unsure_note: (n) => `${counted(n, "footnote")} you are not sure of`,
  nothing_written: (n) =>
    n === 1
      ? "1 chapter or page with nothing written in it"
      : `${count(n)} chapters or pages with nothing written in them`,
  name_untagged: (n) =>
    n === 1
      ? "1 real name has no tag, so it prints as it is. Tag it in Find mentions, or say there that it is somebody else."
      : `${count(n)} real names have no tag, so they print as they are. Tag them in Find mentions, or say there that they are somebody else.`,
  name_out_of_reach: (n) =>
    n === 1
      ? "1 real name is where no tag can be: in a title, a subheading, or beside a source. It prints as it is, so change it yourself."
      : `${count(n)} real names are where no tag can be: in a title, a subheading, or beside a source. They print as they are, so change them yourself.`,
  stand_in_missing: (n) =>
    n === 1
      ? "1 place has another name of someone, and nothing stands in for it. It prints as it is."
      : `${count(n)} places have another name of someone, and nothing stands in for it. They print as they are.`,
  source_names_person: (n) =>
    n === 1
      ? "1 source names someone who has a published name. It prints as it is, so that readers can find it."
      : `${count(n)} sources name someone who has a published name. They print as they are, so that readers can find them.`,
  relative_unchanged: (n) =>
    n === 1
      ? "1 relative of someone with a published name still has the same last name. Readers could tell who is meant."
      : `${count(n)} relatives of people with a published name still have the same last name. Readers could tell who is meant.`,
  stand_in_taken: (n) =>
    n === 1
      ? "1 published name is also what someone else in your list is called"
      : `${count(n)} published names are also what someone else in your list is called`,
  photo_removed: (n) =>
    n === 1
      ? "1 photo was removed from Photos. It is left out."
      : `${count(n)} photos were removed from Photos. They are left out.`,
  photo_faulty: (n) =>
    n === 1
      ? "1 photo cannot be read. A box with its caption prints in its place."
      : `${count(n)} photos cannot be read. A box with the caption prints in the place of each.`,
  photo_no_caption: (n) =>
    n === 1 ? "1 photo has no caption" : `${count(n)} photos have no caption`,
  photo_small: (n) =>
    n === 1
      ? "1 photo is too small to print well at its size. Make it smaller in the text, or use a sharper one."
      : `${count(n)} photos are too small to print well at their size. Make them smaller in the text, or use sharper ones.`,
  photo_names_person: (n) =>
    n === 1
      ? "1 photo has the real name of someone with a published name, in its caption or credit. It prints as it is, so change it yourself."
      : `${count(n)} photos have the real name of someone with a published name, in the caption or credit. They print as they are, so change them yourself.`,
  no_title: () => "The book has no title yet",
};

function missing(characters: string[]): string {
  if (characters.length === 1)
    return "1 character that this look does not have. It would print as an empty box. Another look may have it.";
  return `${count(characters.length)} characters that this look does not have. Each would print as an empty box. Another look may have them.`;
}

const MOST_NAMES = 3;

/** Names the records whose entries in the index look the same. */
function sameName(places: readonly CheckPlace[], kind: Kind): string {
  const each = new Map<string, string>();
  for (const { title } of places) {
    const alike = title.toLowerCase().trim().replace(/\s+/g, " ");
    if (!each.has(alike)) each.set(alike, `“${title.trim()}”`);
  }
  const names = [...each.values()];
  const more = names.length - MOST_NAMES;
  const said = [...names.slice(0, MOST_NAMES), ...(more > 0 ? [`${count(more)} more`] : [])];
  const which =
    said.length < 2 ? said.join("") : `${said.slice(0, -1).join("; ")} and ${said.at(-1) ?? ""}`;
  return kind === "word"
    ? `More than one person, place, or thing in the index has the same name: ${which}. Word makes one entry of them.`
    : `More than one person, place, or thing in the index has the same name: ${which}. Nobody can tell their entries apart.`;
}

/** Those whose name another has too, letter for letter. Only of these does Word make one entry. */
function equalNames(places: readonly CheckPlace[]): CheckPlace[] {
  return places.filter(({ title }, at) =>
    places.some((other, index) => index !== at && other.title === title),
  );
}

/** What is not said of a file. Word takes a character that its font does not have from another font.
 * The editing draft has no pictures, and whether one is sharp enough is reckoned for the pages of
 * the reading copy. */
const notSaid: Record<Kind, readonly string[]> = {
  ...{ draft: ["photo_faulty", "photo_small"], reading: [] },
  word: ["missing_characters", "photo_small"],
};

/** The reading copy says nothing where a source is needed. */
const leftOut = (n: number) =>
  n === 1
    ? "1 place where a source is needed. A reading copy does not show it."
    : `${count(n)} places where a source is needed. A reading copy does not show them.`;

/** One line for each check, in the server's order. The two kinds of marks share one. */
export function checkLines(all: readonly Check[], kind: Kind = "draft"): CheckLine[] {
  const checks = all.filter(({ code }) => !notSaid[kind].includes(code));
  const back = checks.find(({ code }) => code === "come_back");
  const edit = checks.find(({ code }) => code === "re_edit");
  const lines: CheckLine[] = [];
  if (back !== undefined || edit !== undefined) {
    const [first, second] = [back?.count ?? 0, edit?.count ?? 0];
    const both = first > 0 && second > 0;
    const named = (check: Check | undefined, about: string) =>
      (check?.places ?? []).map((place) => ({
        ...{ ...place, about: both ? about : null },
        excerpt: excerptOf(place.excerpt, "marks"),
      }));
    lines.push({
      ...{ key: "marks", characters: [], count: first + second },
      words: both
        ? `${counted(first, "place")} to come back to and ${count(second)} to re-edit`
        : first > 0
          ? `${counted(first, "place")} to come back to`
          : `${counted(second, "place")} to re-edit`,
      places: [...named(back, "To come back to"), ...named(edit, "To re-edit")],
    });
  }
  for (const check of checks) {
    const { code } = check;
    if (code === "come_back" || code === "re_edit") continue;
    const places =
      code === "same_name" && kind === "word" ? equalNames(check.places) : check.places;
    const all = places === check.places ? check.count : places.length;
    if (all === 0) continue;
    const characters =
      code === "missing_characters"
        ? [...new Set(places.flatMap(({ excerpt }) => excerpt.split(" ").filter(Boolean)))]
        : [];
    lines.push({
      ...{ key: code, characters, count: all },
      words:
        characters.length > 0
          ? missing(characters)
          : code === "same_name"
            ? sameName(places, kind)
            : code === "source_needed" && kind === "reading"
              ? leftOut(all)
              : (wordsFor[code]?.(all) ?? `${counted(all, "place")} to look at`),
      places: places.map((place) => ({
        ...{ ...place, about: null },
        excerpt: excerptOf(place.excerpt, code),
      })),
    });
  }
  return lines;
}

/** The server cuts words off at this many characters, also in the middle of one. */
const EXCERPT_LENGTH = 80;

/** Their excerpt is the words before the place, so its beginning is cut off. */
const wordsBefore = new Set(["source_needed", "source_missing"]);

/** With three dots where it was cut. */
export function excerptOf(excerpt: string, code: string): string {
  const words = excerpt.trim();
  if (Array.from(excerpt).length < EXCERPT_LENGTH) return words;
  return wordsBefore.has(code)
    ? `…${words.replace(/^\S+\s+/, "")}`
    : `${words.replace(/\s+\S+$/, "")}…`;
}

/** "1. A rented hall, Finding a home" */
export function placeName(outline: OutlineData | null, place: CheckPlace): string {
  const { piece_id, heading_id, source_id, subject_id, title } = place;
  if (piece_id === null)
    return source_id === null && subject_id === null ? "The title page" : titled(title);
  const entry = outline === null ? undefined : findPiece(outline, piece_id)?.entry;
  const name = entry === undefined || isPart(entry) ? titled(title) : numbered(entry);
  if (heading_id === null || outline === null) return name;
  const heading = findHeading(outline, { piece_id, heading_id });
  return heading === undefined ? name : `${name}, ${titled(heading.title)}`;
}

// --- what is not saved

/** Names what this window or this browser has and the server does not, of what would be in the file. */
export function unsavedIn(
  drafts: Unsaved,
  { waiting, offers }: News,
  outline: OutlineData | null,
  scope: Scope | "everything",
): string[] {
  const isWhole = scope === null || scope === "everything";
  const inBook = (outline === null ? [] : everyPiece(outline)).filter(({ entry, shelf }) =>
    isWhole
      ? scope === "everything" || (shelf !== "loose" && shelf !== "aside")
      : scope.includes(entry.id),
  );
  const isIn = (id: number) => outline === null || inBook.some(({ entry }) => entry.id === id);
  // The others are with the earlier versions, and the person was told.
  const lost = offers.filter(({ version }) => version === null);
  const texts = [...waiting, ...lost].filter(({ piece }) => isIn(piece));
  const parts = !isWhole || outline === null ? [] : outline.body.filter(isPart);
  const titles = [...parts, ...inBook.flatMap(({ entry }) => [entry, ...flat(entry)])].filter(
    ({ id }) => drafts.titles.has(`${id}`),
  );
  return [
    ...new Set([
      ...texts.map(({ title }) => `“${titled(title)}”`),
      ...titles.map(({ title }) => `the title of “${titled(title)}”`),
      ...(drafts.onTheirWay > 0 || drafts.typing ? ["the outline"] : []),
    ]),
  ];
}
