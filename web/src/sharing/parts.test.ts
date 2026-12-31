import { expect, test } from "vitest";
import { sample } from "../writing/sample";
import { arrange, aroundOf, previewPath, type Around } from "./parts";
import { shared } from "./sample";

const topic = "theborrowedp";
const section = "findingahome";

test("each chapter and section has a line, and what is shared is at its own", () => {
  const { groups, others } = arrange(sample(), [
    shared(1, 11),
    shared(2, 11, { heading_id: section, audience: "guests" }),
  ]);
  expect(groups.map(({ name }) => name)).toEqual([
    "Before the chapters",
    "Part one: Beginnings",
    "Part two: Growth",
    "Loose pieces",
    "Set aside",
  ]);
  const [rented] = groups[1]?.chapters ?? [];
  expect(rented?.title).toBe("1. A rented hall");
  expect(rented?.shared?.id).toBe(1);
  expect(rented?.sections.map(({ title, shared }) => [title, shared?.id])).toEqual([
    ["The first gathering", undefined],
    ["Finding a home", 2],
  ]);
  expect(others).toEqual([]);
});

test("a section that became a topic after it was shared is still there", () => {
  const { groups, others } = arrange(sample(), [shared(1, 11, { heading_id: topic })]);
  expect(groups[1]?.chapters[0]?.sections.map(({ title }) => title)).toContain(
    "The borrowed piano",
  );
  expect(others).toEqual([]);
});

test("nothing that is shared is ever left out", () => {
  const parts = [
    shared(1, null, { is_there: "gone" }),
    shared(2, 11, { heading_id: "nolongerhere", is_there: "gone" }),
    shared(3, 77, { is_there: "trash" }),
    shared(4, 88),
    shared(5, 11, { heading_id: section }),
    shared(6, 11, { heading_id: section }),
  ];
  expect(arrange(sample(), parts).others.map(({ id }) => id)).toEqual([1, 2, 3, 4, 6]);
  expect(arrange(null, parts).others).toEqual(parts);
});

test("a part has an address of its own to be looked at", () => {
  expect(previewPath({ piece_id: 11 }, "guests")).toBe("/sharing/11?for=guests");
  expect(previewPath({ piece_id: 11, heading_id: section }, "public")).toBe(
    `/sharing/11/${section}?for=public`,
  );
});

/** What is said of the lines of the first chapter, by their titles. */
const around = (...parts: Parameters<typeof shared>[]): Record<string, Around | null> => {
  const { groups } = arrange(
    sample(),
    parts.map((one) => shared(...one)),
  );
  const [chapter] = groups[1]?.chapters ?? [];
  return Object.fromEntries(
    (chapter === undefined ? [] : [chapter, ...chapter.sections]).map((line) => [
      line.title,
      line.around,
    ]),
  );
};
const sure = { audience: "public", by: "chapter", isSure: true };

test("a private section of a published chapter can be read in the chapter", () => {
  expect(around([1, 11])).toEqual({
    "1. A rented hall": null,
    "The first gathering": sure,
    "Finding a home": sure,
  });
  expect(around([1, 11, { audience: "guests" }])["Finding a home"]).toEqual({
    ...sure,
    audience: "guests",
  });
  expect(around([1, 12])["Finding a home"]).toBeNull();
  expect(around([1, 11, { is_there: "trash" }])["Finding a home"]).toBeNull();
});

test("if the chapter has changed since, nobody can tell whether the section is in it", () => {
  expect(around([1, 11, { text_changed: true }])["Finding a home"]).toEqual({
    ...sure,
    isSure: false,
  });
});

test("only what more people can read around it is told", () => {
  const guests = { heading_id: section, audience: "guests" } as const;
  expect(around([1, 11], [2, 11, guests])["Finding a home"]).toEqual(sure);
  expect(around([1, 11, { audience: "guests" }], [2, 11, guests])["Finding a home"]).toBeNull();
  expect(around([1, 11], [2, 11, { heading_id: section }])["Finding a home"]).toBeNull();
});

test("a topic can also be read in its section, and what is open to the most counts", () => {
  const inTopic = { heading_id: topic, audience: "guests" } as const;
  const home = around([1, 11, inTopic], [2, 11, { heading_id: "thefirstgath" }]);
  expect(home["The borrowed piano"]).toEqual({ ...sure, by: "section" });
  const both = around(
    [1, 11, inTopic],
    [2, 11, { heading_id: "thefirstgath", audience: "guests" }],
    [3, 11, { text_changed: true }],
  );
  expect(both["The borrowed piano"]).toEqual({ ...sure, isSure: false });
});

test("without the outline a section is still known to be in its chapter", () => {
  const item = { piece_id: 11, heading_id: section };
  expect(aroundOf(null, [shared(1, 11)], item, null)).toEqual(sure);
  expect(aroundOf(null, [shared(1, 11)], { piece_id: 11 }, null)).toBeNull();
});
