import { expect, test } from "vitest";
import { sample } from "../writing/sample";
import { arrange, previewPath } from "./parts";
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
