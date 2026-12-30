/** A made-up Word file for the tests, and a stand-in for the part of the server that has it. */

import type { Fields } from "../sources/types";
import type { Answer, Found, Import, Note, Work } from "./types";

const by = (given: string, family: string) => [{ given, family }];
const text = (words: string) => [{ type: "text" as const, text: words }];

export const work = (key: string, fields: Fields, more: Partial<Work> = {}): Work => ({
  ...{ key: key.padEnd(12, "0"), source_id: null, kind: "book", fields, origin: "footnote" },
  ...{ words: `${fields.title ?? ""}, as typed`, sure: true },
  ...more,
});
export const barns = work(
  "barns",
  { title: "Barns of the North", author: by("John", "Smith"), publisher: "Mill Press" },
  { origin: "bibliography", words: "Smith, John. Barns of the North. Mill Press." },
);
export const mills = work("mills", { title: "Mills", author: by("Ann", "Roe") }, { sure: false });
export const weirs = work("weirs", { title: "Weirs", author: by("Jane", "Doe") });

export const note = (
  id: string,
  piece: number,
  number: number,
  words: string,
  proposal: Partial<NonNullable<Note["proposal"]>> = {},
): Note => ({
  ...{ id: id.padEnd(12, "0"), piece, number, before: "The first barn", content: text(words) },
  suggested: null,
  proposal: { group: "matched", work: barns.key, locator: null, left_over: "", ...proposal },
});
const page = (value: string) => ({ type: "page" as const, value });

const counts = { footnotes: 3, sources_needed: 1, signs: 1, pictures: 1, suggestions: 0 };
export const found = (more: Partial<Found> = {}): Found => ({
  pieces: [
    {
      ...{ index: 0, place: "body", number: 1, title: "The first winter", words: 1200, counts },
      first_words: "It was cold.",
    },
    {
      ...{ index: 1, place: "body", number: 2, title: "", words: 300 },
      counts: { ...counts, sources_needed: 0 },
      first_words: "Nobody had asked.",
    },
  ],
  works: [barns, mills, weirs],
  notes: [
    note("one", 0, 1, "John Smith, Barns of the North, 45.", { locator: page("45") }),
    note("two", 0, 2, "Smith, Barns, 47.", { locator: page("47") }),
    note("three", 0, 3, "Roe, 9. She was there.", {
      ...{ group: "probable", work: mills.key, locator: page("9"), left_over: "She was there." },
    }),
    note("four", 1, 1, "Ibid.", { group: "unmatched", work: null, left_over: "Ibid." }),
    note("five", 1, 2, "I heard this from my father.", { group: "own_words", work: null }),
    note("six", 1, 3, "Smith, 50.", { locator: page("50") }),
  ],
  signs: [
    { mark_id: "signa0000000", piece: 0, before: "They came in", was: "## year ##" },
    { mark_id: "signb0000000", piece: 1, before: "The roof fell in", was: "##" },
  ],
  pictures: [
    {
      ...{ n: 0, piece: 0, caption: "The barn", credit: "Photo by Ann Roe" },
      ...{ can_be_shown: true, is_sharp: true },
    },
    { n: 1, piece: 1, caption: "", credit: "", can_be_shown: false, is_sharp: false },
  ],
  doubts: [
    { kind: "comment", words: "Ask Ruth about this", piece: 0 },
    { kind: "comment", words: "And this", piece: 1 },
    { kind: "something_new", words: "Words of it", piece: null },
  ],
  left_out: [{ kind: "contents", title: "Contents", words: "The first winter 1" }],
  kept: { index_marks: 12, links: 1 },
  answers: [],
  ...more,
});

export const sent = (more: Partial<Import> = {}): Import => ({
  ...{ id: 7, file_name: "My book.docx", bytes: 2_500_000, received: 2_500_000 },
  ...{ state: "ready", error: null, created_at: "2026-12-29T10:00:00Z", brought_in_at: null },
  stayed: [],
  ...more,
});

/** Answers as the server does, for fakeServer. What is wrong is refused by the real one only. */
export function importModel(now: Import | null = null, what: Found = found()) {
  const model = { now, found: what, asked: [] as Answer[][] };
  const routes: Record<string, object | ((body: unknown) => object | null)> = {
    "GET /sources": { edition: "18", sources: [] },
    "GET /imports/current": () => ({ import: model.now }),
    "GET /imports/7/found": () => model.found,
    "PUT /imports/7/answers": (body) => {
      const { answers } = body as { answers: Answer[] };
      model.asked.push(answers);
      const all = new Map(model.found.answers.map((one) => [`${one.kind} ${one.item}`, one]));
      for (const one of answers)
        if (one.value === null) all.delete(`${one.kind} ${one.item}`);
        else all.set(`${one.kind} ${one.item}`, one);
      model.found = { ...model.found, answers: [...all.values()] };
      return { answers: model.found.answers };
    },
    "POST /imports": (body) => {
      const { file_name, bytes } = body as { file_name: string; bytes: number };
      model.now = sent({ file_name, bytes, received: 0, state: "sending" });
      return model.now;
    },
    "POST /imports/7/discard": () => {
      model.now = null;
      return null;
    },
    "POST /imports/7/bring-in": () => {
      model.now = sent({ state: "brought_in", brought_in_at: "2026-12-29T11:00:00Z" });
      return { pieces: model.found.pieces.map(({ index, title }) => ({ id: index + 1, title })) };
    },
    "POST /imports/7/take-out": () => {
      model.now = sent();
      return { stayed: [] };
    },
  };
  return { model, routes };
}
