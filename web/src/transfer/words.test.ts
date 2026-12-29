import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { found } from "./sample";
import { doubtKinds, doubtWords, leftOutWords, piecesIn } from "./words";

const server = (name: string) => readFileSync(`../server/clcbook/${name}`, "utf8");

test("every kind of doubt that the server names has a sentence of its own, and no other", () => {
  const reader = /The kinds of doubt:\n([\s\S]*?)"""/.exec(server("word/reader.py"))?.[1] ?? "";
  // "no_caption, shared_caption, caption_alone    a picture and its caption do not fit"
  const kinds = [...reader.matchAll(/^ {4}(\w+(?:, \w+)*)(?: |$)/gm)].flatMap(([, names = ""]) =>
    names.split(", "),
  );
  expect(kinds.length).toBeGreaterThan(25);
  expect([...doubtKinds].sort()).toEqual([...kinds, "note_in_caption", "long_note"].sort());
});

test("what was left out has its own words too", () => {
  for (const kind of ["contents", "index", "credits", "bibliography", "headers"])
    expect(leftOutWords(kind)).not.toBe(leftOutWords("something_new"));
  expect(doubtWords("constructor_x")).toMatch(/^Something here/);
});

test("how much there is", () => {
  const { pieces } = found();
  const [one, two] = pieces;
  if (one === undefined || two === undefined) throw new Error("no pieces");
  expect(piecesIn(found())).toBe("2 chapters");
  expect(piecesIn(found({ pieces: [one, { ...two, place: "back" }] }))).toBe(
    "1 chapter and 1 page",
  );
  expect(piecesIn(found({ pieces: [] }))).toBe("no chapters");
});
