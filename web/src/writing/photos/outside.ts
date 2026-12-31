/**
 * Pictures of other pages and programs. None is put into the text: a photo is in the library
 * first, where it is kept whole. So that nobody waits for one, it is said.
 */

/** A smaller one is an emoji, or something that only counts visits. */
const SMALLEST = 48;

const IMAGE = /<img\b[^>]*>/gi;
const isSmall = (tag: string) => {
  const size = /\s(?:width|height)\s*=\s*["']?(\d+)/i.exec(tag)?.[1];
  return size !== undefined && Number(size) < SMALLEST;
};

/** Whether there is one in what was copied, that a person would miss. */
export const hasPictures = (html: string) =>
  [...html.matchAll(IMAGE)].some(([tag]) => /\ssrc\s*=/i.test(tag) && !isSmall(tag));

/** Whether a picture was copied by itself, as a program for photos or for screenshots does it. */
export function onlyPictures(data: DataTransfer | null): boolean {
  if (data === null || data.getData("text/html") !== "" || data.getData("text/plain") !== "")
    return false;
  return [...data.files].some(({ type }) => type.startsWith("image/"));
}

/** To whoever shows the page: see Editor.tsx. */
export const tellOfPictures = (dom: Element) =>
  dom.dispatchEvent(new CustomEvent("notesmissing", { bubbles: true, detail: "pictures" }));
