import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
import type { Footnote, LocatorType, Part, Source } from "./types.ts";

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
    "[source missing], 5; Ann Doe, *A History of Rivers* (Example Press, 1987); [source missing].",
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

void test("words that were added to words have a space before them, where one belongs", () => {
  // The server has the same rule, and reads them too.
  const file = new URL("spaces.json", import.meta.url);
  const all = JSON.parse(readFileSync(file, "utf8")) as [string, string, string][];
  for (const [one, other, space] of all)
    assert.deepEqual(chapter([note(words(one), words(other))]), [`${one}${space}${other}`]);
  assert.deepEqual(chapter([note(words("One", "italic"), words("two", "italic"))]), [
    "*One* *two*",
  ]);
  assert.deepEqual(chapter([note(words("He said."), words('"'), words('Come in."'))]), [
    'He said. "Come in."',
  ]);
  assert.equal(later(cite(3), words("One."), words("Two.")), "Roe, *Boats*. One. Two.");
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

void test("a place in words keeps its label, and is otherwise as typed", () => {
  const places: [LocatorType, string, string][] = [
    ["chapter", "IV", "chap. IV"],
    ["chapter", "I-III", "chaps. I–III"],
    ["chapter", "The Flood", "chap. The Flood"],
    ["chapter", "chap. 4", "chap. 4"],
    ["chapter", "3-4", "chaps. 3–4"],
    ["section", "IV", "sec. IV"],
    ["number", "A4", "no. A4"],
    ["volume", "II", "vol. II"],
    ["time", "25:00-26:10", "at 25:00-26:10"],
    ["page", "vol. 2, 5", "vol. 2, 5"],
    ["page", "vol. 2, 5-7", "vol. 2, 5–7"],
    ["page", "p. 5", "p. 5"],
    ["page", "back cover", "back cover"],
    ["page", "5, 7 & 45n3", "5, 7 & 45n3"],
    ["page", "<i>5</i> | \ue73c", "<i>5</i> | \ue73c"],
  ];
  for (const [type, value, printed] of places) {
    assert.equal(later(cite(1, value, { type })), `Doe, *A History of Rivers*, ${printed}.`);
  }
});

void test("words in a page do not become the page of a box", () => {
  const letter = source(1, "archive", {
    title: "Diary",
    archive: "River Church Archive",
    archive_location: "box 2",
  });
  const [numbered, worded] = [cite(1, "5"), cite(1, "vol. 2, 5")].map(
    (part) => chapter([note(part)], [letter])[0],
  );
  assert.equal(numbered, "“Diary,” n.d., box 2, p. 5, River Church Archive.");
  assert.equal(worded, "“Diary,” n.d., vol. 2, 5, box 2, River Church Archive.");
});

void test("a volume that is cited without a page is called one", () => {
  const book = source(1, "book", { title: "Rivers", volume: "3", issued: on(1987) });
  assert.deepEqual(chapter([note(cite(1)), note(cite(1)), note(cite(1, "5"))], [book, BOATS]), [
    "*Rivers*, vol. 3 (1987).",
    "*Rivers*, vol. 3.",
    "*Rivers*, 3:5.",
  ]);
  const inBook = source(1, "chapter", {
    title: "Boats?",
    "container-title": "Rivers",
    volume: "3",
    issued: on(1987),
  });
  const plainOne = source(2, "chapter", { ...inBook.fields, title: "Boats" });
  assert.deepEqual(
    chapter(
      [note(cite(1)), note(cite(2)), note(cite(1), cite(2)), note(cite(2))],
      [inBook, plainOne],
    ),
    [
      "“Boats?,” in *Rivers*, vol. 3 (1987).",
      "“Boats,” in *Rivers*, vol. 3 (1987).",
      "“Boats?”; “Boats.”",
      "“Boats.”",
    ],
  );
  const part = { ...cite(1), suffix: "for more" } as Part;
  assert.equal(
    chapter([note(part, cite(3))], [book, BOATS])[0]?.split(";")[0],
    "*Rivers*, vol. 3 (1987) for more",
  );
});

void test("a note that ends in a bracket", () => {
  const undated = source(1, "book", { title: "Rivers" });
  const about = source(2, "book", { title: "Rivers", issued: { ...on(1999), circa: true } });
  const sources = [undated, about, BOATS];
  const only = (...parts: Part[]) => chapter([note(...parts)], sources)[0];
  assert.equal(only(cite(1)), "*Rivers* (n.d.).");
  assert.equal(only(cite(2)), "*Rivers* ([1999?]).");
  assert.equal(
    only(cite(1), words("See also"), cite(3)),
    "*Rivers* (n.d.). See also Bob Roe, *Boats* (1990).",
  );
  assert.equal(only(words("(as in"), cite(1), words(")")), "(as in *Rivers* (n.d.)).");
  assert.equal(later(cite(3), words("(See the map.)")), "Roe, *Boats* (See the map.)");
  assert.equal(later(cite(3), words("(see the 3rd ed.)")), "Roe, *Boats* (see the 3rd ed.).");
});

void test("a comma or a full stop after a source goes inside its quotation marks", () => {
  const after = (typed: string) => chapter([note(cite(2)), note(cite(2), words(typed))])[1];
  assert.equal(after(", who disagrees"), "Poe, “On Hope,” who disagrees.");
  assert.equal(after("."), "Poe, “On Hope.”");
  assert.equal(after(". So he says."), "Poe, “On Hope.” So he says.");
  assert.equal(after("; and more"), "Poe, “On Hope”; and more.");
  assert.equal(after("?"), "Poe, “On Hope”?");
  const quoted = source(1, "sermon", {
    title: "The “Big” River’s “End”",
    author: [person("Cal", "Poe")],
  });
  assert.equal(
    chapter([note(cite(1)), note(cite(1), words(", he says"))], [quoted])[1],
    "Poe, “The ‘Big’ River’s ‘End,’” he says.",
  );
});

void test("what a source is begins small inside a sentence", () => {
  const letter = source(1, "letter", { recipient: [person("Ann", "Doe")], issued: on(1990) });
  const minutes = source(2, "church_record", { genre: "Minutes", issued: on(1991) });
  const bulletin = source(4, "church_record", { genre: "Easter bulletin", issued: on(1992) });
  const sources = [letter, minutes, BOATS, bulletin];
  const only = (...parts: Part[]) => chapter([note(...parts)], sources)[0];
  assert.equal(only(cite(1)), "Letter to Ann Doe, 1990.");
  assert.equal(only(words("See"), cite(1)), "See letter to Ann Doe, 1990.");
  assert.equal(only(words("See"), cite(2)), "See minutes, 1991.");
  assert.equal(only(words("Cf."), cite(2)), "Cf. minutes, 1991.");
  assert.equal(only(words("So it was."), cite(2)), "So it was. Minutes, 1991.");
  assert.equal(only(words("See"), cite(4)), "See Easter bulletin, 1992.");
  assert.equal(
    only(cite(1), cite(2), cite(3), cite(1)),
    "Letter to Ann Doe, 1990; minutes, 1991; Bob Roe, *Boats* (1990); letter to Doe, 1990.",
  );
  const part = { ...cite(1), prefix: "see" } as Part;
  assert.equal(only(part), "see letter to Ann Doe, 1990.");
});

void test("a missing source keeps what stands around it", () => {
  const part = { ...cite(9, "5-7"), prefix: "see", suffix: "for more" } as Part;
  assert.equal(later(part), "see [source missing], 5–7 for more.");
  assert.equal(later(cite(9, "4", { type: "chapter" })), "[source missing], chap. 4.");
});

void test("straight quotation marks and apostrophes around a source", () => {
  assert.equal(later(words('As "'), cite(3), words('" says')), 'As "Roe, *Boats*" says.');
  assert.equal(later(words('As "'), cite(3), words('"')), 'As "Roe, *Boats*."');
  assert.equal(later(cite(3), words("'s view")), "Roe, *Boats*'s view.");
  assert.equal(later(words("As '"), cite(3), words("' says")), "As 'Roe, *Boats*' says.");
  assert.equal(later(cite(3), words('"the end"')), 'Roe, *Boats* "the end."');
  assert.equal(later(words('He says "no"'), cite(3)), 'He says "no" Roe, *Boats*.');
});

void test("the order of the list and earlier calls change nothing", async () => {
  const { makeFormatter } = await import("./formatter.ts");
  const book = (id: number, given: string, title: string) =>
    source(id, "book", { title, author: [person(given, "Doe"), person("Cal", "Poe")] });
  const sources = [
    book(1, "Ann", "Rivers"),
    book(2, "Bob", "Rivers"),
    book(3, "Ann", "Rivers"),
    book(4, "Abe", "Rivers"),
    source(5, "interview", INTERVIEW.fields),
    source(6, "interview", { ...INTERVIEW.fields, issued: on(2021) }),
    source(7, "interview", { ...INTERVIEW.fields, issued: on(2022) }),
  ];
  const notes = [7, 3, 1, 5, 4, 2, 6, 1, 2, 3, 4, 5, 6, 7].map((id) => note(cite(id)));
  const expected = (await makeFormatter("18")).chapter(notes, sources);
  const other = await makeFormatter("18");
  const lists = [
    sources.slice(3),
    sources.toReversed(),
    sources.filter(({ id }) => id % 2 === 0),
    [...sources.slice(4), ...sources.slice(0, 4)],
    sources.slice(0, 2),
    sources,
  ];
  for (const list of lists) {
    const result = other.chapter(notes, list);
    if (list.length === sources.length) assert.deepEqual(result, expected);
  }
});

void test("the volume of a source is printed once when it is also the place", () => {
  const book = source(1, "book", {
    title: "Boats",
    author: [person("Ann", "Doe")],
    volume: "3",
    issued: on(1987),
  });
  const inBook = source(1, "chapter", { ...book.fields, "container-title": "Rivers" });
  const register = source(1, "church_record", book.fields);
  const other = source(2, "book", { title: "Lakes" });
  const volume = (value: string) => note(cite(1, value, { type: "volume" }));
  const notes = [volume("3"), note(cite(2)), volume("3"), volume("vol. 3"), volume("4")];
  const printed = (cited: Source, by = formatter) =>
    chapter(notes, [cited, other], by).filter((_, at) => at !== 1);
  assert.deepEqual(printed(book), [
    "Ann Doe, *Boats*, vol. 3 (1987).",
    "Doe, *Boats*, vol. 3.",
    "Doe, *Boats*, vol. 3.",
    "Doe, *Boats*, vol. 3, vol. 4.",
  ]);
  assert.deepEqual(printed(book, seventeenth), [
    "Ann Doe, *Boats*, vol. 3 (1987).",
    "Doe, *Boats*, vol. 3.",
    "Doe, vol. 3.",
    "Doe, vol. 3, vol. 4.",
  ]);
  // Further on a chapter does not name the volume by itself, so there it is said.
  assert.deepEqual(printed(inBook), [
    "Ann Doe, “Boats,” in *Rivers*, vol. 3 (1987).",
    "Doe, “Boats,” vol. 3.",
    "Doe, “Boats,” vol. 3.",
    "Doe, “Boats,” vol. 4.",
  ]);
  assert.deepEqual(printed(register).slice(0, 2), [
    "Ann Doe, “Boats,” vol. 3, 1987.",
    "Doe, “Boats,” vol. 3.",
  ]);
});

void test("a new formatter gives the same for a list in another order", async () => {
  const { makeFormatter } = await import("./formatter.ts");
  // citeproc stops adding to names once they differ, so what it adds hangs on whom it reads first.
  const sources = ["Bob", "Ann", "Al"].map((given, at) =>
    source(at + 1, "book", { title: "Rivers", author: [person(given, "Poe")] }),
  );
  const [bob, ann, al] = sources as [Source, Source, Source];
  const notes = [1, 2, 3, 1, 2, 3].map((id) => note(cite(id)));
  for (const list of [
    [bob, ann, al],
    [ann, bob, al],
  ]) {
    assert.deepEqual(chapter(notes, list, await makeFormatter("18")).slice(3), [
      "B. Poe, *Rivers*.",
      "Ann Poe, *Rivers*.",
      "Al Poe, *Rivers*.",
    ]);
  }
});

void test("a typed full stop after a source that ends in one is not a second", () => {
  const asked = source(1, "book", { title: "Rivers?" });
  const after = (typed: string) =>
    chapter([note(cite(1)), note(cite(1), words(typed))], [asked, BOATS])[1];
  assert.equal(after("."), "*Rivers?*");
  assert.equal(after(". so he says"), "*Rivers?* so he says.");
  // Other words, and an ellipsis, are as typed.
  assert.equal(after(", he says"), "*Rivers?*, he says.");
  assert.equal(after("... and on"), "*Rivers?*... and on.");
});
