/**
 * Where the words that a comment is about stand in the text of a part.
 *
 * The text counts as one long string. The server works out the same: clcbook/sharing/places.py.
 * Both are held to shared/reading/places.json.
 */

import type { Block, Run } from "../types";

/** Words of the text, where they stand in it, and what stands on each side of them. */
export interface About {
  words: string;
  before: string;
  after: string;
  place: number;
}

const WORDS_LENGTH = 1000;
const SIDE_LENGTH = 60;
// In characters: words that have fewer are short, and what has to agree on a side for it to hold.
const LONG = 20;
const HOLDS = 10;

// Written out, as \s is not the same here and on the server.
const SPACE = "[\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]";
const spaces = new RegExp(`${SPACE}+`, "g");
const spaceBefore = new RegExp(`^${SPACE}+`);
const spaceAfter = new RegExp(`${SPACE}+$`);

// --- the text

/** Each paragraph and heading is a line. A footnote is nothing, and so is what is not known. */
export function plain(blocks: readonly Block[]): string {
  return linesOf(blocks).join("\n");
}

function linesOf(blocks: readonly Block[]): string[] {
  return blocks.flatMap((block) => {
    switch (block.t) {
      case "p":
      case "h":
        return [block.runs.map(said).join("")];
      case "quote":
        return linesOf(block.blocks);
      case "list":
        return block.items.flatMap(linesOf);
      default:
        return [];
    }
  });
}

function said(run: Run): string {
  if (run.t === "text") return run.s;
  return run.t === "br" ? "\n" : "";
}

// --- where words stand

/**
 * Where the words stand now, or null if they are nowhere. Of all places that have them it is the
 * one with the most characters around it that agree, and of those the nearest to where they
 * stood.
 *
 * Short words are in many places, also inside other words. So they are only where one side holds:
 * where it agrees in ten characters, or in all it has if that is less. With nothing on either side
 * they have to be the whole text.
 *
 * If they are nowhere as they are, all runs of white space count as one space, in all of this.
 */
export function find(text: string, about: About): number | null {
  if (about.words === "") return null;
  const found = best(text, about, (at) => at);
  if (found !== null) return found;
  const { evened, places } = even(text);
  const { words, before, after, place } = about;
  const [w, b, a] = [words, before, after].map((one) => even(one).evened) as [
    string,
    string,
    string,
  ];
  const at = best(evened, { words: w, before: b, after: a, place }, (one) => places[one] ?? 0);
  return at === null ? null : (places[at] ?? null);
}

/** With one space for each run of white space, and where each unit of that stood. */
function even(text: string): { evened: string; places: number[] } {
  const places: number[] = [];
  let from = 0;
  const keep = (to: number) => {
    for (; from < to; from++) places.push(from);
  };
  for (const run of text.matchAll(spaces)) {
    keep(run.index + 1);
    from = run.index + run[0].length;
  }
  keep(text.length);
  return { evened: text.replace(spaces, " "), places };
}

function best(text: string, about: About, given: (at: number) => number): number | null {
  const { words, place } = about;
  const before = Array.from(about.before).reverse();
  const after = Array.from(about.after);
  const isShort = Array.from(words).length < LONG;
  if (isShort && before.length === 0 && after.length === 0) return text === words ? 0 : null;
  let found: number | null = null;
  let most = -1;
  for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) {
    const end = at + words.length;
    const there = text.slice(Math.max(at - about.before.length, 0), at);
    const agreeBefore = alike(before, Array.from(there).reverse());
    const agreeAfter = alike(after, Array.from(text.slice(end, end + about.after.length)));
    if (isShort && !holds(before, agreeBefore) && !holds(after, agreeAfter)) continue;
    const agrees = agreeBefore + agreeAfter;
    const isNearer = found === null || Math.abs(given(at) - place) < Math.abs(given(found) - place);
    if (agrees > most || (agrees === most && isNearer)) {
      found = at;
      most = agrees;
    }
  }
  return found;
}

const holds = (side: readonly string[], agree: number) =>
  side.length > 0 && agree >= Math.min(side.length, HOLDS);

/** How many characters they have in common before the first that differs. */
function alike(one: readonly string[], other: readonly string[]): number {
  const end = one.findIndex((character, index) => character !== other[index]);
  return end < 0 ? one.length : end;
}

/**
 * Where these words end if they begin at `place`, or null if they do not stand there. White space
 * can be another than in the words.
 */
export function extent(text: string, words: string, place: number): number | null {
  let at = place;
  let from = 0;
  const read = (word: string) => {
    if (!text.startsWith(word, at)) return false;
    at += word.length;
    return true;
  };
  for (const run of words.matchAll(spaces)) {
    if (!read(words.slice(from, run.index))) return null;
    const space = spaceBefore.exec(text.slice(at, at + WORDS_LENGTH));
    if (space === null) return null;
    at += space[0].length;
    from = run.index + run[0].length;
  }
  return read(words.slice(from)) ? at : null;
}

// --- what is selected

interface Piece {
  /** Words, or a line break. */
  node: Node;
  start: number;
  length: number;
}

/** Drawn in the text but not of it: the numbers of footnotes, and buttons. */
const ASIDE = "a, button";
const LINES = "p, h2, h3";
const FOOTNOTES = ".reader-notes *";

/** What the text is drawn with, in order. */
function piecesOf(root: Element): { pieces: Piece[]; text: string } {
  const pieces: Piece[] = [];
  let text = "";
  const lines = [...root.querySelectorAll(LINES)].filter((one) => !one.matches(FOOTNOTES));
  lines.forEach((line, index) => {
    if (index > 0) text += "\n";
    const nodes = document.createTreeWalker(
      line,
      NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
      (node) =>
        node instanceof Element && node.matches(ASIDE)
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    );
    while (nodes.nextNode()) {
      const node = nodes.currentNode;
      let words = "";
      if (node instanceof Text) words = node.data;
      else if (node.nodeName === "BR") words = "\n";
      if (words === "") continue;
      pieces.push({ node, start: text.length, length: words.length });
      text += words;
    }
  });
  return { pieces, text };
}

const isLow = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;
/** Whether a character of two units would be cut in two here. */
const isAmid = (text: string, at: number) =>
  at > 0 &&
  isLow(text.charCodeAt(at)) &&
  !isLow(text.charCodeAt(at - 1)) &&
  text.charCodeAt(at - 1) >= 0xd800;

/**
 * The words of the text in this range, cut to the text and without white space at their ends.
 * `text` is what `root` shows. Null if there are none.
 */
export function wordsIn(root: Element, range: Range, text: string): About | "too long" | null {
  if (range.collapsed || !range.intersectsNode(root)) return null;
  const drawn = piecesOf(root);
  if (drawn.text !== text) return null;
  let start: number | null = null;
  let end = 0;
  for (const { node, start: at, length } of drawn.pieces) {
    if (!range.intersectsNode(node)) continue;
    const from = node === range.startContainer ? range.startOffset : 0;
    const to = node === range.endContainer ? range.endOffset : length;
    if (from >= to) continue;
    start ??= at + from;
    end = at + to;
  }
  if (start === null) return null;
  if (isAmid(text, start)) start -= 1;
  if (isAmid(text, end)) end += 1;
  const cut = text.slice(start, end);
  const words = cut.replace(spaceBefore, "").replace(spaceAfter, "");
  if (words === "") return null;
  if (Array.from(words).length > WORDS_LENGTH) return "too long";
  const place = start + (spaceBefore.exec(cut)?.[0].length ?? 0);
  const last = place + words.length;
  let from = Math.max(place - SIDE_LENGTH, 0);
  if (isAmid(text, from)) from += 1;
  let to = Math.min(last + SIDE_LENGTH, text.length);
  if (isAmid(text, to)) to -= 1;
  return { words, before: text.slice(from, place), after: text.slice(last, to), place };
}
