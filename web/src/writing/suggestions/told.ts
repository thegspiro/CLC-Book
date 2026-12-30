/**
 * What a suggestion changes, in words. Some of it can hardly be seen in the text, such as a space,
 * a comma, or only italics, so each of these has a name here.
 */

import type { NoteRun } from "../notes/words";
import { wordsOf } from "../notes/words";
import type { Suggestion } from "./suggestion";

/** A piece of the sentence. What goes and what comes is told apart also for the eye. */
export interface Told {
  text: string;
  is?: "gone" | "new";
}

const signs: Record<string, [one: string, more: string]> = {
  " ": ["a space", "spaces"],
  "\u00a0": ["a space that keeps words together", "spaces that keep words together"],
  ",": ["a comma", "commas"],
  ".": ["a period", "periods"],
  ";": ["a semicolon", "semicolons"],
  ":": ["a colon", "colons"],
  "?": ["a question mark", "question marks"],
  "!": ["an exclamation mark", "exclamation marks"],
  "-": ["a hyphen", "hyphens"],
  "–": ["a short dash", "short dashes"],
  "—": ["a long dash", "long dashes"],
  "…": ["an ellipsis", "ellipses"],
  '"': ["a straight quotation mark", "straight quotation marks"],
  "“": ["an opening quotation mark", "opening quotation marks"],
  "”": ["a closing quotation mark", "closing quotation marks"],
  "'": ["a straight apostrophe", "straight apostrophes"],
  "‘": ["an opening single quotation mark", "opening single quotation marks"],
  "’": ["an apostrophe", "apostrophes"],
};

/** The names of the signs, or null if there are words in it, or more signs than are easy to hear. */
function named(text: string): string | null {
  const groups = text.match(/(.)\1*/gsu) ?? [];
  if (groups.length === 0 || groups.length > 3) return null;
  const names = groups.map((group) => {
    const [first = ""] = Array.from(group);
    const own = signs[first];
    if (own === undefined) return null;
    return group.length === first.length ? own[0] : `${group.length / first.length} ${own[1]}`;
  });
  if (names.includes(null)) return null;
  const last = names.pop() ?? "";
  return names.length === 0 ? last : `${names.join(", ")} and ${last}`;
}

/** So much of a long one is said at its start, and as much at its end. */
const EDGE = 30;
/** Cut between words if there is a space so near, and else within one. */
const NEAR = 12;
function short(text: string): string {
  const letters = Array.from(text);
  if (letters.length <= 2 * EDGE + 10) return text;
  const from = letters.lastIndexOf(" ", EDGE);
  const to = letters.indexOf(" ", letters.length - EDGE - 1);
  const start = letters.slice(0, from >= EDGE - NEAR ? from : EDGE).join("");
  const isNear = to !== -1 && to <= letters.length - EDGE + NEAR;
  const end = letters.slice(isNear ? to : -EDGE).join("");
  return `${start.trimEnd()} … ${end.trimStart()}`;
}

/** Bold and italics, where they are other ones than before. */
function looks(gone: readonly NoteRun[], words: readonly NoteRun[]): string[] {
  return (["bold", "italic"] as const).flatMap((style) => {
    const name = style === "bold" ? "in bold" : "in italics";
    const has = (run: NoteRun) => run[style] === true;
    if (!words.some(has)) return gone.some(has) ? [`no longer ${name}`] : [];
    if (!words.every(has)) return [`partly ${name}`];
    return gone.length > 0 && gone.every(has) ? [] : [name];
  });
}

const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function tellOf(
  suggestion: Pick<Suggestion, "gone" | "words" | "before" | "after">,
): Told[] {
  const { gone, words, before, after } = suggestion;
  const [old, now] = [wordsOf(gone), wordsOf(words)];
  if (old === "" && now === "") return [{ text: "Nothing is different" }];
  const quoted = (text: string, is: "gone" | "new"): Told[] => [
    { text: `“${before}` },
    ...(text === "" ? [] : [{ text: short(text), is }]),
    { text: `${after}”` },
  ];
  const look = looks(gone, words);
  if (old === now) {
    const name = named(old);
    return joined([
      { text: name === null ? `“${short(old)}”` : upper(name) },
      { text: ` ${look.join(", ")}` },
    ]);
  }
  const more = words.length === 0 ? [] : look.map((one) => ({ text: `, ${one}` }));
  const isPart = before + after !== "";
  /** A sign by its name, and words as they are. */
  const said = (text: string, is: "gone" | "new"): Told[] => {
    const name = named(text);
    return name === null ? quoted(text, is) : [{ text: name }];
  };
  if (isPart || (old !== "" && now !== "")) {
    const isTrimmed = !isPart && trimmed(old) !== trimmed(now);
    const [from, to] = isTrimmed
      ? [said(trimmed(old), "gone"), said(trimmed(now), "new")]
      : [quoted(old, "gone"), quoted(now, "new")];
    const [first, ...rest] = from;
    if (first !== undefined) rest.unshift({ ...first, text: upper(first.text) });
    return joined([...rest, { text: " becomes " }, ...to, ...more]);
  }
  return now === ""
    ? joined([{ text: "Take out " }, ...said(trimmed(old), "gone")])
    : joined([{ text: "Put in " }, ...said(trimmed(now), "new"), ...more]);
}

/** Words without the spaces around them, which go or come with them. */
const trimmed = (text: string) => (named(text) === null && text.trim() !== "" ? text.trim() : text);

/** Without empty pieces, and with plain ones in one. */
function joined(all: readonly Told[]): Told[] {
  const made: Told[] = [];
  for (const one of all) {
    const last = made.at(-1);
    if (one.text === "") continue;
    if (last !== undefined && last.is === undefined && one.is === undefined) last.text += one.text;
    else made.push({ ...one });
  }
  return made;
}
