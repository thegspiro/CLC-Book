// Where a space belongs between two parts of a note. The server has the same rule for notes that
// need no formatter, in clcbook/writing/document.py, and spaces.json is a test of both.

const NO_SPACE_BEFORE = /^(?:[\s,.;:!?)\]’”—–]|'(?:s|d|m|ll|re|ve|t)?(?![\p{L}\p{N}]))/iu;
const NO_SPACE_AFTER = /(?:[\s([“‘—–]|(?:^|[\s([“‘—–])["']+)$/;

/** `isQuoteOpen`: whether a straight quotation mark that begins `after` closes one. */
export function needsSpace(before: string, after: string, isQuoteOpen: boolean): boolean {
  if (before === "" || after === "") return false;
  if (NO_SPACE_BEFORE.test(after) || NO_SPACE_AFTER.test(before)) return false;
  return !(after.startsWith('"') && isQuoteOpen);
}

/** Whether what comes after these words is inside straight quotation marks. */
export function leavesQuoteOpen(words: string): boolean {
  return words.split('"').length % 2 === 0;
}
