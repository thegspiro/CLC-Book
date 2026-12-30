/**
 * The suggestions in a text: where they are, and what is different in each. Like the server, it
 * takes one only for live if the words that it is for stand there as they were, in one stretch.
 * Any other is stale: it is not shown or counted, and repair.ts takes it off.
 */

import { Mark } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { isNote, notesOf } from "../notes/numbers";
import type { NoteRun } from "../notes/words";
import { partsOf } from "../tags/reading";
import {
  isSuggestionAttrs,
  saysOf,
  SUGGESTION,
  suggestionIn,
  suggestionOn,
  wordsIn,
  type SuggestionAttrs,
} from "./shape";

const only = (key: keyof SuggestionAttrs) => ({
  isRequired: true,
  rendered: false,
  // Each by itself, as the editor asks for them.
  validate: (value: unknown) => {
    const right: SuggestionAttrs = { id: "a".repeat(12), by: "", was: "a", words: [] };
    if (!isSuggestionAttrs({ ...right, [key]: value }))
      throw new RangeError("That cannot be in a suggestion");
  },
});

/** On the words that it is for. What is typed beside them is not in it. */
export const suggestion = Mark.create({
  name: SUGGESTION,
  inclusive: false,
  keepOnSplit: false,
  addAttributes: () => ({
    id: only("id"),
    by: only("by"),
    was: only("was"),
    words: only("words"),
  }),
  parseHTML: () => [{ tag: "span[data-suggestion]", getAttrs: suggestionIn }],
  renderHTML: ({ mark }) => ["span", { "data-suggestion": JSON.stringify(mark.attrs) }, 0],
});

// --- one line of the text, or one part of a footnote

/** What stands in a line, one after another. */
interface Item {
  size: number;
  /** Null for a note or a stop, which is no word, and "" for a line break, which divides them. */
  text: string | null;
  bold: boolean;
  italic: boolean;
  own: SuggestionAttrs | null;
}

type Range = [from: number, to: number];

/** Places are counted from the start of the line. */
interface Live {
  attrs: SuggestionAttrs;
  /** All that it is on, with the notes beside its words that have it too. */
  on: Range;
  /** The words that go. More than one if notes stand between them. */
  going: Range[];
  /** Where the new words go: after those that go first, or else after what stands before them. */
  at: number;
  gone: NoteRun[];
  words: NoteRun[];
  /** The rest of the word, if the change is only in a part of one. */
  before: string;
  after: string;
}

export interface Look {
  live: Live[];
  /** What has a suggestion that is not live, or is not beside its words. */
  loose: Range[];
  /** Those that are on any words here. */
  ids: ReadonlySet<string>;
}

interface Letter {
  char: string;
  bold: boolean;
  italic: boolean;
  at: number;
}

function lettersOf(items: readonly { item: Item; at: number }[]): Letter[] {
  const all: Letter[] = [];
  for (const { item, at } of items) {
    let next = at;
    for (const char of item.text ?? "") {
      all.push({ char, bold: item.bold, italic: item.italic, at: next });
      next += char.length;
    }
  }
  return all;
}

const newLetters = ({ words }: SuggestionAttrs): Letter[] =>
  lettersOf(
    words.map(({ text, marks = [] }) => {
      const has = (style: string) => marks.some(({ type }) => type === style);
      const item = { size: 0, text, bold: has("bold"), italic: has("italic"), own: null };
      return { item, at: 0 };
    }),
  );

function runsOf(letters: readonly Letter[]): NoteRun[] {
  const runs: Required<NoteRun>[] = [];
  for (const { char, bold, italic } of letters) {
    const last = runs.at(-1);
    if (last?.bold === bold && last.italic === italic) last.text += char;
    else runs.push({ text: char, bold, italic });
  }
  return runs;
}

const isSame = (one: Letter | undefined, other: Letter | undefined) =>
  one?.char === other?.char && one?.bold === other?.bold && one?.italic === other?.italic;

/**
 * How many letters both have in common at the start and at the end. `isAhead`: added words stand
 * before the letter that they stand on, so the end comes first.
 */
function inCommon(old: readonly Letter[], now: readonly Letter[], isAhead: boolean): Range {
  const most = Math.min(old.length, now.length);
  const count = (
    from: (all: readonly Letter[], index: number) => Letter | undefined,
    to: number,
  ) => {
    let found = 0;
    while (found < to && isSame(from(old, found), from(now, found))) found += 1;
    return found;
  };
  const first = (to: number) => count((all, index) => all[index], to);
  const last = (to: number) => count((all, index) => all.at(-1 - index), to);
  const [one, other] = isAhead ? [last, first] : [first, last];
  const found = one(most);
  const more = other(most - found);
  const common: Range = isAhead ? [more, found] : [found, more];
  // The letter that added words stand on stays also if it looks different by now. An italic "I"
  // for which there is a plain "I am" is the same to see, so its look stays then too.
  if (old.length === 1 && now.length > 1 && found + more === 0) {
    if (now[0]?.char === old[0]?.char) return [1, 0];
    if (now.at(-1)?.char === old[0]?.char) return [0, 1];
  }
  return common;
}

const IN_WORD = /[\p{L}\p{M}\p{N}'’]/u;
const textOf = (runs: readonly NoteRun[]) => runs.map(({ text }) => text).join("");

/** The rest of the word on both sides, if what is different is a part of one. */
function around(line: string, [from, to]: Range, gone: string, words: string): [string, string] {
  if (gone === words) return ["", ""];
  const starts = [gone, words].some((one) => IN_WORD.test(Array.from(one)[0] ?? ""));
  const ends = [gone, words].some((one) => IN_WORD.test(Array.from(one).at(-1) ?? ""));
  const before = /[\p{L}\p{M}\p{N}'’]*$/u.exec(line.slice(Math.max(0, from - 50), from))?.[0];
  const after = /^[\p{L}\p{M}\p{N}'’]*/u.exec(line.slice(to, to + 50))?.[0];
  return [(starts && before) || "", (ends && after) || ""];
}

/**
 * The same without a part of a word at its end, where other letters take the place of some: a word
 * is easier to read whole than put together from both.
 */
function toWholeWords([same, more]: Range, old: readonly Letter[], now: readonly Letter[]): Range {
  if (same + more >= Math.min(old.length, now.length)) return [same, more];
  const back = (
    count: number,
    at: (all: readonly Letter[], index: number) => Letter | undefined,
  ) => {
    const isIn = (all: readonly Letter[], index: number) =>
      IN_WORD.test(at(all, index)?.char ?? "");
    let rest = count;
    if (isIn(old, count) || isIn(now, count)) while (rest > 0 && isIn(old, rest - 1)) rest -= 1;
    return rest;
  };
  return [back(same, (all, index) => all[index]), back(more, (all, index) => all.at(-1 - index))];
}

function liveOf(attrs: SuggestionAttrs, words: Letter[], on: Range, line: string): Live {
  const now = newLetters(attrs);
  const [first, last] = [words[0]?.at ?? 0, words.at(-1)];
  const end = last === undefined ? first : last.at + last.char.length;
  const [isAhead, isBehind] = [on[0] < first, on[1] > end];
  const [same, more] = toWholeWords(inCommon(words, now, isAhead && !isBehind), words, now);
  const gone = words.slice(same, words.length - more);
  const coming = now.slice(same, now.length - more);
  const going: Range[] = [];
  for (const { char, at } of gone) {
    const before = going.at(-1);
    if (before?.[1] === at) before[1] += char.length;
    else going.push([at, at + char.length]);
  }
  let at = going[0]?.[1] ?? words[same]?.at ?? end;
  if (same === 0 && isAhead) [at] = on;
  else if (more === 0 && isBehind) [, at] = on;
  const [goes, comes] = [runsOf(gone), runsOf(coming)];
  const all: Range = [going[0]?.[0] ?? at, going.at(-1)?.[1] ?? at];
  const [before, after] = around(line, all, textOf(goes), textOf(comes));
  return { attrs, on, going, at, gone: goes, words: comes, before, after };
}

const NONE: Look = { live: [], loose: [], ids: new Set() };

function look(items: readonly Item[]): Look {
  if (items.every(({ own }) => own === null)) return NONE;
  interface Group {
    own: SuggestionAttrs;
    says: string;
    /** The first and the last of its texts, by their numbers in the line. */
    first: number;
    last: number;
    texts: { item: Item; at: number }[];
  }
  const groups: Group[] = [];
  const starts: number[] = [];
  let now: Group | null = null;
  let at = 0;
  items.forEach((item, index) => {
    starts.push(at);
    const { own, text } = item;
    if (text !== null) {
      if (own === null || text === "") now = null;
      else {
        const says = saysOf(own);
        if (now?.says !== says) {
          now = { own, says, first: index, last: index, texts: [] };
          groups.push(now);
        }
        now.last = index;
        now.texts.push({ item, at });
      }
    }
    at += item.size;
  });
  starts.push(at);
  const line = items.map(({ text, size }) => (text?.length === size ? text : "\ufffc")).join("");
  const live: Live[] = [];
  const isOn = new Set<number>();
  for (const { own, says, first, last, texts } of groups) {
    if (groups.filter((one) => one.own.id === own.id).length > 1) continue;
    if (texts.map(({ item }) => item.text ?? "").join("") !== own.was) continue;
    const has = (index: number) => {
      const other = items[index]?.own ?? null;
      return other !== null && saysOf(other) === says;
    };
    const isBeside = (index: number) => items[index]?.text === null && has(index);
    let [from, to] = [first, last];
    while (isBeside(from - 1)) from -= 1;
    while (isBeside(to + 1)) to += 1;
    for (let index = from; index <= to; index++) if (has(index)) isOn.add(index);
    const on: Range = [starts[from] ?? 0, starts[to + 1] ?? at];
    live.push(liveOf(own, lettersOf(texts), on, line));
  }
  const loose = items.flatMap(({ own, size }, index): Range[] => {
    const start = starts[index] ?? 0;
    return own === null || isOn.has(index) ? [] : [[start, start + size]];
  });
  return { live, loose, ids: new Set(groups.map(({ own }) => own.id)) };
}

// --- the whole text

const attrsOf = (node: Node) =>
  (node.marks.find((mark) => mark.type.name === SUGGESTION)?.attrs as
    SuggestionAttrs | undefined) ?? null;

const isLook = (node: Node, style: string) => node.marks.some(({ type }) => type.name === style);

const itemsOf = (line: Node): Item[] =>
  line.children.map((node) => ({
    size: node.nodeSize,
    text: isNote(node) || node.type.name === "stop" ? null : (node.text ?? ""),
    ...{ bold: isLook(node, "bold"), italic: isLook(node, "italic"), own: attrsOf(node) },
  }));

/** A paragraph or heading, or a part of a footnote. */
export interface Stretch {
  look: Look;
  /** Where the line begins, or where the footnote stands, from the start of the block it is in. */
  offset: number;
  /** Which part of the footnote it is, or null for the text itself. */
  part: number | null;
}

// A block that was not changed stays the same object, so each is looked through once.
const known = new WeakMap<Node, Stretch[]>();
function stretchesIn(block: Node): Stretch[] {
  const before = known.get(block);
  if (before !== undefined) return before;
  const found: Stretch[] = [];
  const add = (look: Look, offset: number, part: number | null) => {
    if (look !== NONE) found.push({ look, offset, part });
  };
  const read = (node: Node, start: number) => {
    if (!node.isTextblock) return true;
    add(look(itemsOf(node)), start, null);
    node.forEach((child, offset) => {
      partsOf(child).forEach((part, index) => {
        const items = wordsIn(part).map((word): Item => {
          const has = (style: string) => word.marks?.some(({ type }) => type === style) === true;
          return {
            ...{ size: word.text.length, text: word.text, own: suggestionOn(word) },
            ...{ bold: has("bold"), italic: has("italic") },
          };
        });
        add(look(items), start + offset, index);
      });
    });
    return false;
  };
  if (read(block, 1)) block.descendants((node, pos) => read(node, pos + 2));
  known.set(block, found);
  return found;
}

export function stretchesOf(doc: Node): (Stretch & { start: number })[] {
  const all: (Stretch & { start: number })[] = [];
  doc.forEach((block, pos) => {
    for (const one of stretchesIn(block)) all.push({ ...one, start: pos + one.offset });
  });
  return all;
}

/** One that can be decided on. */
export interface Suggestion {
  id: string;
  by: string;
  /** The number of the footnote in whose words it is, or null. */
  note: number | null;
  /** What goes, or where the new words go if nothing does. For one in a footnote, that. */
  from: number;
  to: number;
  /** Only what is different. */
  gone: NoteRun[];
  words: NoteRun[];
  /** The rest of the word, if only a part of one is different. */
  before: string;
  after: string;
  /** Where in its line, or in this part of the footnote, all of it is. */
  place: Omit<Live, "attrs"> & { start: number; part: number | null };
}

const all = new WeakMap<Node, Suggestion[]>();

/** Those that are live, in the order of the text. One in a footnote is where that is. */
export function suggestionsIn(doc: Node): Suggestion[] {
  const before = all.get(doc);
  if (before !== undefined) return before;
  const stretches = stretchesOf(doc);
  const times = new Map<string, number>();
  for (const { look } of stretches)
    for (const id of look.ids) times.set(id, (times.get(id) ?? 0) + 1);
  const numbers = new Map(
    stretches.some(({ part }) => part !== null)
      ? notesOf(doc).map(({ pos, number }) => [pos, number])
      : [],
  );
  const found = stretches.flatMap(({ look, start, part }) =>
    look.live
      .filter(({ attrs }) => times.get(attrs.id) === 1)
      .map((live): Suggestion => {
        const { attrs, going, at, gone, words, before, after } = live;
        const [from, to] = [going[0]?.[0] ?? at, going.at(-1)?.[1] ?? at];
        return {
          ...{ id: attrs.id, by: attrs.by, gone, words, before, after },
          ...{ note: part === null ? null : (numbers.get(start) ?? null) },
          from: part === null ? start + from : start,
          to: part === null ? start + to : start + 1,
          place: { ...live, start, part },
        };
      }),
  );
  found.sort((a, b) => a.from - b.from);
  all.set(doc, found);
  return found;
}
