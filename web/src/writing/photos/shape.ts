/**
 * What the place of a photo may hold: exactly what server/clcbook/writing/document.py accepts. No
 * editor here, as the outline does not load it.
 */

import { isId } from "../ids";
import { areWords, type NewWords } from "../suggestions/shape";
import { has } from "../values";

/** The name of the node. */
export const PHOTO = "photo";

export type PhotoSize = "text" | "half" | "page";
export type Caption = readonly NewWords[];

export interface PhotoAttrs {
  /** Of the place. The same photo may stand in many. */
  id: string;
  photo_id: number;
  size: PhotoSize;
  /** Null for the one that the library has at the time, and an empty list for none. */
  caption: Caption | null;
}

/** As it is said of a photo in a sentence. */
export const sizes: Readonly<Record<PhotoSize, string>> = {
  text: "as wide as the text",
  half: "half as wide as the text",
  page: "on a page of its own",
};

export const CAPTION_LENGTH = 2_000;

/** Each by itself, as the editor asks for them. */
export const isRight: Readonly<Record<keyof PhotoAttrs, (value: unknown) => boolean>> = {
  id: isId,
  photo_id: (value) => Number.isSafeInteger(value) && Number(value) > 0,
  size: (value) => typeof value === "string" && Object.hasOwn(sizes, value),
  caption: (value) => value === null || areWords(value, CAPTION_LENGTH),
};

export const isPhoto = (value: unknown): value is PhotoAttrs =>
  has(value, "id", "photo_id", "size", "caption") &&
  isRight.id(value.id) &&
  isRight.photo_id(value.photo_id) &&
  isRight.size(value.size) &&
  isRight.caption(value.caption);

// --- in words

export interface CaptionRun {
  text: string;
  bold: boolean;
  italic: boolean;
}

/** What looks the same is one, however it is divided. */
export function captionRuns(caption: Caption): CaptionRun[] {
  const runs: CaptionRun[] = [];
  for (const { text, marks = [] } of caption) {
    const has = (look: string) => marks.some(({ type }) => type === look);
    const run = { text, bold: has("bold"), italic: has("italic") };
    const last = runs.at(-1);
    if (last?.bold === run.bold && last.italic === run.italic) last.text += text;
    else runs.push(run);
  }
  return runs;
}

/** For whatever takes only plain words, so that nobody takes the place for an empty one. */
export function photoWords(attrs: unknown): string {
  const caption = isPhoto(attrs) ? (attrs.caption ?? []) : [];
  const words = caption.map(({ text }) => text).join("");
  return words === "" ? "[Photo]" : `[Photo: ${words}]`;
}

// --- in HTML

/** For this page and any other program, which gets the caption that stands in it. */
export const PHOTO_TAG = "figure[data-photo]";

/** Any page can put anything on the clipboard. */
export function photoIn(element: Element): PhotoAttrs | false {
  try {
    const given = JSON.parse(element.getAttribute("data-photo") ?? "") as unknown;
    return isPhoto(given) ? given : false;
  } catch {
    return false; // and its caption is only words
  }
}

const escaped = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** The same as the editor makes of it: see node.ts. */
export function photoHtml(attrs: PhotoAttrs): string {
  const words = captionRuns(attrs.caption ?? []).map(({ text, bold, italic }) => {
    const own = italic ? `<em>${escaped(text)}</em>` : escaped(text);
    return bold ? `<strong>${own}</strong>` : own;
  });
  const said = words.join("") || "Photo";
  return `<figure data-photo="${escaped(JSON.stringify(attrs))}"><figcaption>${said}</figcaption></figure>`;
}

// --- in print

/** As server/clcbook/exports/photos.py has them: inches on the page, and pixels for each. */
const [WIDE, HIGH, PER_INCH] = [5.5, 9, 300];

/** Whether it has too few pixels to be sharp where it is printed. */
export function isSmall(size: PhotoSize, width: number | null, height: number | null): boolean {
  if (!width || !height) return false;
  const widest = size === "half" ? WIDE / 2 : WIDE;
  const highest = size === "page" ? HIGH : (HIGH * 2) / 3;
  return width < Math.floor(Math.min(widest, (highest * width) / height) * PER_INCH);
}
