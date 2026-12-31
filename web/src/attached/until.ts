/** Stops a player at a time. */

/** So long after it, it was not reached by playing, but by moving about. */
const JUST_MS = 1_500;

/** Whether what is heard has just come to its end, or has been left for another place. */
export function isOver(second: number, until: number): "over" | "elsewhere" | null {
  if (second < until) return null;
  return (second - until) * 1000 <= JUST_MS ? "over" : "elsewhere";
}
