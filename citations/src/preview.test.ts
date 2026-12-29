import assert from "node:assert/strict";
import { test } from "node:test";
import { DATE_FIELDS, loadFormatter, NAME_FIELDS, plain, TEXT_FIELDS } from "./index.ts";
import { HOPE, INTERVIEW, marked, NEWSLETTER, on, person, RIVERS, source } from "./testing.ts";
import type { Fields, Kind, Name, Source } from "./types.ts";

const formatter = await loadFormatter("18");
const seventeenth = await loadFormatter("17");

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

function shown(from: Source, by = formatter): string[] {
  const { full, later, entry } = by.preview(from);
  return [full, later, entry].map(marked);
}

void test("a book", () => {
  assert.deepEqual(shown(RIVERS), [
    "Ann Doe, *A History of Rivers* (Example Press, 1987).",
    "Doe, *A History of Rivers*.",
    "Doe, Ann. *A History of Rivers*. Example Press, 1987.",
  ]);
  assert.equal(formatter.preview(RIVERS).left_out, false);
});

void test("the 17th edition names the place", () => {
  assert.deepEqual(shown(RIVERS, seventeenth), [
    "Ann Doe, *A History of Rivers* (Boston: Example Press, 1987).",
    "Doe, *A History of Rivers*.",
    "Doe, Ann. *A History of Rivers*. Boston: Example Press, 1987.",
  ]);
});

// Further on it has its month too if there are more of that name: see chapter.test.ts.
void test("a newsletter with a name and a month", () => {
  assert.deepEqual(shown(NEWSLETTER), [
    "*River News*, September 1977.",
    "*River News*.",
    "*River News*. September 1977.",
  ]);
});

void test("an interview is left out unless it is always listed", () => {
  assert.deepEqual(shown(INTERVIEW), [
    "Eve Moe, interview by Ann Doe, May 6, 2020.",
    "Moe, interview.",
    "Moe, Eve. Interview by Ann Doe. May 6, 2020.",
  ]);
  assert.equal(formatter.preview(INTERVIEW).left_out, true);
  assert.equal(formatter.preview({ ...INTERVIEW, always_listed: true }).left_out, false);
});

void test("a sermon is left out in the 18th edition only", () => {
  assert.equal(formatter.preview(HOPE).left_out, true);
  assert.equal(seventeenth.preview(HOPE).left_out, false);
});

void test("a letter in an archive", () => {
  const letter = source(1, "letter", {
    author: [person("Eve", "Moe")],
    recipient: [person("Ann", "Doe")],
    issued: on(1980, 2, 3),
    archive: "River Church Archive",
    archive_location: "box 2, folder 4",
  });
  assert.deepEqual(shown(letter), [
    "Eve Moe, letter to Ann Doe, February 3, 1980, box 2, folder 4, River Church Archive.",
    "Moe, letter to Doe, February 3, 1980.",
    "Moe, Eve. Letter to Ann Doe. February 3, 1980. Box 2, folder 4. River Church Archive.",
  ]);
  assert.equal(formatter.preview(letter).left_out, false);
});

void test("a letter without a writer begins with a capital letter, also later", () => {
  const letter = source(1, "letter", { recipient: [person("Ann", "Doe")] });
  assert.deepEqual(shown(letter).slice(0, 2), ["Letter to Ann Doe.", "Letter to Doe."]);
});

void test("a website with only an address has its host for a title", () => {
  assert.deepEqual(shown(source(1, "website", { URL: "https://example.org/our-story?a=1" })), [
    "“example.org,” https://example.org/our-story?a=1.",
    "“example.org.”",
    "“example.org.” https://example.org/our-story?a=1.",
  ]);
});

void test("titles are printed as they were typed", () => {
  const titles: [string, string][] = [
    ["No <i>Date</i> & Co", "No <i>Date</i> & Co"],
    ['<span class="nocase">River</span> &amp; <b', '<span class="nocase">River</span> &amp; <b'],
    ["Cost: $& and $1 of 100%, %%STRING%%", "Cost: $& and $1 of 100%, %%STRING%%"],
    ["A | B \\ C  D²", "A | B \\ C  D²"],
    ["שלום עולם", "שלום עולם"],
    ["Λόγος", "Λόγος"],
    // Quotation marks and apostrophes are those of good printing.
    ['The "Big" River', "The “Big” River"],
    ["The “Big” River", "The “Big” River"],
    ["Eve's River", "Eve’s River"],
  ];
  for (const [typed, printed] of titles) {
    const book = source(1, "book", { title: typed, author: [person("Ann", "Doe")] });
    const { full, later, entry } = formatter.preview(book);
    for (const runs of [full, later, entry]) {
      assert.equal(runs.find((run) => run.italic)?.text, printed);
    }
  }
});

void test("quotation marks inside a title in quotation marks are single", () => {
  const article = source(1, "journal", { title: 'On "Boats"', "container-title": "Rivers" });
  assert.equal(shown(article)[0], "“On ‘Boats,’” *Rivers*, n.d.");
});

void test("names and an address are printed as they were typed", () => {
  const page = source(1, "website", {
    title: "Boats",
    author: [{ literal: "Boats & <Sons>" }, { given: "Plato" }],
    URL: 'https://example.org/what\'s-new?a=1&b="2"',
  });
  assert.equal(
    shown(page)[0],
    'Boats & <Sons> and Plato, “Boats,” https://example.org/what\'s-new?a=1&b="2".',
  );
});

void test("every kind reads well with nothing but a title, and nothing but a name", () => {
  const titled = Object.fromEntries(
    KINDS.map((kind) => [kind, shown(source(1, kind, { title: "Our Story" })).slice(0, 2)]),
  );
  const undated = ["*Our Story*, n.d.", "*Our Story*."];
  assert.deepEqual(titled, {
    book: ["*Our Story* (n.d.).", "*Our Story*."],
    chapter: ["*Our Story* (n.d.).", "*Our Story*."],
    journal: undated,
    magazine: undated,
    newspaper: undated,
    letter: ["“Our Story,” letter.", "“Our Story.”"],
    sermon: ["“Our Story,” sermon, n.d.", "“Our Story.”"],
    interview: ["“Our Story.”", "“Our Story.”"],
    church_record: ["“Our Story,” n.d.", "“Our Story.”"],
    archive: ["“Our Story,” unpublished manuscript, n.d.", "“Our Story.”"],
    website: ["“Our Story.”", "“Our Story.”"],
    other: ["“Our Story,” n.d.", "“Our Story.”"],
  });
  const named = Object.fromEntries(
    KINDS.map((kind) => [
      kind,
      shown(source(1, kind, { author: [person("Ann", "Doe")] })).slice(0, 2),
    ]),
  );
  assert.deepEqual(named, {
    book: ["Ann Doe, (n.d.).", "Doe."],
    chapter: ["Ann Doe, (n.d.).", "Doe."],
    journal: ["Ann Doe, n.d.", "Doe."],
    magazine: ["Ann Doe, n.d.", "Doe."],
    newspaper: ["Ann Doe, n.d.", "Doe."],
    letter: ["Ann Doe, letter.", "Doe, letter."],
    sermon: ["Ann Doe, sermon, n.d.", "Doe, sermon."],
    interview: ["Ann Doe.", "Doe, interview."],
    church_record: ["Ann Doe, n.d.", "Doe."],
    archive: ["Ann Doe, unpublished manuscript.", "Doe, unpublished manuscript."],
    website: ["Ann Doe.", "Doe."],
    other: ["Ann Doe, n.d.", "Doe."],
  });
});

void test("no kind with any one field prints an error or nothing", () => {
  const alone: Fields[] = [
    {},
    { URL: "not an address" },
    ...TEXT_FIELDS.map((field) => ({ [field]: field === "URL" ? "https://example.org" : "Xyz" })),
    ...NAME_FIELDS.map((field) => ({ [field]: [person("Ann", "Doe")] })),
    ...DATE_FIELDS.map((field) => ({ [field]: on(1987) })),
    // As a form has them that nobody has filled in.
    { title: " ", author: [{ family: "", given: " " }], issued: { "date-parts": [] } },
    { issued: { literal: "" }, author: [] },
  ];
  for (const by of [formatter, seventeenth]) {
    for (const kind of KINDS) {
      for (const fields of alone) {
        const { full, later, entry } = by.preview(source(1, kind, fields));
        for (const text of [full, later, entry].map(plain)) {
          assert.match(text, /[a-z]/i, `${kind} ${JSON.stringify(fields)}`);
          assert.doesNotMatch(text, /error|printed_?form/i, `${kind} ${JSON.stringify(fields)}`);
        }
      }
    }
  }
});

void test("a preview does not depend on the ones before it", () => {
  const before = shown(RIVERS);
  shown({ ...RIVERS, fields: { ...RIVERS.fields, author: [person("Bob", "Doe")] } });
  assert.deepEqual(shown(RIVERS), before);
});

void test("only what the kind prints is printed", () => {
  const fields = {
    ...RIVERS.fields,
    archive: "River Church Archive",
    recipient: [person("Bob", "Roe")],
  };
  assert.deepEqual(shown({ ...RIVERS, fields }), shown(RIVERS));
  const letter = source(1, "letter", { author: [person("Ann", "Doe")], number: "7" });
  assert.equal(formatter.preview(letter).left_out, true);
  // Its form does not ask for a translator, but one that is there is worth printing.
  const page = source(1, "website", { title: "Boats", translator: [person("Bob", "Roe")] });
  assert.equal(shown(page)[0], "Bob Roe, trans., “Boats.”");
  // Something is always printed.
  assert.equal(shown(source(1, "book", { "container-title": "River News" }))[1], "*River News*.");
});

void test("names without a family name lose nothing", () => {
  const by = (name: Name) => shown(source(1, "book", { title: "Rivers", author: [name] }))[0];
  assert.equal(by({ given: "John Paul", suffix: "II" }), "John Paul II, *Rivers* (n.d.).");
  assert.equal(
    by({ given: "Ludwig", "non-dropping-particle": "van" }),
    "Ludwig van, *Rivers* (n.d.).",
  );
});

void test("characters for private use, final tags, and apostrophes", () => {
  const titles: [string, string][] = [
    ["\ue701\ue700 Rivers \ue73c\ue702\ue703", "\ue701\ue700 Rivers \ue73c\ue702\ue703"],
    ["The <i>River</i>", "The <i>River</i>"],
    ["The River</i>", "The River</i>"],
    ["Rock 'n' Roll", "Rock ’n’ Roll"],
    ["The rock ‘n’ roll", "The Rock ’n’ Roll"],
    ["A 'big' river", "A “Big” River"],
  ];
  for (const [typed, printed] of titles) {
    const { full, entry } = formatter.preview(source(1, "book", { title: typed }));
    for (const runs of [full, entry]) assert.equal(runs[0]?.text, printed);
  }
});

void test("a range with ends that are not as exact as each other", () => {
  const on = (...parts: number[][]) =>
    shown(source(1, "magazine", { title: "Rivers", issued: { "date-parts": parts } }))[0];
  assert.equal(on([1998, 5], [1998]), "*Rivers*, 1998.");
  assert.equal(on([1998], [1999, 6, 3]), "*Rivers*, 1998–1999.");
  assert.equal(on([1998, 5], [1998, 6, 3]), "*Rivers*, May–June 1998.");
  assert.equal(on([1998, 5, 1], [1998, 5, 1]), "*Rivers*, May 1, 1998.");
});
