/** What a source is needed for. The same as in server/clcbook/writing/document.py, needed(). */

import type { Node } from "@tiptap/pm/model";

const LENGTH = 80;
// Where a sentence may end: the word before it, the sign, and the space after it.
const SENTENCE_END = /([\p{L}\p{N}_]*)([.!?…])["'’”)\]]*\s+(?=\S)/gu;

/** The end of the last sentence. Rather too much of it than too little. */
function lastSentence(all: string): string {
  const words = all.trim();
  let start = 0;
  for (const { 0: found, 1: word = "", 2: sign, index } of words.matchAll(SENTENCE_END)) {
    const end = index + found.length;
    // Not after "Dr." or "St.", or where it goes on as in "ca. 1900".
    const isShort = sign === "." && word.length <= 3 && /^\p{Lu}/u.test(word);
    if (!isShort && !/^[\p{Ll}\p{Nd}]/u.test(words.slice(end))) start = end;
  }
  return words.slice(start).slice(-LENGTH).trim();
}

const plain = (line: Node, to: number) =>
  line.textBetween(0, to, "", ({ type }) => (type.name === "hardBreak" ? " " : ""));

/** The sentence before a place in the text, or where nothing is before it, the words after it. */
export function claimAt(doc: Node, pos: number): string {
  const { parent, parentOffset } = doc.resolve(pos);
  return (
    lastSentence(plain(parent, parentOffset)) ||
    plain(parent, parent.content.size).trim().slice(0, LENGTH)
  );
}
