/** Fields whose words are kept somewhere else: what came back of them, and what is new. */

/**
 * What became of the words of a field. True: they are in the text. False: they are not, and will
 * not be, so the field goes back to those that are. "later": they are on their way, or have no way
 * now, so only the field has them, and nothing may take them out of it.
 */
export type Stored = boolean | "later";

/** So long after a field was left, all that was typed in it has come back to it. */
export const LEFT_MS = 300;

/** The text takes no halves of a character, and what holds only blanks is empty in some places. */
const plain = (words: string) => words.replaceAll(/[\p{Surrogate}\0]/gu, "").trim();

/**
 * What a field has sent and not seen again. Whatever else comes was not typed here: it was undone
 * in the text, or written on another device. Left in the field, the next key would bring the old
 * words back, over the newer ones.
 */
export function sentWords() {
  let sent: string[] = [];
  let isAhead = false;
  return {
    /** Someone has come to the field, or has left it with all that belongs in it. */
    clear: () => {
      sent = [];
      isAhead = false;
    },
    add: (words: string, stored: Stored) => {
      sent.push(plain(words));
      isAhead = stored === "later";
    },
    /** The field is ahead of what it is told, so nothing may be put into it. */
    isAhead: () => isAhead,
    /** Whether these are words of its own, which came back. Those from before them will not. */
    isOwn: (words: string): boolean => {
      const at = sent.indexOf(plain(words));
      if (at === -1) return false;
      sent.splice(0, at + 1);
      return true;
    },
  };
}
