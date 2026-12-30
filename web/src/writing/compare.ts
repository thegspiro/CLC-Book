/**
 * What changed from one text to a later one, for a person to read.
 *
 * 1. Each text is a row of lines: its paragraphs, headings, and scene breaks, wherever they stand,
 *    and its photos.
 * 2. Sections are known by the ids of their headings. The fewest words that explain the new order
 *    are taken as moved, and are put where they are now before anything else is compared.
 * 3. Between two headings that are in both, the lines that are the same are found (align), and of
 *    what is left the lines that are alike are put together and compared word by word.
 * 4. A paragraph that is gone in one place and there in another was moved.
 *
 * What has the same words but is not the same, such as italics, a status, or a private mark, is
 * told in words (notes). Nothing is left out: both texts can be read out of the result.
 *
 * The work is bounded for the longest texts. What would take too long is told as written anew.
 */

import { same as isSameText } from "./drafts";
import { isKind, kinds, type PrivateKind } from "./kinds";
import {
  ComparedNotes,
  noteThere,
  signOf,
  type LineOfNotes,
  type NoteThere,
} from "./notes/compared";
import { plainly, type Say, type Told } from "./notes/words";
import { captionRuns, isPhoto, sizes, type Caption, type PhotoAttrs } from "./photos/shape";
import { schema } from "./schema";
import { plainOf } from "./suggestions/shape";
import { suggestionsIn } from "./suggestions/suggestion";
import { titled } from "./tree";
import type { Doc, Status } from "./types";
import { statuses, wordsIn } from "./words";

export interface Run {
  text: string;
  bold: boolean;
  italic: boolean;
  /** The footnotes right after it, by their numbers. It may have no words then. */
  signs?: string[];
}

export interface Mark {
  id: string;
  kind: PrivateKind;
  note: string;
  /** The words it is on in this line, from and to. For a place between two words both are one. */
  spans: [number, number][];
}

/** A quote, a list, or an item of it. */
interface Holder {
  id: number;
  is: "quote" | "list" | "item";
}

/** A paragraph, a heading, a scene break, or a photo. */
export interface Line {
  kind: "paragraph" | "section" | "topic" | "scene" | "photo";
  /** Its words. A line break in it is \n. The caption of a photo is not among them. */
  text: string;
  runs: Run[];
  /** What it stands in, from the outside in. */
  within: ("quote" | "bullets" | "numbers")[];
  /** What stands before it in a list, if it is the first in its place there. */
  sign: string | null;
  /** The same as `within`, but which ones they are in this text. */
  holders: Holder[];
  heading: { id: string; status: Status; note: string } | null;
  marks: Mark[];
  /** Also the places where one is needed. */
  footnotes: NoteThere[];
  photo: PhotoAttrs | null;
}

type How = "same" | "added" | "removed";
/** Words, or a place where a paragraph was divided, or joined to the next. */
export type Part = { how: How; runs: Run[] } | { how: "added" | "removed"; break: true };

export interface Block {
  /** `moved` is a paragraph that was in another place, and `left` is that place. */
  is: "same" | "changed" | "added" | "removed" | "moved" | "left";
  /** As it is now, or, for `removed` and `left`, as it was. */
  line: Line;
  /** For `changed`: its words, old and new. */
  parts: Part[];
  /** What cannot be seen from the words. */
  notes: Told[];
  /** It is only the rest of the chapter that the other text went into. */
  isAround?: true;
}

export interface Comparison {
  blocks: Block[];
  /** Words. Those that were only moved do not count. */
  added: number;
  removed: number;
  /** Changes that stand together are one. */
  changes: number;
  /** They are not the same, and nothing here tells what it is. */
  isOther: boolean;
  /** How many suggested changes each has, or null if they are the same ones. */
  suggested: { old: number; now: number } | null;
}

// --- 1. the lines of a text

interface Stored {
  type?: string;
  text?: string;
  content?: Stored[];
  attrs?: Record<string, unknown>;
  marks?: Stored[];
}

const LISTS: Record<string, "bullets" | "numbers"> = {
  ...{ bulletList: "bullets", orderedList: "numbers" },
};

export function linesOf(text: Doc, say: Say = plainly): Line[] {
  const lines: Line[] = [];
  let made = 0;
  let number = 0;
  type Place = Pick<Line, "within" | "holders" | "sign">;
  const add = (node: Stored, place: Place) => {
    const { type, attrs = {} } = node;
    const marks = new Map<string, Mark>();
    let at = 0;
    const mark = (kind: unknown, from: Record<string, unknown> = {}, size = 0) => {
      const { id, note } = from;
      if (!isKind(kind) || typeof id !== "string") return;
      const known = marks.get(id);
      const last = known?.spans.at(-1);
      if (known === undefined)
        marks.set(id, {
          ...{ id, kind, note: typeof note === "string" ? note : "" },
          spans: [[at, at + size]],
        });
      else if (last?.[1] === at) last[1] += size;
      else known.spans.push([at, at + size]);
    };
    const runs: Run[] = [];
    const footnotes: NoteThere[] = [];
    for (const one of node.content ?? []) {
      const own = one.marks ?? [];
      const words = one.type === "hardBreak" ? "\n" : (one.text ?? "");
      for (const { type: kind, attrs: from } of own) mark(kind, from, words.length);
      if (one.type === "stop") mark("comeBack", one.attrs);
      const footnote = noteThere(one, at, () => ++number, say);
      if (footnote !== null) {
        footnotes.push(footnote);
        const before = runs.at(-1) ?? { text: "", bold: false, italic: false };
        if (runs.length === 0) runs.push(before);
        before.signs = [...(before.signs ?? []), signOf(footnote)];
      }
      if (words === "") continue;
      at += words.length;
      const has = (style: string) => own.some((mark) => mark.type === style);
      const run = { text: words, bold: has("bold"), italic: has("italic") };
      const last = runs.at(-1);
      const isSame = last?.bold === run.bold && last.italic === run.italic;
      if (isSame && last.signs === undefined) last.text += words;
      else runs.push(run);
    }
    let heading: Line["heading"] = null;
    if (type === "heading") {
      const { id, status, note } = attrs as { id: string; status: Status; note: string };
      heading = { id, status, note };
      const size = at;
      at = 0;
      for (const one of (attrs.marks ?? []) as Mark[]) mark(one.kind, { ...one }, size);
    }
    lines.push({
      kind:
        type === "sceneBreak"
          ? "scene"
          : type === "photo"
            ? "photo"
            : type === "heading"
              ? attrs.level === 2
                ? "topic"
                : "section"
              : "paragraph",
      ...{ text: runs.map((run) => run.text).join(""), runs, ...place, heading },
      ...{ marks: [...marks.values()], footnotes },
      photo: type === "photo" && isPhoto(attrs) ? attrs : null,
    });
  };
  const look = (nodes: Stored[], { within, holders, sign }: Place) => {
    const into = (is: Holder["is"]) => [...holders, { id: ++made, is }];
    nodes.forEach((node, at) => {
      const { type = "", content = [] } = node;
      const list = LISTS[type];
      if (type === "blockquote")
        look(content, { within: [...within, "quote"], holders: into("quote"), sign: null });
      else if (list !== undefined) {
        const own = into("list");
        content.forEach((item, n) => {
          look(item.content ?? [], {
            ...{ within: [...within, list], holders: [...own, { id: ++made, is: "item" }] },
            sign: list === "bullets" ? "•" : `${n + 1}.`,
          });
        });
      } else add(node, { within, holders, sign: at === 0 ? sign : null });
    });
  };
  look((text as Stored).content ?? [], { within: [], holders: [], sign: null });
  return lines;
}

// --- what two rows of numbers have in common

type Pair = [number, number];

/** Where there are more differences than this, or finding them takes more steps, onlyOnce() helps. */
const MOST_DIFFERENCES = 300;
const MOST_STEPS = 1_000_000;

const at = (row: ArrayLike<number>, index: number) => row[index] ?? 0;

/** The places that are the same in both, in order: as many as can be found in a short time. */
export function align(a: readonly number[], b: readonly number[]): Pair[] {
  const pairs: Pair[] = [];
  const left: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  for (let next = left.pop(); next !== undefined; next = left.pop()) {
    let [a0, a1, b0, b1] = next;
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) pairs.push([a0++, b0++]);
    while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) pairs.push([--a1, --b1]);
    if (a0 === a1 || b0 === b1) continue;
    const [restA, restB] = [a.slice(a0, a1), b.slice(b0, b1)];
    const found = shortest(restA, restB);
    if (found !== null) {
      for (const [x, y] of found) pairs.push([a0 + x, b0 + y]);
      continue;
    }
    let [fromA, fromB] = [a0, b0];
    const anchors = onlyOnce(restA, restB);
    if (anchors.length === 0) continue;
    for (const [x, y] of anchors) {
      pairs.push([a0 + x, b0 + y]);
      left.push([fromA, a0 + x, fromB, b0 + y]);
      [fromA, fromB] = [a0 + x + 1, b0 + y + 1];
    }
    left.push([fromA, a1, fromB, b1]);
  }
  return pairs.sort((x, y) => x[0] - y[0]);
}

/** By the method of Myers, which is quick where there are few differences. Null if there are many. */
function shortest(a: readonly number[], b: readonly number[]): Pair[] | null {
  const [n, m] = [a.length, b.length];
  if (Math.abs(n - m) > MOST_DIFFERENCES) return null;
  const most = Math.min(n + m, MOST_DIFFERENCES);
  const middle = most + 1;
  // How far each diagonal has come, and what that was before each round.
  const reached = new Int32Array(2 * most + 3);
  const rounds: Int32Array[] = [];
  const isDown = (row: Int32Array, zero: number, k: number, d: number) =>
    k === -d || (k !== d && at(row, zero + k - 1) < at(row, zero + k + 1));
  let steps = 0;
  for (let d = 0; d <= most; d++) {
    rounds.push(reached.slice(middle - d - 1, middle + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = isDown(reached, middle, k, d)
        ? at(reached, middle + k + 1)
        : at(reached, middle + k - 1) + 1;
      while (x < n && x - k < m && a[x] === b[x - k]) {
        x += 1;
        steps += 1;
      }
      reached[middle + k] = x;
      if (x >= n && x - k >= m) return back(d);
    }
    if (steps > MOST_STEPS) return null;
  }
  return null;

  function back(last: number): Pair[] {
    const pairs: Pair[] = [];
    let [x, y] = [n, m];
    for (let d = last; d >= 0; d--) {
      const row = rounds[d] ?? reached;
      const k = x - y;
      const from = isDown(row, d + 1, k, d) ? k + 1 : k - 1;
      const [fromX, fromY] =
        d === 0 ? [0, 0] : [at(row, d + 1 + from), at(row, d + 1 + from) - from];
      while (x > fromX && y > fromY) pairs.push([--x, --y]);
      [x, y] = [fromX, fromY];
    }
    return pairs;
  }
}

/** What comes exactly once in each, as far as it is in the same order. */
function onlyOnce(a: readonly number[], b: readonly number[]): Pair[] {
  const places = (row: readonly number[]) => {
    const found = new Map<number, number>();
    row.forEach((one, index) => found.set(one, found.has(one) ? -1 : index));
    return found;
  };
  const inB = places(b);
  const both: Pair[] = [];
  for (const [one, x] of places(a)) {
    const y = inB.get(one) ?? -1;
    if (x >= 0 && y >= 0) both.push([x, y]);
  }
  return heaviest(both.map(([, to]) => ({ to, weight: 1 }))).flatMap((index) => {
    const pair = both[index];
    return pair === undefined ? [] : [pair];
  });
}

/** Of these, in their order, the ones whose places go upward and that weigh the most together. */
function heaviest(all: readonly { to: number; weight: number }[]): number[] {
  const size = all.reduce((most, { to }) => Math.max(most, to), 0) + 1;
  // For the places up to each, the heaviest row that ends there, by its last one.
  const tree = new Int32Array(size + 1).fill(-1);
  const total: number[] = [];
  const before: number[] = [];
  const weightOf = (index: number) => (index === -1 ? 0 : (total[index] ?? 0));
  all.forEach(({ to, weight }, index) => {
    let best = -1;
    for (let i = to; i > 0; i -= i & -i) {
      const one = tree[i] ?? -1;
      if (weightOf(one) > weightOf(best)) best = one;
    }
    before.push(best);
    total.push(weightOf(best) + weight);
    for (let i = to + 1; i <= size; i += i & -i)
      if (weightOf(tree[i] ?? -1) < weightOf(index)) tree[i] = index;
  });
  let last = -1;
  for (let i = size; i > 0; i -= i & -i) {
    const one = tree[i] ?? -1;
    if (weightOf(one) > weightOf(last)) last = one;
  }
  const chosen: number[] = [];
  for (; last !== -1; last = before[last] ?? -1) chosen.push(last);
  return chosen.reverse();
}

// --- 2. sections that were moved

/** From one heading to the next. The first has none, and may be empty. */
interface Chunk {
  heading: Line | null;
  lines: Line[];
}

function chunksOf(lines: readonly Line[]): Chunk[] {
  const chunks: Chunk[] = [{ heading: null, lines: [] }];
  for (const line of lines)
    if (line.heading === null) chunks.at(-1)?.lines.push(line);
    else chunks.push({ heading: line, lines: [line] });
  return chunks;
}
const idOf = ({ heading }: Chunk) => heading?.heading?.id ?? "";

/** The old lines with the moved sections where they are now, and what is said of each of those. */
function arranged(old: readonly Line[], now: readonly Line[]) {
  const [before, after] = [chunksOf(old), chunksOf(now)];
  const placeOf = new Map(before.map((chunk, index) => [idOf(chunk), index]));
  const both = after.flatMap((chunk) => {
    const to = placeOf.get(idOf(chunk));
    return to === undefined ? [] : [to];
  });
  const size = (index: number) =>
    // The first stays the first.
    index === 0
      ? Infinity
      : (before[index]?.lines ?? []).reduce((n, { text }) => n + text.length, 1);
  const weighed = both.map((to) => ({ to, weight: Math.min(size(to), 1e12) }));
  const stays = new Set(heaviest(weighed).map((index) => both[index]));

  const following = new Map<number, number[]>();
  const notes = new Map<string, string>();
  let last = 0;
  let group: { first: number; last: number; others: number } | null = null;
  const tell = () => {
    if (group === null) return;
    const [first, from] = [before[group.first], before[group.first - 1]];
    const kind = first?.heading?.kind ?? "section";
    const { others } = group;
    const what =
      others === 0
        ? `This ${kind} was moved here.`
        : `This ${kind} and the ${others === 1 ? "one" : others} after it were moved here.`;
    const was =
      from === undefined || from.heading === null
        ? "It was at the beginning."
        : `It was after “${titled(from.heading.text)}”.`;
    notes.set(first === undefined ? "" : idOf(first), `${what} ${was}`);
    group = null;
  };
  for (const index of both) {
    if (stays.has(index)) {
      tell();
      last = index;
      continue;
    }
    following.set(last, [...(following.get(last) ?? []), index]);
    if (group?.last === index - 1) {
      group.last = index;
      // A topic goes along with its section, without a word.
      const [first, own] = [before[group.first]?.heading?.kind, before[index]?.heading?.kind];
      if (own === first || own === "section") group.others += 1;
    } else {
      tell();
      group = { first: index, last: index, others: 0 };
    }
  }
  tell();
  const moved = new Set([...following.values()].flat());
  const lines = before.flatMap((chunk, index) =>
    moved.has(index)
      ? []
      : [chunk, ...(following.get(index) ?? []).flatMap((one) => before[one] ?? [])].flatMap(
          (one) => one.lines,
        ),
  );
  return { lines, notes };
}

// --- 3. words

// What is written without spaces is compared letter by letter.
const LETTER =
  "[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Myanmar}\\p{Script=Khmer}]";
const IN_WORD = `(?:(?!${LETTER})[\\p{L}\\p{M}\\p{N}])+`;
const TOKEN = new RegExp(`(${IN_WORD}(?:['’-]${IN_WORD})*|${LETTER}\\p{M}*|\\S\\p{M}*)\\s*`, "gu");
const IS_WORD = /[\p{L}\p{N}]/u;

/** A word or a sign with the space after it, or, without a line, the end of a paragraph. */
interface Token {
  key: string;
  line: Line | null;
  from: number;
  to: number;
  bold: boolean;
  italic: boolean;
}

const tokens = new WeakMap<Line, Token[]>();
function tokensOf(line: Line): Token[] {
  const known = tokens.get(line);
  if (known !== undefined) return known;
  let run = 0;
  let end = line.runs[0]?.text.length ?? 0;
  const found = Array.from(line.text.matchAll(TOKEN), (match, index): Token => {
    while (match.index >= end && run < line.runs.length - 1)
      end += line.runs[++run]?.text.length ?? 0;
    const { bold = false, italic = false } = line.runs[run] ?? {};
    const to = match.index + match[0].length;
    return { key: match[1] ?? "", line, from: index === 0 ? 0 : match.index, to, bold, italic };
  });
  tokens.set(line, found);
  return found;
}

const END = { key: "\n", line: null, from: 0, to: 0, bold: false, italic: false };
const tokensOfAll = (lines: readonly Line[]) =>
  lines.flatMap((line, index) => (index === 0 ? tokensOf(line) : [END, ...tokensOf(line)]));

/** The words of a line from one place to another. */
function cut(line: Line, from: number, to: number): Run[] {
  const found: Run[] = [];
  let start = 0;
  for (const run of line.runs) {
    const { signs, ...look } = run;
    const text = run.text.slice(Math.max(0, from - start), Math.max(0, to - start));
    start += run.text.length;
    // They go with the word before them, or else with the first one.
    const has = signs !== undefined && start <= to && (start > from || start === 0);
    if (text !== "" || has) found.push({ ...look, text, ...(has ? { signs } : {}) });
  }
  return found;
}

function partsOf(how: How, all: readonly Token[]): Part[] {
  const parts: Part[] = [];
  for (let first = 0; first < all.length;) {
    const { line, from } = all[first] ?? END;
    if (line === null) {
      if (how !== "same") parts.push({ how, break: true });
      first += 1;
      continue;
    }
    let last = first;
    while (all[last + 1]?.line === line) last += 1;
    parts.push({ how, runs: cut(line, from, all[last]?.to ?? 0) });
    first = last + 1;
  }
  return parts;
}

/** Words that stay the same between two others that do not, or the other way round. */
interface Stretch {
  isSame: boolean;
  old: Token[];
  now: Token[];
}
const lengthOf = (all: readonly Token[]) => all.reduce((sum, { key }) => sum + key.length, 0);

/**
 * Few words between more that changed go along with them, as "the" in a sentence that was written
 * anew. Otherwise it could not be read.
 */
function readable(all: readonly Stretch[]): Stretch[] {
  const kept: Stretch[] = [];
  for (const one of all) {
    let now = one;
    for (;;) {
      const [before, same] = kept.slice(-2);
      if (now.isSame || same?.isSame !== true || before === undefined) break;
      const size = ({ old, now }: Stretch) => Math.max(lengthOf(old), lengthOf(now));
      if (size(same) > Math.min(size(before), size(now))) break;
      const [first, second] = [before, now];
      kept.splice(-2);
      now = {
        isSame: false,
        old: [...first.old, ...same.old, ...second.old],
        now: [...first.now, ...same.now, ...second.now],
      };
    }
    kept.push(now);
  }
  return kept;
}

const keyOf = (keys: Map<string, number>, key: string) => {
  const known = keys.get(key) ?? keys.size;
  keys.set(key, known);
  return known;
};

function wordsOf(old: readonly Line[], now: readonly Line[]) {
  const [a, b] = [tokensOfAll(old), tokensOfAll(now)];
  const keys = new Map<string, number>();
  const row = (all: Token[]) => all.map(({ key }) => keyOf(keys, key));
  const stretches: Stretch[] = [];
  const looks: [Token, Token][] = [];
  let [x, y] = [0, 0];
  const goTo = (toA: number, toB: number) => {
    if (toA > x || toB > y)
      stretches.push({ isSame: false, old: a.slice(x, toA), now: b.slice(y, toB) });
    [x, y] = [toA, toB];
  };
  for (const [atA, atB] of align(row(a), row(b))) {
    goTo(atA, atB);
    const [one, other] = [a[atA] ?? END, b[atB] ?? END];
    const last = stretches.at(-1);
    if (last?.isSame === true) {
      last.old.push(one);
      last.now.push(other);
    } else stretches.push({ isSame: true, old: [one], now: [other] });
    looks.push([one, other]);
    [x, y] = [atA + 1, atB + 1];
  }
  goTo(a.length, b.length);
  const all = readable(stretches);
  const same = all.reduce((sum, one) => sum + (one.isSame ? lengthOf(one.now) : 0), 0);
  const parts = all.flatMap(({ isSame, old, now }) =>
    isSame ? partsOf("same", now) : [...partsOf("removed", old), ...partsOf("added", now)],
  );
  return { parts, same, looks, sizes: [lengthOf(a), lengthOf(b)] as const };
}

// --- lines that are alike

interface Group {
  old: number[];
  now: number[];
}
const ALIKE = 0.4;
/** Of a paragraph that was divided, or joined to another. */
const WITHIN = 0.6;
/** A word that is in more lines than this tells nothing about them. */
const COMMON = 50;

const bags = new WeakMap<Line, { words: Map<string, number>; size: number }>();
function bagOf(line: Line) {
  const known = bags.get(line);
  if (known !== undefined) return known;
  const words = new Map<string, number>();
  let size = 0;
  for (const { key } of tokensOf(line)) {
    if (!IS_WORD.test(key)) continue;
    const word = key.toLowerCase();
    words.set(word, (words.get(word) ?? 0) + 1);
    size += word.length;
  }
  const bag = { words, size };
  bags.set(line, bag);
  return bag;
}
/** How many letters of the words of one line are in the other. */
function shared(one: Line, other: Line): number {
  const words = bagOf(other).words;
  let sum = 0;
  for (const [word, times] of bagOf(one).words)
    sum += word.length * Math.min(times, words.get(word) ?? 0);
  return sum;
}

/** Which of the old lines became which of the new ones. Both are numbers of lines that are left. */
function alike(
  old: readonly Line[],
  now: readonly Line[],
  olds: number[],
  nows: number[],
): Group[] {
  const places = new Map<string, number[]>();
  for (const index of nows)
    for (const word of bagOf(now[index] as Line).words.keys()) {
      const all = places.get(word);
      if (all === undefined) places.set(word, [index]);
      else all.push(index);
    }
  const found: { from: number; to: number; weight: number }[] = [];
  for (const from of olds) {
    const line = old[from] as Line;
    const near = new Set<number>();
    for (const word of bagOf(line).words.keys()) {
      const all = places.get(word) ?? [];
      if (all.length <= COMMON) for (const to of all) near.add(to);
    }
    for (const to of [...near].sort((x, y) => y - x)) {
      const [other, same] = [now[to] as Line, shared(line, now[to] as Line)];
      const sizes = [bagOf(line).size, bagOf(other).size];
      const [small, large] = [Math.min(...sizes), Math.max(...sizes)];
      if (same >= ALIKE * large) found.push({ from, to, weight: same });
      else if (small >= 20 && same >= 0.75 * small) found.push({ from, to, weight: same / 2 });
    }
  }
  const groups = heaviest(found).map((index): Group => {
    const { from, to } = found[index] as (typeof found)[number];
    return { old: [from], now: [to] };
  });
  const [freeOld, freeNow] = [new Set(olds), new Set(nows)];
  for (const group of groups) {
    for (const index of group.old) freeOld.delete(index);
    for (const index of group.now) freeNow.delete(index);
  }
  for (const group of groups) {
    const [[from], [to]] = [group.old, group.now];
    const grow = (free: Set<number>, own: number[], isIn: (index: number) => boolean) => {
      for (const way of [-1, 1])
        for (;;) {
          const next = ((way === -1 ? own[0] : own.at(-1)) ?? 0) + way;
          if (!free.has(next) || !isIn(next)) break;
          free.delete(next);
          if (way === -1) own.unshift(next);
          else own.push(next);
        }
    };
    const isPartOf = (part: Line, whole: Line) => {
      const { size } = bagOf(part);
      return size > 0 && shared(part, whole) >= WITHIN * size;
    };
    grow(freeNow, group.now, (index) => isPartOf(now[index] as Line, old[from ?? 0] as Line));
    if (group.now.length === 1)
      grow(freeOld, group.old, (index) => isPartOf(old[index] as Line, now[to ?? 0] as Line));
  }
  return groups;
}

// --- what is told in words

const quoted = (words: string) => `“${words}”`;

function placeOf({ kind, within }: Line): string {
  const what = {
    paragraph: "a paragraph",
    section: "a section",
    topic: "a topic",
    scene: "",
    photo: "",
  }[kind];
  const last = within.at(-1);
  if (last === undefined) return what;
  return `${what} in ${{ quote: "a quote", bullets: "a list", numbers: "a numbered list" }[last]}`;
}

/** The words that look otherwise now, those that stand together as one. */
function looksOf(pairs: readonly [Token, Token][]): string[] {
  const notes = new Map<string, string[]>();
  let last = "";
  for (const [old, now] of pairs) {
    const told: string[] = [];
    if (old.bold !== now.bold) told.push(now.bold ? "Now bold" : "No longer bold");
    if (old.italic !== now.italic)
      told.push(now.italic ? "Now in italics" : "No longer in italics");
    const words = now.line?.text.slice(now.from, now.to) ?? "";
    for (const one of told) {
      const all = notes.get(one) ?? [];
      if (last.includes(one)) all.push(`${all.pop() ?? ""}${words}`);
      else all.push(words);
      notes.set(one, all);
    }
    last = told.join();
  }
  return [...notes].map(([what, all]) => {
    const some = all.slice(0, 3).map((words) => quoted(words.trim()));
    const more = all.length > 3 ? `, and ${all.length - 3} more` : "";
    return `${what}: ${some.join(", ")}${more}.`;
  });
}

const changeOf = (what: string, old: string, now: string) =>
  old === now
    ? []
    : old === ""
      ? [`${what} is ${quoted(now)} now. There was none.`]
      : [`${what} was ${quoted(old)}, and is ${now === "" ? "gone" : quoted(now)} now.`];

/** So much is said of the words that a mark is on. */
const MARKED_LETTERS = 80;
const shortened = (words: string) =>
  words.length <= MARKED_LETTERS
    ? words
    : `${words.slice(0, MARKED_LETTERS).replace(/\s+\S*$/, "")}…`;
/** The words that each mark is on. */
function coveredIn(lines: readonly Line[]): Map<string, string> {
  const all = new Map<string, string>();
  for (const { marks, text } of lines)
    for (const { id, spans } of marks) {
      const words = spans.map(([from, to]) => text.slice(from, to)).join(" … ");
      const before = all.get(id) ?? "";
      all.set(id, before === "" ? words.trim() : `${before} ${words.trim()}`.trim());
    }
  return all;
}
/** Whether it is on some of this. A place between two words belongs to the first of them. */
const isOn = ({ spans }: Mark, from: number, to: number) =>
  spans.some(([start, end]) =>
    start === end ? Math.max(0, start - 1) >= from && start - 1 < to : start < to && end > from,
  );

/** The words with how they look. The footnotes between them are told of by themselves. */
function lookOf({ runs }: Line): string {
  const all: Run[] = [];
  for (const { text, bold, italic } of runs) {
    const last = all.at(-1);
    if (last?.bold === bold && last.italic === italic) last.text += text;
    else if (text !== "") all.push({ text, bold, italic });
  }
  return JSON.stringify(all);
}

/** What is said of the marks, each of them once in the whole text. */
class Marks {
  private readonly old = new Map<string, Mark>();
  private readonly now = new Map<string, Mark>();
  private readonly told = new Set<string>();
  /** Those of which it is said that they are on other words now. */
  private readonly toldPlace = new Set<string>();
  private readonly covered: [Map<string, string>, Map<string, string>];

  constructor(old: readonly Line[], now: readonly Line[]) {
    this.covered = [coveredIn(old), coveredIn(now)];
    for (const { marks } of old) for (const mark of marks) this.old.set(mark.id, mark);
    for (const { marks } of now) for (const mark of marks) this.now.set(mark.id, mark);
  }

  /** `isWhole`: the lines are all new, or gone. */
  notes(old: readonly Line[], now: readonly Line[], isWhole = false): string[] {
    const notes: string[] = [];
    const each = (
      lines: readonly Line[],
      other: Map<string, Mark>,
      tell: (mark: Mark) => string[],
    ) => {
      for (const { marks } of lines)
        for (const mark of marks) {
          if (this.told.has(mark.id) || (lines === old && other.has(mark.id))) continue;
          this.told.add(mark.id);
          notes.push(...tell(mark));
        }
    };
    each(now, this.old, ({ id, kind, note }) => {
      const [name, was] = [kinds[kind].name, this.old.get(id)];
      if (was !== undefined)
        return [
          ...(was.kind === kind ? [] : [`The mark ${kinds[was.kind].name} is ${name} now.`]),
          ...changeOf(`The note of the mark ${name}`, was.note, note),
        ];
      if (isWhole)
        return [`It has the mark ${name}.${note === "" ? "" : ` Its note is ${quoted(note)}.`}`];
      return [`The mark ${name} was added${note === "" ? "" : `, with the note ${quoted(note)}`}.`];
    });
    each(old, this.now, ({ kind, note }) => {
      const { name } = kinds[kind];
      const was = note === "" ? "" : ` Its note was ${quoted(note)}.`;
      return [
        isWhole ? `It had the mark ${name}.${was}` : `The mark ${name} was taken away.${was}`,
      ];
    });
    return notes;
  }

  /**
   * Those that are in both texts, but not on the same words. `pairs` are the words that stayed, or
   * null if the lines have the same words. Where words were written anew, the mark on them went
   * along, and nothing is said.
   */
  places(
    old: readonly Line[],
    now: readonly Line[],
    pairs: readonly [Token, Token][] | null,
  ): string[] {
    const differ = new Set<string>();
    const both = [...old, ...now].flatMap(({ marks }) => marks).map(({ id }) => id);
    for (const id of new Set(both)) {
      if (!this.old.has(id) || !this.now.has(id) || this.toldPlace.has(id)) continue;
      const on = (line: Line | null | undefined) => line?.marks.find((mark) => mark.id === id);
      const isWordOn = ({ line, from, key }: Token) => {
        const mark = on(line);
        return mark !== undefined && isOn(mark, from, from + key.length);
      };
      const isElse =
        pairs === null
          ? JSON.stringify(on(old[0])?.spans) !== JSON.stringify(on(now[0])?.spans)
          : pairs.some(([one, other]) => isWordOn(one) !== isWordOn(other));
      if (isElse) differ.add(id);
    }
    return [...differ].map((id) => {
      this.toldPlace.add(id);
      const { kind } = this.now.get(id) as Mark;
      const [was = "", is = ""] = this.covered.map((all) => all.get(id));
      const name = `The mark ${kinds[kind].name}`;
      return was === is || was === "" || is === ""
        ? `${name} is in another place now.`
        : `${name} is on ${quoted(shortened(is))} now. It was on ${quoted(shortened(was))}.`;
    });
  }
}

/**
 * Whether a place between two words is still the same one, by the word before it. `pairs` are the
 * words that stayed, or null if the lines have the same words. Null if that word was changed.
 */
const stayedBetween =
  (pairs: readonly [Token, Token][] | null) =>
  ([old, at]: [LineOfNotes, number], [now, to]: [LineOfNotes, number]): boolean | null => {
    if (pairs === null) return at === to;
    const isBefore = ({ line, from, key }: Token, of: LineOfNotes, place: number) =>
      line === of && from < place && place <= from + key.length + 1;
    const pair = pairs.find(([one]) => isBefore(one, old, at));
    return pair === undefined ? null : isBefore(pair[1], now, to);
  };

const OWN = {
  quote: "A new quote begins here now.",
  list: "A new list begins here now.",
  item: "It is in an item of its own now.",
};
/** How many quotes, lists, and items hold both this line and the one before it. */
const heldTogether = (before: Line, { holders }: Line) =>
  holders.filter(({ id }, level) => before.holders[level]?.id === id).length;
/** For two that follow each other in both texts: whether one of them was divided, or joined. */
function holderNotes(old: [Line, Line], now: [Line, Line]): string[] {
  if (old.some(({ within }, index) => within.join() !== now[index]?.within.join())) return [];
  const [was, is] = [heldTogether(...old), heldTogether(...now)];
  if (was === is) return [];
  const holder = now[1].holders[Math.min(was, is)]?.is ?? "list";
  return [is < was ? OWN[holder] : `It is in the same ${holder} as the one before it now.`];
}

function headingNotes(old: Line, now: Line): string[] {
  if (old.heading === null || now.heading === null) return [];
  const [was, is] = [old.heading, now.heading];
  const names = [statuses[was.status], statuses[is.status]];
  return [
    ...(was.status === is.status ? [] : [`The status was ${names[0]}, and is ${names[1]} now.`]),
    ...changeOf("The planning note", was.note, is.note),
  ];
}

const captionOf = (caption: Caption) =>
  captionRuns(caption)
    .map(({ text }) => text)
    .join("");
function photoNotes({ photo: old }: Line, { photo: now }: Line): string[] {
  if (old === null || now === null) return [];
  const notes: string[] = [];
  if (old.size !== now.size)
    notes.push(`It was ${sizes[old.size]}, and is ${sizes[now.size]} now.`);
  const [was, is] = [old.caption, now.caption].map((caption) => {
    if (caption === null) return "that of the library";
    return caption.length === 0 ? "" : quoted(captionOf(caption));
  }) as [string, string];
  if (was !== is)
    notes.push(
      was === ""
        ? `The caption is ${is} now. There was none.`
        : `The caption was ${was}, and is ${is === "" ? "gone" : is} now.`,
    );
  else if (
    JSON.stringify(captionRuns(old.caption ?? [])) !==
    JSON.stringify(captionRuns(now.caption ?? []))
  )
    notes.push("The formatting of the caption changed.");
  return notes;
}

// --- all of it

/** What two lines that are the same have in common. No words of a text have this sign in them. */
function sameAs({ kind, text, photo }: Line): string {
  if (kind === "photo") return `\0${photo?.photo_id ?? ""}`;
  return kind === "scene" ? "\0" : text;
}

/** So many words must be the same for a paragraph to be told as moved. */
const MOVED_WORDS = 4;
const canMove = ({ text, heading, photo }: Line) =>
  photo !== null || (heading === null && (text.length > 30 || wordsIn(text) >= MOVED_WORDS));

/**
 * `part` tells which of the two is only a part of the other, as the versions of a chapter are that
 * went into another one: what is around it there is then not taken as added, or removed.
 */
export function compare(
  old: Doc,
  now: Doc,
  part: "old" | "now" | null = null,
  say: Say = plainly,
): Comparison {
  const b = linesOf(now, say);
  const { lines: a, notes: movedNotes } = arranged(linesOf(old, say), b);
  const marks = new Marks(a, b);
  const footnotes = new ComparedNotes(a, b);
  const blocks: Block[] = [];
  let [added, removed] = [0, 0];

  // The lines that are the same, or are the same heading.
  const keys = new Map<string, number>();
  const row = (lines: readonly Line[]) => lines.map((line) => keyOf(keys, sameAs(line)));
  const [rowA, rowB] = [row(a), row(b)];
  const inB = new Map(b.flatMap(({ heading }, y) => (heading === null ? [] : [[heading.id, y]])));
  const pairs: Pair[] = [];
  let [a0, b0] = [0, 0];
  const between = (a1: number, b1: number) => {
    for (const [x, y] of align(rowA.slice(a0, a1), rowB.slice(b0, b1)))
      pairs.push([a0 + x, b0 + y]);
  };
  a.forEach(({ heading }, x) => {
    const y = heading === null ? undefined : inB.get(heading.id);
    if (y === undefined) return;
    between(x, y);
    pairs.push([x, y]);
    [a0, b0] = [x + 1, y + 1];
  });
  between(a.length, b.length);

  // Paragraphs and photos that stand somewhere else now.
  const [pairedA, pairedB] = [new Set(pairs.map(([x]) => x)), new Set(pairs.map(([, y]) => y))];
  const gone = new Map<string, number[]>();
  a.forEach((line, x) => {
    if (pairedA.has(x) || !canMove(line)) return;
    gone.set(sameAs(line), [...(gone.get(sameAs(line)) ?? []), x]);
  });
  const movedFrom = new Map<number, number>();
  b.forEach((line, y) => {
    if (pairedB.has(y) || !canMove(line)) return;
    const x = gone.get(sameAs(line))?.shift();
    if (x !== undefined) movedFrom.set(y, x);
  });
  const isLeft = new Set(movedFrom.values());

  /** The line before each, and which one of the old text a line was. */
  const before = new Map<Line, Line>();
  for (const lines of [a, b])
    lines.forEach((line, index) => {
      const last = lines[index - 1];
      if (last !== undefined) before.set(line, last);
    });
  const lineWas = new Map<Line, Line>();

  const together = (olds: readonly Line[], nows: readonly Line[]): Block | null => {
    const [first, line] = [olds[0] as Line, nows[0] as Line];
    const isSame = olds.length === 1 && nows.length === 1 && first.text === line.text;
    let parts: Part[] = [{ how: "same", runs: line.runs }];
    const notes: Told[] = [];
    const moved = line.heading === null ? undefined : movedNotes.get(line.heading.id);
    if (moved !== undefined && first.heading?.id === line.heading?.id) notes.push(moved);
    const [was, is] = [placeOf(first), placeOf(line)];
    if (was !== is) notes.push(`This was ${was}, and is ${is} now.`);
    else if (first.within.join() !== line.within.join())
      notes.push("It is in another place in its list now.");
    const [lastOld, lastNow] = [before.get(first), before.get(line)];
    if (lastOld !== undefined && lastNow !== undefined && lineWas.get(lastNow) === lastOld)
      notes.push(...holderNotes([lastOld, first], [lastNow, line]));
    let stayed: [Token, Token][] | null = null;
    const hasLooks = [...olds, ...nows].some(({ runs }) =>
      runs.some((run) => run.bold || run.italic),
    );
    if (!isSame || (hasLooks && lookOf(first) !== lookOf(line))) {
      const { parts: found, same, looks, sizes } = wordsOf(olds, nows);
      const isHeading = first.heading !== null && first.heading.id === line.heading?.id;
      const [small, large] = [Math.min(...sizes), Math.max(...sizes)];
      if (!isHeading && same < large / 4 && same < WITHIN * small) return null;
      const looksNow = looksOf(looks);
      notes.push(...looksNow);
      if (isSame && looksNow.length === 0) notes.push("The formatting changed within a word.");
      if (!isSame) {
        stayed = looks;
        parts = found;
        if (found.every(({ how }) => how === "same"))
          notes.push("Only spaces or line breaks changed.");
      }
    }
    notes.push(
      ...headingNotes(first, line),
      ...photoNotes(first, line),
      ...marks.notes(olds, nows),
    );
    notes.push(...marks.places(olds, nows, stayed));
    notes.push(...footnotes.notes(olds, nows, false, stayedBetween(stayed)));
    lineWas.set(nows.at(-1) as Line, olds.at(-1) as Line);
    const isChanged = !isSame || notes.length > 0;
    return { is: isChanged ? "changed" : "same", line, parts: isChanged ? parts : [], notes };
  };
  const count = (parts: readonly Part[]) => {
    for (const part of parts) {
      if ("break" in part || part.how === "same") continue;
      const words = wordsIn(part.runs.map(({ text }) => text).join(""));
      if (part.how === "added") added += words;
      else removed += words;
    }
  };
  const alone = (is: "added" | "removed", line: Line) => {
    const isNew = is === "added";
    if (isNew) added += wordsIn(line.text);
    else removed += wordsIn(line.text);
    const planned = line.heading?.note ?? "";
    const note = `Its planning note ${isNew ? "is" : "was"} ${quoted(planned)}.`;
    const [olds, nows] = isNew ? [[], [line]] : [[line], []];
    const own = [
      ...marks.notes(olds, nows, true),
      ...footnotes.notes(olds, nows, true, () => null),
    ];
    blocks.push({ is, line, parts: [], notes: [...(planned === "" ? [] : [note]), ...own] });
  };
  /** Which block a paragraph was moved from, and where it is, to say which way it went. */
  const [leftAt, movedAt] = [new Map<number, number>(), new Map<number, number>()];
  const oneOld = (x: number) => {
    if (isLeft.has(x)) {
      leftAt.set(x, blocks.length);
      blocks.push({ is: "left", line: a[x] as Line, parts: [], notes: [] });
    } else alone("removed", a[x] as Line);
  };
  const oneNow = (y: number) => {
    const [from, line] = [movedFrom.get(y), b[y] as Line];
    if (from === undefined) {
      alone("added", line);
      return;
    }
    movedAt.set(from, blocks.length);
    const { notes = [] } = together([a[from] as Line], [line]) ?? {};
    blocks.push({ is: "moved", line, parts: [], notes });
  };

  let [x0, y0] = [0, 0];
  const range = (from: number, to: number) =>
    Array.from({ length: Math.max(0, to - from) }, (_, index) => from + index);
  /** What stands between two lines that are in both. */
  const gap = (x1: number, y1: number) => {
    if (x0 < x1 && y0 < y1) {
      const hasWords = (line: Line | undefined) => line !== undefined && bagOf(line).size > 0;
      const olds = range(x0, x1).filter((x) => !isLeft.has(x) && hasWords(a[x]));
      const nows = range(y0, y1).filter((y) => !movedFrom.has(y) && hasWords(b[y]));
      for (const { old, now } of alike(a, b, olds, nows)) {
        const block = together(
          old.map((x) => a[x] as Line),
          now.map((y) => b[y] as Line),
        );
        if (block === null) continue;
        range(x0, old[0] ?? x0).forEach(oneOld);
        range(y0, now[0] ?? y0).forEach(oneNow);
        blocks.push(block);
        count(block.parts);
        [x0, y0] = [(old.at(-1) ?? x0) + 1, (now.at(-1) ?? y0) + 1];
      }
    }
    range(x0, x1).forEach(oneOld);
    range(y0, y1).forEach(oneNow);
  };
  for (const [x, y] of pairs.sort((one, other) => one[0] - other[0])) {
    gap(x, y);
    const block = together([a[x] as Line], [b[y] as Line]);
    if (block !== null) {
      blocks.push(block);
      count(block.parts);
    }
    [x0, y0] = [x + 1, y + 1];
  }
  gap(a.length, b.length);

  for (const [from, left] of leftAt) {
    const moved = movedAt.get(from) ?? 0;
    blocks[left]?.notes.push(moved > left ? "It is further down now." : "It is further up now.");
    blocks[moved]?.notes.unshift(moved > left ? "It was further up." : "It was further down.");
  }

  // The rest of the chapter that the one text went into.
  const rest = part === "old" ? "added" : part === "now" ? "removed" : null;
  if (rest !== null && blocks.some(({ is }) => is !== rest)) {
    const first = blocks.findIndex(({ is }) => is !== rest);
    const last = blocks.findLastIndex(({ is }) => is !== rest);
    blocks.forEach((block, index) => {
      if (index >= first && index <= last) return;
      const words = wordsIn(block.line.text);
      if (rest === "added") added -= words;
      else removed -= words;
      blocks[index] = { is: "same", line: block.line, parts: [], notes: [], isAround: true };
    });
  }
  const changes = blocks.filter(
    ({ is }, index) => is !== "same" && (blocks[index - 1]?.is ?? "same") === "same",
  ).length;
  // Until one is accepted, a suggestion changes nothing in the text.
  const isOther = changes === 0 && part === null && !isSameText(plainOf(old), plainOf(now));
  const suggested = part === null ? suggestedIn(old, now) : null;
  return { blocks, added, removed, changes, isOther, suggested };
}

/** The suggested changes in a text, each as one string. */
function suggestionsOf(text: Doc): string[] {
  if (!JSON.stringify(text).includes('"suggestion"')) return [];
  try {
    return suggestionsIn(schema.nodeFromJSON(text)).map(({ id, by, gone, words }) =>
      JSON.stringify([id, by, gone, words]),
    );
  } catch {
    return []; // What this page cannot show is compared by its words alone.
  }
}

function suggestedIn(old: Doc, now: Doc): Comparison["suggested"] {
  const [were, are] = [suggestionsOf(old), suggestionsOf(now)];
  const isSame = were.length === are.length && were.every((one, index) => one === are[index]);
  return isSame ? null : { old: were.length, now: are.length };
}

// --- what is shown of it at first

export type Row =
  | { is: "change" | "same"; blocks: Block[] }
  /** Not shown until it is opened. `to` is the last heading in it. */
  | { is: "fold"; blocks: Block[]; paragraphs: number; to: string | null; isAround: boolean };

/** Of what did not change, only the lines next to a change are shown. */
export function rowsOf({ blocks }: Comparison): Row[] {
  const rows: Row[] = [];
  for (let from = 0; from < blocks.length;) {
    const isSame = blocks[from]?.is === "same";
    const isAround = blocks[from]?.isAround === true;
    let to = from + 1;
    while (
      to < blocks.length &&
      (blocks[to]?.is === "same") === isSame &&
      (blocks[to]?.isAround === true) === isAround
    )
      to += 1;
    const all = blocks.slice(from, to);
    const start = from === 0 || isAround ? 0 : 1;
    const end = to === blocks.length || isAround ? all.length : all.length - 1;
    const inside = all.slice(start, end);
    if (!isSame) rows.push({ is: "change", blocks: all });
    else if (inside.length < 2 && !isAround) rows.push({ is: "same", blocks: all });
    else {
      if (start > 0) rows.push({ is: "same", blocks: all.slice(0, start) });
      const last = inside.findLast(({ line }) => line.heading !== null);
      rows.push({
        ...{ is: "fold", blocks: inside, isAround, to: last?.line.text ?? null },
        paragraphs: inside.filter(({ line }) => line.kind === "paragraph").length,
      });
      if (end < all.length) rows.push({ is: "same", blocks: all.slice(end) });
    }
    from = to;
  }
  return rows;
}
