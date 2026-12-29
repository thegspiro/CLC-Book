// Text and how it looks, and the way there from what citeproc puts out.
import type { Run } from "./types.ts";

type Look = Omit<Run, "text">;

// citeproc reads some characters in a source as markup: "<i>" in a title, "|" in a page. Each is
// given to it as a character that Unicode keeps out of texts, and put back afterwards.
const MARKUP = "<>|\\";
// In an address citeproc would also make curly quotation marks of straight ones.
const EXACT = `${MARKUP}'"`;
const FIRST_STAND_IN = 0xfdd0;

function standIns(text: string, characters: string): string {
  return Array.from(text, (character) => {
    const at = characters.indexOf(character);
    return at < 0 ? character : String.fromCharCode(FIRST_STAND_IN + at);
  }).join("");
}

/** Text for citeproc that prints as typed, with the quotation marks of good printing. */
export function guarded(text: string): string {
  return standIns(text, MARKUP);
}

/** Text for citeproc that prints exactly as typed, for addresses. */
export function guardedExactly(text: string): string {
  return standIns(text, EXACT);
}

function unguarded(text: string): string {
  return text.replace(/[\uFDD0-\uFDD5]/g, (stand) =>
    EXACT.charAt(stand.charCodeAt(0) - FIRST_STAND_IN),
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
