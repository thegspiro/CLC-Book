import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { XmlNode } from "citeproc";
import { converted, NAMES } from "../styles/build.ts";
import { entries, learn, makeEngine } from "./engine.ts";
import { loadFormatter, NAME_FIELDS, TEXT_FIELDS } from "./index.ts";
import { cannotBeLookedUp, toItem } from "./item.ts";
import { BOATS, HOPE, INTERVIEW, marked, NEWSLETTER, person, RIVERS, source } from "./testing.ts";
import type { Edition, Fields, Kind } from "./types.ts";

function read(name: string): string {
  return readFileSync(new URL(`../styles/${name}`, import.meta.url), "utf8");
}

for (const [original, json] of NAMES) {
  void test(`${json} is what styles/build.ts makes of its original`, () => {
    assert.ok(read(json) === converted(original), "run: npm run styles");
  });
}

const formatter = await loadFormatter("18");

void test("what was cited is listed in order, without what nobody can look up", () => {
  const listed = formatter.bibliography(
    [5, 4, 2, 1, 1, 99],
    [INTERVIEW, RIVERS, HOPE, BOATS, NEWSLETTER],
  );
  assert.deepEqual(
    listed.map(({ id, runs }) => [id, marked(runs)]),
    [
      [1, "Doe, Ann. *A History of Rivers*. Example Press, 1987."],
      [4, "*River News*. September 1977."],
    ],
  );
});

void test("what is always listed is there, cited or not", () => {
  const always = [INTERVIEW, BOATS, HOPE].map((one) => ({ ...one, always_listed: true }));
  assert.deepEqual(
    formatter.bibliography([], [...always, RIVERS]).map(({ id }) => id),
    [5, 2, 3],
  );
});

void test("the 17th edition has a line for the same author again", async () => {
  const more = source(8, "book", { title: "Boats", author: [person("Ann", "Doe")] });
  const listed = (await loadFormatter("17")).bibliography([1, 8], [RIVERS, more]);
  assert.deepEqual(
    listed.map(({ runs }) => marked(runs)),
    ["Doe, Ann. *A History of Rivers*. Boston: Example Press, 1987.", "———. *Boats*. n.d."],
  );
});

void test("an empty bibliography", () => {
  assert.deepEqual(formatter.bibliography([], [RIVERS]), []);
});

// Our rule for what is left out stands for the one in the styles as they were published.
const KINDS: Kind[] = [
  "book",
  "chapter",
  "journal",
  "magazine",
  "newspaper",
  "letter",
  "sermon",
  "interview",
  "church_record",
  "archive",
  "website",
  "other",
];
const PUBLISHED: [Edition, string][] = [
  ["18", "chicago-notes-bibliography.json"],
  ["17", "chicago-notes-bibliography-17th-edition.json"],
];
for (const [edition, name] of PUBLISHED) {
  void test(`the published style of the ${edition}th edition leaves out the same`, () => {
    const base: Fields = { title: "Our Story", author: [person("Ann", "Doe")] };
    const variants: Fields[] = [
      base,
      ...TEXT_FIELDS.map((field) => ({ ...base, [field]: "https://example.org" })),
      ...NAME_FIELDS.map((field) => ({ ...base, [field]: [person("Bob", "Roe")] })),
      { ...base, issued: { "date-parts": [[1987]] }, accessed: { "date-parts": [[1987]] } },
    ];
    const sources = KINDS.flatMap((kind) => variants.map((fields) => ({ kind, fields }))).map(
      ({ kind, fields }, at) => source(at + 1, kind, fields),
    );
    const items = new Map(sources.map((one) => [String(one.id), toItem(one, String(one.id))]));
    const published = JSON.parse(read(name)) as XmlNode;
    const locale = JSON.parse(read("locales-en-US.json")) as XmlNode;
    const engine = makeEngine(published, locale, items);
    learn(engine, [...items.keys()]);
    const listed = new Set(entries(engine).map(([id]) => Number(id)));
    const out = sources.filter((one) => cannotBeLookedUp(one, edition));
    assert.ok(out.length > 0 && listed.size > 0);
    for (const one of sources) {
      assert.equal(listed.has(one.id), !out.includes(one), JSON.stringify(one));
    }
  });
}
