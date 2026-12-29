// Text and how it looks, and the way there from what citeproc puts out.
import type { Run } from "./types.ts";

type Look = Omit<Run, "text">;

// citeproc reads some characters in a source as its own: "<i>" in a title, "|" in a page, "$&" and
// "%%" anywhere. With "[" its own error texts begin. Each is given to it as a character for private use, and put back afterwards.
const SPECIAL = /[<>|\\$%[]/g;
// It also gives words capital letters, and so would change "</i>" into "</I>".
const TAG = /<[^<>]*>/g;
// In an address it would make curly quotation marks of straight ones.
const SPECIAL_IN_ADDRESS = /[<>|\\$%['"]/g;
// The "n" of "rock 'n' roll" stands between two apostrophes, not in quotation marks.
const APOSTROPHES = /(?<=[\s\p{L}])['‘’](n)['’](?=[\s\p{L}])/giu;
// citeproc keeps names as the keys of plain objects, which have a "constructor" of their own. With
// its last letter hidden it is a name like any other.
const OF_OBJECTS = new RegExp(Object.getOwnPropertyNames(Object.prototype).join("|"), "g");
const ASCII = /[\x20-\x7e]/g;

// U+E720 to U+E77E stand for the characters of ASCII. Before them are four of another use.
const PRIVATE = 0xe700;
/** Before a character for private use that someone typed: it stands for itself. */
const TYPED = "\ue700";
/** Where a citation begins that can begin with what the source is, such as "letter to". */
export const BEGINS = "\ue701";
/** A place in a source that is not printed. See notes.ts. */
export const NOWHERE = "\ue702";
const APOSTROPHE = "\ue703";

function hidden(character: string): string {
  return String.fromCharCode(PRIVATE + character.charCodeAt(0));
}

function withTyped(text: string): string {
  return text.replace(/[\ue700-\ue703\ue720-\ue77e]/g, `${TYPED}$&`);
}

/** Text for citeproc that prints as typed, with the quotation marks of good printing. */
export function guarded(text: string): string {
  return withTyped(text)
    .replace(OF_OBJECTS, (word) => word.slice(0, -1) + hidden(word.slice(-1)))
    .replace(TAG, (tag) => tag.replace(ASCII, hidden))
    .replace(SPECIAL, hidden)
    .replace(APOSTROPHES, (_, n: string) => `${APOSTROPHE}${hidden(n)}${APOSTROPHE}`);
}

/** Text for citeproc that prints exactly as typed, for addresses. */
export function guardedExactly(text: string): string {
  return withTyped(text).replace(SPECIAL_IN_ADDRESS, hidden);
}

/** Text in which citeproc can read nothing at all, not even a number. */
export function opaque(text: string): string {
  return withTyped(text).replace(ASCII, hidden);
}

function unguarded(text: string): string {
  return text.replace(
    /\ue700([\ue700-\ue77e])|[\ue701-\ue703\ue720-\ue77e]/g,
    (character, typed: string | undefined) => {
      if (typed !== undefined) return typed;
      if (character === APOSTROPHE) return "’";
      if (character === BEGINS || character === NOWHERE) return "";
      return String.fromCharCode(character.charCodeAt(0) - PRIVATE);
    },
  );
}

// The tags that our output format uses. See engine.ts.
const TAGS: Record<string, (look: Look) => Look> = {
  // A title in italics inside italics is set upright.
  i: ({ italic, ...look }) => (italic ? look : { ...look, italic: true }),
  noi: ({ italic, ...look }) => look,
  b: (look) => ({ ...look, bold: true }),
  nob: ({ bold, ...look }) => look,
  sc: (look) => ({ ...look, small_caps: true }),
  nosc: ({ small_caps, ...look }) => look,
  sup: ({ subscript, ...look }) => ({ ...look, superscript: true }),
  sub: ({ superscript, ...look }) => ({ ...look, subscript: true }),
  base: ({ superscript, subscript, ...look }) => look,
};

const LOOKS = ["italic", "bold", "small_caps", "superscript", "subscript"] as const;

function sameLook(a: Look, b: Look): boolean {
  return LOOKS.every((look) => a[look] === b[look]);
}

/** Without empty runs, and with one run where the look does not change. */
export function joined(runs: Run[]): Run[] {
  const result: Run[] = [];
  for (const run of runs) {
    const last = result.at(-1);
    if (run.text === "") continue;
    if (last && sameLook(last, run)) last.text += run.text;
    else result.push({ ...run });
  }
  return result;
}

/** Reads what citeproc put out in our format. */
export function fromTagged(tagged: string): Run[] {
  const runs: Run[] = [];
  const looks: Look[] = [{}];
  for (const [token, close, name] of tagged.trim().matchAll(/<(\/?)([a-z]+)>|[^<]+/g)) {
    if (name === undefined) {
      const text = token.replace(/&#(38|60|62);/g, (_, code: string) =>
        String.fromCharCode(Number(code)),
      );
      runs.push({ ...looks.at(-1), text: unguarded(text) });
    } else if (close === "/") {
      looks.pop();
    } else {
      const look = looks.at(-1) ?? {};
      looks.push(TAGS[name]?.(look) ?? look);
    }
  }
  return joined(runs);
}

export function plain(runs: Run[]): string {
  return runs.map((run) => run.text).join("");
}
