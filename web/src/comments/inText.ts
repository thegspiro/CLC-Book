/**
 * Where the words of a comment stand in the chapter as it is now. A guest has read a copy: it may
 * be older, it can be only one section of the chapter, and people can have other names in it.
 */

import type { Node } from "@tiptap/pm/model";
import { extent, find } from "../reading/comments/places";
import { endIn } from "../subjects/search";
import type { Subject } from "../subjects/types";
import { spoken, turned } from "../subjects/words";
import { positionOf } from "../writing/reading";
import { tagMarks } from "../writing/tags/reading";
import type { TagAttrs } from "../writing/tags/shape";
import type { GuestComment } from "./types";

export interface Range {
  from: number;
  to: number;
}

/** A text as one string, and for each unit of it where in the document it begins and ends. */
interface Said {
  text: string;
  spots: Range[];
}

/** Null if they are not in it any more. */
export function wordsInText(
  doc: Node,
  comment: GuestComment,
  subjects: readonly Subject[],
): Range | null {
  const names = publishedNames(subjects);
  const asItIs = look(doc, comment, (words) => [{ words, from: 0, to: words.length }]);
  if (names.size === 0) return asItIs;
  // As it would be published now. A name can be newer than the copy, so what stands around tells.
  const published = look(doc, comment, asPublished(subjects, names));
  return published !== null && published.agrees >= (asItIs?.agrees ?? 0) ? published : asItIs;
}

/** Where they are, and how many characters around them are as the guest saw them. */
interface Hit extends Range {
  agrees: number;
}

function look(doc: Node, comment: GuestComment, say: Say): Hit | null {
  const { text, spots } = saidIn(doc, say);
  const { words, before, after, part } = comment;
  const heading_id = part?.heading_id ?? null;
  const first = heading_id === null ? 0 : startOf(doc, heading_id, spots);
  const place = first + (comment.place ?? 0);
  const at = find(text, { words, before, after, place });
  const end = at === null ? null : extent(text, words, at);
  const head = at === null ? undefined : spots[at];
  const tail = end === null ? undefined : spots[end - 1];
  if (at === null || end === null || head === undefined || tail === undefined) return null;
  const agrees =
    alike(backwards(before), backwards(text.slice(0, at))) +
    alike(evened(after), evened(text.slice(end)));
  return { from: head.from, to: tail.to, agrees };
}

const evened = (words: string) => Array.from(words.slice(0, NEAR).replace(/\s+/g, " "));
const backwards = (words: string) => Array.from(words.slice(-NEAR).replace(/\s+/g, " ")).reverse();
/** Enough for what is kept of each side, also with more spaces between the words. */
const NEAR = 240;

function alike(one: readonly string[], other: readonly string[]): number {
  const end = one.findIndex((character, index) => character !== other[index]);
  return end < 0 ? one.length : end;
}

/** The server takes no longer title than this: TITLE_LENGTH in writing/headings.py. */
const TITLE_LENGTH = 300;

/** Where the text of a section begins, as readers have it: without its heading, which is the title
 * of the page. Only one that is too long for a title is in the text as well. */
function startOf(doc: Node, heading_id: string, spots: readonly Range[]): number {
  const heading = positionOf(doc, heading_id);
  const node = heading === null ? null : doc.nodeAt(heading);
  if (heading === null || node === null) return 0;
  if (Array.from(node.textContent.trim()).length > TITLE_LENGTH)
    return Math.max(
      spots.findIndex(({ from }) => from > heading),
      0,
    );
  const line = spots.findIndex(({ from }) => from >= heading + node.nodeSize);
  return line < 0 ? spots.length : line + 1; // after the line break
}

// --- the text, as it is counted in reading/comments/places.ts

/** Words that have the same tags, in pieces that each stand for some of them. */
type Say = (words: string, tags: readonly TagAttrs[]) => (Range & { words: string })[];

function saidIn(doc: Node, say: Say): Said {
  let text = "";
  const spots: Range[] = [];
  const add = (words: string, from: number, to: number) => {
    text += words;
    // What stands there as it is has a place for each unit, and another name only one for all.
    for (let at = 0; at < words.length; at++)
      spots.push(
        words.length === to - from ? { from: from + at, to: from + at + 1 } : { from, to },
      );
  };
  let isFirst = true;
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return true;
    if (!isFirst) add("\n", pos, pos + 1);
    isFirst = false;
    for (const run of runsOf(block)) {
      const start = pos + 1 + run.offset;
      if (run.tags === null) add("\n", start, start + 1);
      else
        for (const { words, from, to } of say(run.words, run.tags))
          add(words, start + from, start + to);
    }
    return false;
  });
  return { text, spots };
}

interface Run {
  words: string;
  /** Null for a line break. */
  tags: TagAttrs[] | null;
  offset: number;
}

/** A name can be partly bold, so what has the same tags and stands together is one. */
function runsOf(block: Node): Run[] {
  const runs: Run[] = [];
  block.forEach((node, offset) => {
    if (node.type.name === "hardBreak") runs.push({ words: "", tags: null, offset });
    if (!node.isText) return;
    const words = node.text ?? "";
    const tags = tagMarks(node).map(({ attrs }) => attrs as TagAttrs);
    const last = runs.at(-1);
    const isSame =
      last?.tags?.map(({ id }) => id).join(" ") === tags.map(({ id }) => id).join(" ") &&
      last.offset + last.words.length === offset;
    if (isSame) last.words += words;
    else runs.push({ words, tags, offset });
  });
  return runs;
}

// --- published names: the usual ways of server/clcbook/subjects/published.py

/** For each person who has one, the real names with what stands for them. */
type Names = Map<number, Map<string, string>>;

function publishedNames(subjects: readonly Subject[]): Names {
  const all: Names = new Map();
  for (const { id, name, published = "", others, merged_into } of subjects) {
    if (published === "" || merged_into !== null) continue;
    const given = others.flatMap((one): [string, string][] =>
      one.published ? [[one.name, one.published]] : [],
    );
    const pairs: [string, string][] = [[name, published], ...given];
    const ways = new Map<string, string>();
    const add = (real: string, other: string) => {
      if (real.length > 1 && !ways.has(real)) ways.set(real, other);
    };
    for (const [real, other] of pairs) {
      add(real, other);
      add(spoken(real), spoken(other));
    }
    for (const [real, other] of pairs) {
      const [is, was] = [partsOf(other), partsOf(real)];
      const last = is.last || is.first;
      if (was.last !== "") {
        add(`${was.given} ${was.last}`, `${is.given} ${is.last}`.trim());
        add(`${was.first} ${was.last}`, `${is.first} ${is.last}`.trim());
        const short = is.last === "" ? is.first : ` ${is.last}`;
        const [middle] = was.given.split(/\s+/).slice(1);
        if (middle !== undefined) {
          add(`${was.first} ${middle.charAt(0)}. ${was.last}`, `${is.first} ${is.last}`.trim());
          add(
            `${initials(was.given)} ${was.last}`,
            is.last === "" ? short : initials(is.given) + short,
          );
        }
        add(
          `${was.first.charAt(0)}. ${was.last}`,
          is.last === "" ? short : `${is.first.charAt(0)}.${short}`,
        );
        add(was.last, last);
        add(plural(was.last), plural(last));
      }
      add(was.given, is.given);
      add(was.first, is.first);
      if (was.last !== "" && was.given !== was.first) add(initials(was.given), initials(is.given));
    }
    all.set(id, ways);
  }
  return all;
}

function partsOf(name: string) {
  const listed = spoken(name) === name ? turned(name) : name;
  const [last = "", given = ""] = listed.split(",").map((part) => part.trim());
  const isListed = given !== "" && spoken(listed) !== listed;
  const first = isListed ? given : name;
  return { given: first, first: first.split(/\s+/)[0] ?? "", last: isListed ? last : "" };
}

const initials = (given: string) =>
  given
    .split(/\s+/)
    .map((word) => `${word.charAt(0)}.`)
    .join("");
const plural = (name: string) => `${name}${/(?:s|x|z|ch|sh)$/i.test(name) ? "es" : "s"}`;
const escaped = (words: string) => words.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

function asPublished(subjects: readonly Subject[], names: Names): Say {
  return (words, tags) => {
    const ways = tags.flatMap(({ subject_id }) => {
      const id = endIn(subjects, subject_id)?.id;
      return [...((id === undefined ? undefined : names.get(id)) ?? [])];
    });
    if (ways.length === 0) return [{ words, from: 0, to: words.length }];
    const said = new Map(ways);
    // The longest first, as "Tom Avery" is not "Tom" and "Avery".
    const longest = [...said.keys()].sort((a, b) => b.length - a.length).map(escaped);
    const pattern = new RegExp(
      `(?<![\\p{L}\\p{N}])(?:${longest.join("|")})(?![\\p{L}\\p{N}])`,
      "gu",
    );
    const pieces: ReturnType<Say> = [];
    let from = 0;
    const until = (to: number) => {
      if (to > from) pieces.push({ words: words.slice(from, to), from, to });
    };
    for (const { index, 0: name } of words.matchAll(pattern)) {
      until(index);
      from = index + name.length;
      pieces.push({ words: said.get(name) ?? name, from: index, to: from });
    }
    until(words.length);
    return pieces;
  };
}
