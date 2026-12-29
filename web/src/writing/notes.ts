/** The most that the server takes. */
export const HEADING_NOTE_LENGTH = 5000;
export const MARK_NOTE_LENGTH = 2000;

/** As much of it as is allowed, without NUL and halves of a character, which cannot be stored. */
export function noteOf(words: string, limit: number): string {
  const clean = words.replaceAll(/[\p{Surrogate}\0]/gu, "");
  // The server counts characters, of which some are two here.
  return clean.length > limit ? Array.from(clean).slice(0, limit).join("") : clean;
}

/**
 * Stands for a note that there was, in what comes from the clipboard. No note can be this, and it
 * is never in a text.
 */
export const NOTED = "\0";
