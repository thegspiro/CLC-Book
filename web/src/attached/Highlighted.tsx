import type { Match } from "./types";

/** The words of one part, with those that were looked for in it marked. */
export function Highlighted({ words, matches }: { words: string; matches: readonly Match[] }) {
  if (matches.length === 0) return words;
  const pieces = [];
  let at = 0;
  for (const { start, end } of matches) {
    // The words may have been corrected since they were looked for.
    if (start < at || end > words.length) continue;
    pieces.push(words.slice(at, start), <mark key={start}>{words.slice(start, end)}</mark>);
    at = end;
  }
  return [...pieces, words.slice(at)];
}
