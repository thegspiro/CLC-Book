import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { found } from "./sample";
import {
  doubtKinds,
  doubtWords,
  leftOutWords,
  piecesIn,
  refusedWords,
  suggestionsIn,
} from "./words";

const server = (name: string) => readFileSync(`../server/clcbook/${name}`, "utf8");

test("every kind of doubt that the server names has a sentence of its own, and no other", () => {
  const reader = /The kinds of doubt:\n([\s\S]*?)"""/.exec(server("word/reader.py"))?.[1] ?? "";
  // "no_caption, shared_caption, caption_alone    a picture and its caption do not fit"
  const kinds = [...reader.matchAll(/^ {4}(\w+(?:, \w+)*)(?: |$)/gm)].flatMap(([, names = ""]) =>
    names.split(", "),
  );
  expect(kinds.length).toBeGreaterThan(25);
  expect([...doubtKinds].sort()).toEqual(
    [...kinds, "note_in_caption", "long_note", "change_in_note"].sort(),
  );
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

test("the changes that were tracked in Word are told in one line, if there are any", () => {
  const { pieces } = found();
  const [one, two] = pieces;
  if (one === undefined || two === undefined) throw new Error("no pieces");
  const having = (...many: [number, number]) =>
    suggestionsIn(
      found({
        pieces: [one, two].map((piece, at) => ({
          ...piece,
          counts: { ...piece.counts, suggestions: many[at] ?? 0 },
        })),
      }),
    );
  expect(having(3400, 26)).toBe(
    "3,426 suggested changes come along. You accept or reject each one in the Editing view.",
  );
  expect(having(0, 1)).toBe(
    "1 suggested change comes along. You accept or reject it in the Editing view.",
  );
  expect(having(0, 0)).toBeNull();
});

test("it says which answers were refused", () => {
  expect(refusedWords(["a footnote"])).toMatch(
    /^The server could not accept one.* about a footnote\.$/,
  );
  expect(refusedWords(["a", "b"])).toMatch(/accept 2 of your answers.* about a and b\.$/);
  expect(refusedWords(["a", "b", "c", "d", "e"])).toMatch(/about a, b, c and 2 others\.$/);
});
