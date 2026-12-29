// Whatever the server keeps can be printed. What it takes: server/clcbook/sources/fields.py.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DATE_FIELDS, FIELDS_OF, loadFormatter, NAME_FIELDS, plain, TEXT_FIELDS } from "./index.ts";
import { cite, note, RIVERS, source } from "./testing.ts";
import type { CslDate, Fields, Kind, LocatorType, Name, Source } from "./types.ts";

let seed = 20;
function below(count: number): number {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return (seed >> 8) % count;
}
function one<T>(from: readonly T[]): T {
  return from[below(from.length)] as T;
}

const KINDS = Object.keys(FIELDS_OF) as Kind[];
const TEXTS = [
  ...[
    "River",
    "a",
    "3",
    "3-4",
    "IV",
    "12, 14 & 16",
    "2nd",
    "vol. 2",
    "–",
    "...",
    "?",
    "“",
    "'",
    '"',
  ],
  ...[
    "<i>",
    "</i>",
    "<b>x",
    "&amp;",
    "$&",
    "%%STRING%%",
    "\\",
    "|",
    "||",
    "{",
    "[1]",
    "(",
    "\ue701",
  ],
  ...[
    "שלום",
    "Λόγος",
    "王",
    "𐤀",
    "\u202e",
    "\u200b",
    "e\u0301",
    "constructor",
    "__proto__",
    "10.1000/<1>",
  ],
  ...["Rivers: a <i>'big'</i> history of \"boats\"", "river ".repeat(300)],
];
const DATES: CslDate[] = [
  ...[[1987], [1987, 6], [1987, 6, 14], [1, 1, 1], [9999, 12, 31], [45]].map((part) => ({
    "date-parts": [part],
  })),
  ...[
    [[1998, 5], [1998]],
    [[1998], [1998, 5]],
    [[1998, 5, 3], [1999]],
    [
      [1998, 5, 3],
      [1998, 5],
    ],
    [[1998], [1998]],
    [[1], [9999, 1, 1]],
  ].map((parts) => ({ "date-parts": parts })),
  { literal: "about <i>then" },
  { literal: "?" },
];

function text(): string {
  return Array.from({ length: 1 + below(3) }, () => one(TEXTS)).join(one([" ", "", ", "]));
}

function name(): Name {
  const parts: Name = one([{ family: text() }, { given: text() }, { literal: text() }]);
  if (parts.literal !== undefined) return parts;
  for (const part of ["given", "suffix", "non-dropping-particle", "dropping-particle"] as const) {
    if (below(3) === 0) parts[part] = text();
  }
  return parts;
}

function date(): CslDate {
  const found = one(DATES);
  if ("literal" in found) return found;
  return {
    ...found,
    ...(below(3) === 0 ? { season: 1 + below(4) } : {}),
    ...(below(3) === 0 ? { circa: true } : {}),
  };
}

function stored(id: number): Source {
  const fields: Fields = {};
  const often = 2 + below(8);
  for (const field of TEXT_FIELDS) {
    if (below(often) === 0) fields[field] = field === "URL" ? `https://${text()}` : text();
  }
  for (const field of NAME_FIELDS) {
    if (below(often) === 0) fields[field] = Array.from({ length: 1 + below(5) }, name);
  }
  for (const field of DATE_FIELDS) if (below(often) === 0) fields[field] = date();
  if (below(20) === 0) fields.author = Array.from({ length: 90 }, name);
  if (Object.keys(fields).length === 0) fields.title = text();
  return source(id, one(KINDS), fields, below(2) === 0);
}

const LOCATORS: LocatorType[] = ["page", "time", "chapter", "section", "number", "volume"];

for (const edition of ["18", "17"] as const) {
  void test(`random sources and places in them, in the ${edition}th edition`, async () => {
    const formatter = await loadFormatter(edition);
    const sources = Array.from({ length: 120 }, (_, at) => stored(at + 1));
    const cites = [...sources, ...sources].map(({ id }) => ({
      ...cite(id, below(2) === 0 ? text() : undefined, { type: one(LOCATORS) }),
      ...{ prefix: one(["", "", text()]), suffix: one(["", "", text()]) },
    }));
    const notes = formatter.chapter(
      cites.map((part) => note(part)),
      sources,
    );
    const entries = formatter.bibliography(
      sources.map(({ id }) => id),
      sources,
    );
    assert.ok(entries.length > 60);
    for (const [at, runs] of [...notes, ...entries].map((made) => made.runs).entries()) {
      const words = plain(runs);
      const from = JSON.stringify([cites[at], sources[at % sources.length]]);
      assert.notEqual(words.trim(), "", from);
      assert.doesNotMatch(words, /CSL STYLE|NO_PRINTED/, from);
    }
  });
}

void test("a source of only a quotation mark is printed", async () => {
  const formatter = await loadFormatter("18");
  const quote = source(1, "magazine", { editor: [{ family: '"' }] });
  assert.equal(plain(formatter.preview(quote).later), '“".”');
});

void test("a source that citeproc cannot print is its title, and the rest goes on", async () => {
  const formatter = await loadFormatter("18");
  // The server would refuse this one. No source that it takes is known to fail.
  const broken = source(2, "book", {
    title: "Lakes <i>",
    issued: { "date-parts": [["x"]], season: {} } as unknown as CslDate,
    author: [null as unknown as Name],
  });
  const [first, second] = formatter.chapter([note(cite(2, "5")), note(cite(1))], [RIVERS, broken]);
  assert.equal(plain(first?.runs ?? []), "“Lakes <i>,” 5.");
  assert.equal(plain(second?.runs ?? []), "Ann Doe, A History of Rivers (Example Press, 1987).");
  assert.equal(plain(formatter.preview(broken).full), "“Lakes <i>.”");
  assert.deepEqual(
    formatter
      .bibliography([1, 2], [RIVERS, { ...broken, always_listed: true }])
      .map(({ id }) => id),
    [1, 2],
  );
});
