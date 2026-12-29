// What the tests share. Every person, church, place, and title in them is made up.
import type { Fields, Footnote, Kind, Locator, Name, Part, Run, Source } from "./types.ts";

/** The text with *italics* and **bold** marked. */
export function marked(runs: Run[]): string {
  return runs
    .map(({ text, italic, bold }) => {
      const sign = `${bold ? "**" : ""}${italic ? "*" : ""}`;
      return `${sign}${text}${Array.from(sign).reverse().join("")}`;
    })
    .join("");
}

export function person(given: string, family: string): Name {
  return { given, family };
}

export function on(...parts: number[]): { "date-parts": number[][] } {
  return { "date-parts": [parts] };
}

export function source(id: number, kind: Kind, fields: Fields, always_listed = false): Source {
  return { id, kind, fields, always_listed };
}

export function cite(source_id: number, page?: string, more: Partial<Locator> = {}): Part {
  const locator = page === undefined ? null : { type: "page" as const, value: page, ...more };
  return { type: "source", source_id, locator, prefix: "", suffix: "" };
}

export function words(text: string, ...marks: string[]): Part {
  const node = { type: "text" as const, text };
  return {
    type: "words",
    content: [marks.length > 0 ? { ...node, marks: marks.map((type) => ({ type })) } : node],
  };
}

export function note(...parts: Part[]): Footnote {
  return { id: "a1b2c3d4e5f6", unsure: false, parts };
}

export const RIVERS = source(1, "book", {
  title: "A History of Rivers",
  author: [person("Ann", "Doe")],
  publisher: "Example Press",
  "publisher-place": "Boston",
  issued: on(1987),
});
export const HOPE = source(2, "sermon", {
  title: "On Hope",
  author: [person("Cal", "Poe")],
  issued: on(1985, 4, 7),
});
export const BOATS = source(3, "book", {
  title: "Boats",
  author: [person("Bob", "Roe")],
  issued: on(1990),
});
export const NEWSLETTER = source(4, "magazine", {
  "container-title": "River News",
  issued: on(1977, 9),
});
export const INTERVIEW = source(5, "interview", {
  author: [person("Eve", "Moe")],
  interviewer: [person("Ann", "Doe")],
  issued: on(2020, 5, 6),
});
