/** A made-up book for the tests. */

import type { Heading, OutlineData, Part, Piece, Status, Trashed } from "./types";

const id = (name: string) =>
  name
    .toLowerCase()
    .replaceAll(/[^a-z]/g, "")
    .padEnd(12, "0")
    .slice(0, 12);

export function topic(title: string, words = 100, come_back = 0): Heading {
  return { ...section(title, words, [], "not_started"), level: 2, come_back };
}

export function section(
  title: string,
  own = 100,
  topics: Heading[] = [],
  status: Status = "drafting",
): Heading {
  return {
    ...{ id: id(title), level: 1, title, status, note: "", topics },
    words: topics.reduce((sum, one) => sum + one.words, own),
    come_back: topics.reduce((sum, one) => sum + one.come_back, 0),
    photos: topics.reduce((sum, one) => sum + one.photos, 0),
  };
}

export function piece(
  number: number,
  title: string,
  sections: Heading[] = [],
  more: Partial<Piece> = {},
): Piece {
  return {
    ...{ id: number, kind: "page", title, number: null, status: "drafting", note: "" },
    words: sections.reduce((sum, one) => sum + one.words, 0),
    come_back: sections.reduce((sum, one) => sum + one.come_back, 0),
    photos: sections.reduce((sum, one) => sum + one.photos, 0),
    revision: 1,
    updated_at: "2026-03-01T09:00:00Z",
    sections,
    ...more,
  };
}

export function part(number: number, title: string, chapters: Piece[]): Part {
  return {
    ...{ id: number, kind: "part", title, status: "not_started", note: "", chapters },
    words: chapters.reduce((sum, one) => sum + one.words, 0),
    come_back: chapters.reduce((sum, one) => sum + one.come_back, 0),
  };
}

export function outline(given: Partial<OutlineData> = {}): OutlineData {
  return {
    ...{ front: [], body: [], back: [], loose: [], aside: [], trash: [], can_undo: null },
    totals: { words: 0, chapters: 0, come_back: 0 },
    put_back_in: null,
    ...given,
  };
}

/** The book of the mockup, with loose pieces. */
export function sample(): OutlineData {
  const rented = piece(
    11,
    "A rented hall",
    [
      section("The first gathering", 0, [
        topic("The borrowed piano", 1100, 1),
        topic("The first winter", 1500),
      ]),
      section("Finding a home", 1600, [], "ready"),
    ],
    { kind: "chapter", number: 1 },
  );
  const ground = piece(12, "Breaking ground", [], {
    ...{ kind: "chapter", number: 2, status: "not_started" },
  });
  const building = piece(13, "The new building", [section("The roof", 3150)], {
    ...{ kind: "chapter", number: 3 },
  });
  return outline({
    front: [piece(1, "Preface", [], { words: 620, status: "done" })],
    body: [
      part(10, "Part one: Beginnings", [rented, ground]),
      part(20, "Part two: Growth", [building]),
    ],
    loose: [piece(30, "Missions", [], { words: 900 })],
    aside: [piece(40, "The piano tuner’s story", [], { words: 340 })],
    totals: { words: 7350, chapters: 3, come_back: 1 },
  });
}

export function trashedPiece(number: number, title: string, more: Partial<Trashed> = {}): Trashed {
  const now = Date.now();
  return {
    ...piece(number, title, [], { words: 40 }),
    trashed_at: new Date(now).toISOString(),
    removed_at: new Date(now + 30 * 86_400_000).toISOString(),
    came_from: { piece_id: null, place: "body", part_id: null, title: null },
    ...more,
  };
}
