import {
  block,
  cited,
  everyKind,
  footnote,
  heading,
  line,
  needed,
  words,
} from "../src/writing/sampleText";
import { sql } from "./run";

/** Made-up books, straight into the tables, since writing one by hand takes too long. */

interface Section {
  title: string;
  words: number;
  topic?: boolean;
  status?: string;
  note?: string;
  comeBack?: boolean;
}

export interface Piece {
  id: number;
  kind: "part" | "chapter" | "page";
  title: string;
  place?: string;
  part?: number;
  status?: string;
  /** Before the first section. */
  words?: number;
  sections?: Section[];
  /** The whole text as it is stored, in place of the two above. */
  text?: object;
}

const paragraph = (words: number, comeBack = false) => ({
  type: "paragraph",
  content: [
    { type: "text", text: "word ".repeat(words).trim() },
    ...(comeBack ? [{ type: "stop", attrs: { id: "stop00000000", note: "" } }] : []),
  ],
});

function textOf(piece: Piece): object {
  const { id, words = 0, sections = [] } = piece;
  const content: object[] = words > 0 ? [paragraph(words)] : [];
  sections.forEach(({ title, topic, status = "not_started", note = "", ...own }, index) => {
    const heading = {
      type: "heading",
      attrs: {
        ...{ level: topic ? 2 : 1, id: `p${id}s${index}`.padEnd(12, "0") },
        ...{ status, note, marks: [] },
      },
      content: [{ type: "text", text: title }],
    };
    const more = own.words - title.split(" ").length;
    content.push(heading, ...(more > 0 ? [paragraph(more, own.comeBack)] : []));
  });
  return { type: "doc", content: content.length > 0 ? content : [{ type: "paragraph" }] };
}

const quoted = (text: string) => `'${text.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;

/** In the order in which they stand. */
export async function writeBook(database: string, pieces: Piece[]): Promise<void> {
  // In several commands, as one can only be so long.
  for (let from = 0; from < pieces.length; from += 5) {
    const rows = pieces.slice(from, from + 5).map((piece, index) => {
      const { id, kind, title, place = "body", part, status = "not_started", words = 0 } = piece;
      const total = (piece.sections ?? []).reduce((sum, section) => sum + section.words, words);
      const text = kind === "part" ? "NULL" : quoted(JSON.stringify(piece.text ?? textOf(piece)));
      const at = [quoted(place), part ?? "NULL", from + index];
      const says = [quoted(title), quoted(status), "''", text, total];
      return `(${[id, quoted(kind), ...at, ...says, 1, "UTC_TIMESTAMP()"].join(",")})`;
    });
    await sql(
      `USE ${database}; INSERT INTO pieces (id, kind, place, part_id, position, title, status, note, text, words, revision, updated_at) VALUES ${rows.join(",")};`,
    );
  }
}

/** The book of the mockup, and a little more. */
export const smallBook: Piece[] = [
  { id: 1, kind: "page", place: "front", title: "Preface", words: 620, status: "done" },
  { id: 2, kind: "part", title: "Part one: Beginnings" },
  {
    ...{ id: 3, kind: "chapter", part: 2, title: "A rented hall", status: "drafting" },
    sections: [
      { title: "The first gathering", words: 3, status: "drafting" },
      { title: "The borrowed piano", words: 1100, topic: true, comeBack: true },
      { title: "The first winter", words: 1500, topic: true },
      { title: "Finding a home", words: 1600, status: "ready", note: "Ask about the lease" },
    ],
  },
  { id: 4, kind: "chapter", part: 2, title: "Breaking ground" },
  { id: 5, kind: "part", title: "Part two: Growth" },
  {
    ...{ id: 6, kind: "chapter", part: 5, title: "The new building", status: "drafting" },
    words: 150,
    sections: [
      { title: "The roof", words: 1200, status: "drafting", comeBack: true },
      {
        title: "How the whole street came to help carry the bricks on the coldest day of the year",
        ...{ words: 1800, status: "drafting" },
      },
    ],
  },
  { id: 7, kind: "page", place: "loose", title: "Missions", words: 900, status: "drafting" },
  { id: 8, kind: "page", place: "aside", title: "The piano tuner’s story", words: 340 },
];

/** The small book, with that text in its first chapter. */
export const writtenBook: Piece[] = smallBook.map((piece) =>
  piece.id === 3 ? { ...piece, text: everyKind, words: 116, sections: [] } : piece,
);

const own = (text: string, ...marks: [kind: string, id: string, note?: string][]) => ({
  ...{ type: "text", text },
  marks: marks.map(([type, id, note = ""]) => ({
    ...{ type, attrs: { id: id.padEnd(12, "0"), note } },
  })),
});
const stop = (id: string, note = "") => ({
  ...{ type: "stop", attrs: { id: id.padEnd(12, "0"), note } },
});

/** The small book with private marks of each kind: on paragraphs, words, a section, and a place. */
export const markedBook: Piece[] = smallBook.map((piece) => {
  if (piece.id === 3)
    return {
      ...{ ...piece, words: 110, sections: [] },
      text: block(
        "doc",
        heading(1, "The first gathering", "gathering"),
        line(
          own(
            "On a wet Sunday in October, eleven people carried folding chairs into a hall they had rented for the morning. Someone had borrowed a piano, and her brother spent the first hour tuning it.",
            ["like", "liked1"],
          ),
        ),
        line(
          own(
            "Nobody expected it to last the winter. By spring there was a list of families who wanted to come.",
            ["reEdit", "again1", "Too quick. Say who doubted it, and why."],
          ),
        ),
        line(
          words("The piano stayed too. Its owner "),
          own("came to hear it", ["reEdit", "again2"]),
          words(" one Sunday and "),
          own("never asked", ["reEdit", "again2x"], ["like", "liked2"]),
          own(" for it back", ["like", "liked2"]),
          words("."),
        ),
        line(
          words("The second winter was harder."),
          stop("stop1", "Tell how they got through the second winter."),
        ),
        heading(1, "Finding a home", "home", {
          marks: [{ kind: "comeBack", id: "back10000000", note: "Ask about the lease" }],
        }),
        line(own("In spring they moved.", ["comeBack", "back2"], ["like", "liked3"])),
        line(words("They looked at "), own("four houses", ["comeBack", "back3"]), words(".")),
      ),
    };
  if (piece.id === 6)
    return {
      ...{ ...piece, words: 12, sections: [] },
      text: block(
        "doc",
        heading(1, "The roof", "roof"),
        line(words("It cost more than they had."), stop("cost1", "Look up the final cost")),
        line(own("It leaked, and then it did not.", ["reEdit", "again3"])),
      ),
    };
  return piece;
});

/** 20,000 words in one chapter, with a section every thousand. */
const longText = (notes: (section: number, at: number) => object[]): Piece[] => [
  {
    ...{ id: 1, kind: "chapter", title: "All of it", status: "drafting" },
    text: block(
      "doc",
      ...Array.from({ length: 20 }, (_, section) => [
        heading(1, `Part ${section + 1}`, `part${section}`),
        ...Array.from({ length: 12 }, (_, at) =>
          line(
            words(`Line ${at}. ${"They carried the chairs in and out again. ".repeat(10)}`),
            ...notes(section, at),
          ),
        ),
      ]).flat(),
    ),
    words: 20_000,
  },
];
export const longChapter = longText(() => []);
/** The same with 60 footnotes, and 20 places that need one. */
export const notedChapter = longText((section, at) => [
  ...(at % 4 === 0 ? [footnote(`note${section}x${at}`, cited(1 + at, `${section + 1}`))] : []),
  ...(at === 5 ? [needed(`need${section}`, "Ask who counted them")] : []),
]);

/** 25 chapters with four sections each. */
export const longBook: Piece[] = Array.from({ length: 25 }, (_, chapter) => ({
  ...{ id: chapter + 1, kind: "chapter", title: `Story ${chapter + 1}`, status: "drafting" },
  sections: Array.from({ length: 4 }, (_, section) => ({
    title: `Section ${section + 1} of story ${chapter + 1}`,
    ...{ words: 300 + ((chapter * 37 + section * 53) % 90), status: "drafting" },
  })),
}));
