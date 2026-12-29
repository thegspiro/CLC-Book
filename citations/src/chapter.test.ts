import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFormatter } from "./index.ts";
import {
  BOATS,
  cite,
  HOPE,
  INTERVIEW,
  marked,
  NEWSLETTER,
  note,
  on,
  person,
  RIVERS,
  source,
  words,
} from "./testing.ts";
import type { Footnote, Part, Source } from "./types.ts";

const formatter = await loadFormatter("18");
const seventeenth = await loadFormatter("17");
const SOURCES = [RIVERS, HOPE, BOATS, NEWSLETTER, INTERVIEW];

function chapter(notes: Footnote[], sources = SOURCES, by = formatter): string[] {
  return by.chapter(notes, sources).map(({ runs }) => marked(runs));
}

/** One note, after both books were cited, so that the short forms are easy to read. */
function later(...parts: Part[]): string {
  return chapter([note(cite(1)), note(cite(3)), note(...parts)])[2] ?? "";
}

void test("the first note is full and later ones are short", () => {
  assert.deepEqual(chapter([note(cite(1, "5")), note(cite(1, "6-7"))]), [
    "Ann Doe, *A History of Rivers* (Example Press, 1987), 5.",
    "Doe, *A History of Rivers*, 6–7.",
  ]);
});

void test("a new chapter starts full again", () => {
  const notes = [note(cite(1, "5"))];
  assert.deepEqual(chapter(notes), chapter(notes));
});

void test("a sermon with a time, and a newsletter", () => {
  assert.deepEqual(
    chapter([note(cite(2)), note(cite(2, "25:00", { type: "time" })), note(cite(4))]),
    [
      "Cal Poe, “On Hope,” sermon, April 7, 1985.",
      "Poe, “On Hope,” at 25:00.",
      "*River News*, September 1977.",
    ],
  );
});

void test("where in a source", () => {
  assert.equal(later(cite(1, "4", { type: "chapter" })), "Doe, *A History of Rivers*, chap. 4.");
  assert.equal(later(cite(1, "4", { type: "section" })), "Doe, *A History of Rivers*, sec. 4.");
  assert.equal(later(cite(1, "4", { type: "number" })), "Doe, *A History of Rivers*, no. 4.");
  assert.equal(later(cite(1, "4", { type: "volume" })), "Doe, *A History of Rivers*, vol. 4.");
  assert.equal(later(cite(1, "xii-xiv")), "Doe, *A History of Rivers*, xii–xiv.");
  assert.equal(later(cite(1, "5|<i>")), "Doe, *A History of Rivers*, 5|<i>.");
  assert.equal(later(cite(1, " ")), "Doe, *A History of Rivers*.");
});

void test("a source that is not there", () => {
  const [result] = formatter.chapter([note(cite(9, "5"), cite(1), cite(9))], SOURCES);
  assert.deepEqual(result?.missing, [9]);
  assert.equal(
    marked(result.runs),
    "[source missing]; Ann Doe, *A History of Rivers* (Example Press, 1987); [source missing].",
  );
});

void test("two sources in one note", () => {
  const both = "Doe, *A History of Rivers*, 5; Roe, *Boats*, 6.";
  assert.equal(later(cite(1, "5"), cite(3, "6")), both);
  assert.equal(later(cite(1, "5"), words(" "), cite(3, "6")), both);
});

void test("words before, between, and after sources", () => {
  assert.equal(later(words("See"), cite(1, "5")), "See Doe, *A History of Rivers*, 5.");
  assert.equal(later(words("See "), cite(1, "5")), "See Doe, *A History of Rivers*, 5.");
  assert.equal(
    later(cite(1, "5"), words("and"), cite(3)),
    "Doe, *A History of Rivers*, 5 and Roe, *Boats*.",
  );
  assert.equal(
    later(cite(1, "5"), words(", who disagrees")),
    "Doe, *A History of Rivers*, 5, who disagrees.",
  );
  assert.equal(
    later(cite(1, "5"), words("See also"), cite(3), words(".")),
    "Doe, *A History of Rivers*, 5. See also Roe, *Boats*.",
  );
  assert.equal(later(cite(1), words(" Is it so?")), "Doe, *A History of Rivers*. Is it so?");
  assert.equal(later(words("(as in "), cite(3), words(")")), "(as in Roe, *Boats*).");
  assert.equal(later(words("(see"), cite(3), words("!)")), "(see Roe, *Boats*!)");
  assert.equal(later(words("In ("), cite(3), words(")")), "In (Roe, *Boats*).");
});

void test("the full stop goes inside closing quotation marks", () => {
  const notes = [note(cite(2)), note(cite(2)), note(cite(2), words("Compare"), cite(2))];
  assert.deepEqual(chapter(notes).slice(1), [
    "Poe, “On Hope.”",
    "Poe, “On Hope.” Compare Poe, “On Hope.”",
  ]);
  assert.equal(later(cite(3), words("on the boats’")), "Roe, *Boats* on the boats’.");
});

void test("a title that ends in a question mark ends the note", () => {
  const asked = source(1, "book", { title: "Rivers?", author: [person("Ann", "Doe")] });
  assert.equal(chapter([note(cite(1)), note(cite(1))], [asked])[1], "Doe, *Rivers?*");
});

void test("words keep their looks, and a note of only words is as typed", () => {
  const [result] = formatter.chapter(
    [note(words("Plain "), words("bold", "bold"), words(" both", "bold", "italic"))],
    SOURCES,
  );
  assert.deepEqual(result, {
    id: "a1b2c3d4e5f6",
    runs: [
      { text: "Plain " },
      { text: "bold", bold: true },
      { text: " both", italic: true, bold: true },
    ],
    missing: [],
  });
  assert.deepEqual(chapter([note(words('<i>&amp; "x"  y ')), note()]), ['<i>&amp; "x"  y ', ""]);
});

void test("what stands before and after a source in its own part", () => {
  const part = { ...cite(1, "5"), prefix: "see", suffix: "for more" } as Part;
  assert.equal(later(part, cite(3)), "see Doe, *A History of Rivers*, 5 for more; Roe, *Boats*.");
});

void test("two people of one name are told apart where the title does not do it", () => {
  const book = (id: number, given: string, title: string) =>
    source(id, "book", { title, author: [person(given, "Doe")] });
  const sources = [book(1, "Ann", "Rivers"), book(2, "Bob", "Rivers"), book(3, "Ann", "Boats")];
  const notes = [1, 2, 3, 1, 2, 3].map((id) => note(cite(id)));
  // The same in every call: the engine must not learn of the others only on the way.
  for (let time = 0; time < 2; time += 1) {
    assert.deepEqual(chapter(notes, sources).slice(3), [
      "A. Doe, *Rivers*.",
      "B. Doe, *Rivers*.",
      "Doe, *Boats*.",
    ]);
    assert.equal(chapter([note(cite(1)), note(cite(1))], sources)[1], "A. Doe, *Rivers*.");
  }
});

void test("interviews with one person are told apart by their dates", () => {
  const interviews = [1, 2, 3, 4].map((day) =>
    source(day, "interview", { ...INTERVIEW.fields, issued: on(2020, 5, day) }),
  );
  const notes = [1, 2, 3, 4, 1, 2, 3, 4].map((id) => note(cite(id)));
  assert.deepEqual(
    chapter(notes, interviews).slice(4),
    [1, 2, 3, 4].map((day) => `Moe, interview by Doe (May ${day}, 2020).`),
  );
});

void test("two in a row in the 17th edition give the author and page alone", () => {
  assert.deepEqual(
    chapter(
      [note(cite(1, "5")), note(cite(1, "6")), note(cite(3)), note(cite(1, "7"))],
      SOURCES,
      seventeenth,
    ),
    [
      "Ann Doe, *A History of Rivers* (Boston: Example Press, 1987), 5.",
      "Doe, 6.",
      "Bob Roe, *Boats* (1990).",
      "Doe, *A History of Rivers*, 7.",
    ],
  );
});

void test("a source that is changed, added, or gone is so in the next call", () => {
  const notes = [note(cite(1))];
  const changed = { ...RIVERS, fields: { ...RIVERS.fields, title: "Lakes" } };
  const before = chapter(notes, [RIVERS]);
  assert.deepEqual(chapter(notes, [changed]), ["Ann Doe, *Lakes* (Example Press, 1987)."]);
  assert.deepEqual(chapter(notes, [changed, BOATS]), ["Ann Doe, *Lakes* (Example Press, 1987)."]);
  assert.deepEqual(chapter(notes, [BOATS]), ["[source missing]."]);
  assert.deepEqual(chapter(notes, [RIVERS]), before);
});

void test("hundreds of newsletters of one name do not hold up the page", () => {
  const issues: Source[] = Array.from({ length: 300 }, (_, at) =>
    source(at + 1, "magazine", {
      "container-title": "River News",
      issued: on(1950 + Math.floor(at / 12), (at % 12) + 1),
    }),
  );
  const start = performance.now();
  const [, second] = chapter([note(cite(300)), note(cite(300))], issues);
  assert.equal(second, "*River News*, December 1974.");
  // It took minutes before engine.ts looked for sources that are alike, and takes half a second.
  assert.ok(performance.now() - start < 10_000);
});
