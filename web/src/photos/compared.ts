/** What to say of a new file for a photo, next to the one that it has. */

import { count } from "../writing/words";
import type { Short } from "./types";

type Size = Pick<Short, "width" | "height">;

/** So much may one side differ for its length: a scan is seldom cut to the pixel. */
const ALIKE = 0.03;

export const pixels = ({ width, height }: Size) =>
  width === null || height === null ? null : `${count(width)} by ${count(height)} pixels`;

/** Why it may not be the better one, each in a sentence or two. */
export function compared(now: Size, next: Size): string[] {
  if (!now.width || !now.height || !next.width || !next.height) return [];
  const said = [];
  if (next.width * next.height < now.width * now.height)
    said.push(
      `The other file is smaller than the one that your photo has now: ${pixels(next) ?? ""}, and not ${pixels(now) ?? ""}. In print it would be less sharp.`,
    );
  const shape = (next.width * now.height) / (next.height * now.width);
  // One pixel more or less is much of a very small picture.
  const some = ALIKE + 1 / Math.min(now.width, now.height, next.width, next.height);
  if (Math.abs(Math.log(shape)) > some)
    said.push(
      "The other file has another shape. Look whether it is the same picture, and whether it is turned or a part of it is cut off.",
    );
  return said;
}
