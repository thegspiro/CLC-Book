import { expect, test, vi } from "vitest";
import { ApiError } from "../api";
import { source } from "./sample";
import type { Content, Source } from "./types";
import { FromZotero, itemsIn, lean, portions, type FoundItem, type NewSource } from "./zotero";

const bytesOf = (value: unknown) => new Blob([JSON.stringify(value)]).size;
const file = (items: unknown, name = "My Library.json") => new File([JSON.stringify(items)], name);
const book = (title: string) => ({ type: "book", title });
const books = (count: number) => Array.from({ length: count }, (_, at) => book(`Book ${at}`));

// --- the portions

test("at most 200 go at once, in their order, and none is lost", () => {
  const items = books(401);
  const all = portions(items);
  expect(all.map((one) => one.length)).toEqual([200, 200, 1]);
  expect(all.flat()).toEqual(items);
  expect(portions([])).toEqual([]);
});

test("no portion is larger than 900,000 bytes as it is sent, also with letters of several", () => {
  const items = Array.from({ length: 150 }, () => ({ note: "é€😀".repeat(3_000) }));
  const all = portions(items);
  expect(all.length).toBeGreaterThan(1);
  for (const one of all) expect(bytesOf({ items: one })).toBeLessThanOrEqual(900_000);
  expect(all.flat()).toEqual(items);
});

test("what is never kept is not sent", () => {
  const item = {
    ...{ id: "http://zotero.org/1", type: "book", title: "Rivers", "title-short": "R" },
    ...{ abstract: "long", keyword: "a, b", language: "en", custom: { a: 1 } },
    ...{
      author: [{ family: "Doe" }],
      issued: { "date-parts": [[1987]] },
      note: "Extra",
      event: "E",
    },
  };
  expect(lean(item)).toEqual({
    ...{ type: "book", title: "Rivers", "title-short": "R", author: [{ family: "Doe" }] },
    ...{ issued: { "date-parts": [[1987]] }, note: "Extra", event: "E" },
  });
  expect(lean("no entry")).toBe("no entry");
});

// --- the file

const refused = (text: string) => {
  try {
    itemsIn(text);
  } catch (error) {
    return error instanceof ApiError ? error.code : error;
  }
  return null;
};

test.each([
  ["Zotero RDF", '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"></rdf:RDF>'],
  ["BibTeX", "@book{doe, title = {Rivers}}"],
  ["RIS", "TY  - BOOK\nTI  - Rivers\nER  - "],
  ["a Word file", "PK\u0003\u0004\u0000\u0000"],
  ["nothing at all", ""],
  ["something else in JSON", '{"items": [{"itemType": "book"}]}'],
  ["a list of something else", '[1, "two", {"name": "three"}]'],
  ["a word", '"book"'],
])("%s is told apart from what can be read", (_, text) => {
  expect(refused(text)).toBe("not_zotero");
});

test("an empty list has a reason of its own", () => {
  expect(refused(" [] ")).toBe("nothing_in_file");
});

test("what is too large to be sent alone is named and left out", () => {
  const { items, tooLarge } = itemsIn(
    JSON.stringify([
      { ...book("Small"), abstract: "x".repeat(1_000_000) },
      { ...book("Large"), note: "x".repeat(1_000_000) },
      { type: "book", note: "x".repeat(1_000_000) },
    ]),
  );
  expect(items).toEqual([book("Small")]);
  expect(tooLarge).toEqual(["Large", ""]);
});

// --- one file, from choosing it to its end

const keyOf = (title: string) =>
  title.toLowerCase().replace(/\W/g, "").padStart(12, "0").slice(-12);

/** A stand-in for the server. `there` is what it has, by key. */
function setUp() {
  const there = new Map<string, Source>();
  const look = vi.fn((items: unknown[]) =>
    Promise.resolve(
      items.map((item): FoundItem => {
        const { title } = item as { title: string };
        const key = keyOf(title);
        const content: Content = {
          ...{ kind: "book", fields: { title }, note: "", always_listed: false },
        };
        const isNothing = title === "";
        return {
          ...{ key: isNothing ? null : key, content: isNothing ? null : content, title },
          ...{ left_out: [], there: there.get(key)?.id ?? null },
        };
      }),
    ),
  );
  const make = vi.fn((sources: NewSource[]) =>
    Promise.resolve(
      sources.map(({ key, ...content }) => {
        const made = there.get(key) ?? source(content.kind, content.fields);
        there.set(key, made);
        return made;
      }),
    ),
  );
  return { there, look, make, one: new FromZotero({ look, make }) };
}
const until = (one: FromZotero, is: string) =>
  vi.waitFor(() => {
    expect(one.now()).toMatchObject({ is, isAtWork: false });
  });
const failure = new ApiError(0, "offline");

test("what is not there yet is ticked, and only that is brought in", async () => {
  const { there, one, make } = setUp();
  there.set(keyOf("Book 1"), source("book", { title: "Book 1" }));
  await one.begin(file(books(3)));
  await until(one, "choosing");
  expect([...one.now().ticked]).toEqual([keyOf("Book 0"), keyOf("Book 2")]);
  one.bringIn();
  await until(one, "done");
  expect(make.mock.calls.flat(2).map(({ key }) => key)).toEqual([keyOf("Book 0"), keyOf("Book 2")]);
  expect(one.now().made.size).toBe(2);
});

test("two alike are one, with all that either could not keep, and what is none is named", async () => {
  const { one, look } = setUp();
  look.mockResolvedValueOnce([
    ...["issued", "URL"].map((field) => ({
      ...{ key: "aaaaaaaaaaaa", title: "Mud", left_out: [field], there: null },
      content: { kind: "book" as const, fields: { title: "Mud" }, note: "", always_listed: false },
    })),
    { key: null, content: null, title: "", left_out: [], there: null },
  ]);
  await one.begin(file(books(3)));
  await until(one, "choosing");
  const { found, twice, nothing } = one.now();
  expect([...found.values()].map(({ left_out }) => left_out)).toEqual([["issued", "URL"]]);
  expect([twice, nothing]).toEqual([1, [""]]);
});

test("reading goes on after the portion that failed", async () => {
  const { one, look } = setUp();
  look.mockImplementationOnce(look.getMockImplementation() ?? look);
  look.mockRejectedValueOnce(failure);
  await one.begin(file(books(450)));
  await until(one, "looking");
  expect(one.now()).toMatchObject({ error: "offline", total: 450, looked: 200 });
  one.go();
  await until(one, "choosing");
  expect(one.now().found.size).toBe(450);
  expect(look.mock.calls.map(([items]) => items.length)).toEqual([200, 200, 200, 50]);
});

test("a lost answer half way, and going on, makes each source once", async () => {
  const { there, one, make } = setUp();
  await one.begin(file(books(450)));
  await until(one, "choosing");
  const real = make.getMockImplementation() ?? make;
  make.mockImplementationOnce(real);
  make.mockImplementationOnce(async (sources) => {
    await real(sources); // they are made, and nobody hears of it
    throw failure;
  });
  one.bringIn();
  await until(one, "bringing");
  expect(one.now().error).toBe("offline");
  expect(one.now().made.size).toBe(200);
  one.go();
  await until(one, "done");
  expect(there.size).toBe(450);
  expect(one.now().made.size).toBe(450);
  expect(make.mock.calls.map(([sources]) => sources.length)).toEqual([200, 200, 200, 50]);
});

test("another file starts anew, also while the first is still being read", async () => {
  const { one, look } = setUp();
  let answer: (found: FoundItem[]) => void = () => undefined;
  look.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  await one.begin(file(books(2)));
  expect(one.now()).toMatchObject({ is: "looking", isAtWork: true });
  await one.begin(file([book("Other")], "Other.json"));
  await until(one, "choosing");
  answer([{ key: "late00000000", content: null, title: "Late", left_out: [], there: null }]);
  await Promise.resolve();
  expect(one.now()).toMatchObject({ name: "Other.json", total: 1, nothing: [] });
  expect([...one.now().found.keys()]).toEqual([keyOf("Other")]);
});

test("a file that is of no use leaves the one before as it is", async () => {
  const { one } = setUp();
  await one.begin(file(books(2)));
  await until(one, "choosing");
  one.tick([keyOf("Book 0")], false);
  await expect(one.begin(new File(["TY  - BOOK"], "a.ris"))).rejects.toThrow("not_zotero");
  expect([...one.now().ticked]).toEqual([keyOf("Book 1")]);
});
