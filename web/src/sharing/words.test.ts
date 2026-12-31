import { expect, test } from "vitest";
import { problem } from "./sample";
import {
  aboutProblem,
  inAround,
  settings,
  settleWords,
  sinceThen,
  usedWords,
  warningWords,
} from "./words";
import { password, shared } from "./sample";

const kinds = [
  ...["name_untagged", "name_out_of_reach", "stand_in_missing", "source_names_person"],
  ...["relative_unchanged", "name_in_another", "stand_in_taken", "holds_guests_section"],
  ...["name_under_another_tag", "real_name_in_stand_in"],
];
const at = { piece_id: 3, title: "A rented hall" };
const linksOf = (one: ReturnType<typeof problem>) =>
  aboutProblem(one, at).links.map(({ to }) => to);

test.each([...kinds, "something_new"])("%s says in plain words what to do", (kind) => {
  const about = aboutProblem(problem("k", kind), at);
  expect(about.says).toMatch(/^[A-Z“].*\.$/);
  expect(about.says).not.toMatch(/[!\u2013\u2014_]/);
  expect(about.links.length).toBeGreaterThan(0);
  for (const { words } of about.links) expect(words).toMatch(/^[A-Z][^.]*$/);
});

test("each kind leads to where it can be fixed", () => {
  expect(linksOf(problem("k", "name_untagged"))).toEqual(["/people/mentions?of=7"]);
  expect(linksOf(problem("k", "stand_in_missing"))).toEqual(["/people/7"]);
  expect(linksOf(problem("k", "relative_unchanged"))).toEqual(["/people/7"]);
  expect(linksOf(problem("k", "stand_in_taken"))).toEqual(["/people/7"]);
  expect(linksOf(problem("k", "source_names_person", { source_id: 4 }))).toEqual(["/sources/4"]);
  expect(
    linksOf(problem("k", "holds_guests_section", { subject_id: null, heading_id: "roof" })),
  ).toEqual(["/sharing/3/roof?for=guests"]);
});

test("a place with a real name in its own says whose, and leads to its record", () => {
  const hall = { name: "Avery Hall", subject_id: 9, words: "Avery, Ann; Avery, Thomas" };
  const { says, excerpt, links } = aboutProblem(problem("k", "name_in_another", hall), at);
  expect(says).toContain("“Avery Hall” is in your list");
  expect(says).toContain("“Avery, Ann” and “Avery, Thomas”");
  expect(excerpt).toBe("");
  expect(links).toEqual([{ to: "/people/9", words: "Open Avery Hall" }]);
});

test("a name in words that are tagged for another says for whom, and leads to the text", () => {
  const wife = { other: "Ruth Berg", heading_id: "roof", words: "Thomas’s wife came." };
  const { says, excerpt, links } = aboutProblem(problem("k", "name_under_another_tag", wife), at);
  expect(says).toContain("The real name of Thomas Avery is in words that are tagged for Ruth Berg");
  expect(excerpt).toBe("Thomas’s wife came.");
  expect(links).toEqual([{ to: "/write/3#roof", words: "Open the text" }]);
  const gone = aboutProblem(problem("k", "name_under_another_tag", { other: null }), at);
  expect(gone.says).toContain("tagged for something that is no longer in your list");
});

test("a published name with a real one in it says whose, and leads to its record", () => {
  const eve = { name: "Eve Avery", subject_id: 9, words: "Avery, Thomas" };
  const { says, excerpt, links } = aboutProblem(problem("k", "real_name_in_stand_in", eve), at);
  expect(says).toContain(
    "The published name of Eve Avery has the real last name of “Avery, Thomas”",
  );
  expect(excerpt).toBe("");
  expect(links).toEqual([{ to: "/people/9", words: "Open Eve Avery" }]);
});

test("a name that no tag can reach is in the text, or on the title page", () => {
  const kind = "name_out_of_reach";
  expect(linksOf(problem("k", kind, { heading_id: "roof" }))).toEqual(["/write/3#roof"]);
  expect(
    aboutProblem(problem("k", kind, { words: "Avery" }), { ...at, title: "Avery’s hall" }).links,
  ).toHaveLength(1);
  // The server does not say which of the two it is.
  expect(linksOf(problem("k", kind))).toEqual(["/write/3", "/export/layout"]);
});

test("a wording that nothing stands in for is named, whatever it is", () => {
  const { excerpt } = aboutProblem(problem("k", "stand_in_missing", { words: "Tommy" }), at);
  expect(excerpt).toBe("Tommy");
});

test.each([
  ...["come_back", "source_needed", "suggestions", "unsure_note", "source_removed"],
  ...["photos", "left_out", "something_new"],
])("the warning %s is a sentence for one and for many", (code) => {
  for (const count of [1, 1200]) {
    const words = warningWords({ code, count });
    expect(words).toMatch(/^[A-Z0-9].*\.$/);
    expect(words).toContain(count === 1 ? "1 " : "1,200 ");
  }
});

test("photos that readers do not get are called so", () => {
  expect(warningWords({ code: "photos", count: 1 })).toMatch(/^1 photo in it is not shown to/);
  expect(warningWords({ code: "photos", count: 2 })).toBe(
    "2 photos in it are not shown to readers yet.",
  );
});

test("a changed name is said before a changed text", () => {
  expect(sinceThen(shared(1, 3))).toBeNull();
  expect(sinceThen(shared(1, 3, { text_changed: true }))).toMatch(/^You have changed the text/);
  expect(sinceThen(shared(1, 3, { text_changed: true, names_changed: true }))).toMatch(
    /^A published name in it has changed/,
  );
});

test("how much a password was used", () => {
  expect(usedWords(password(1))).toBe("Not used yet.");
  expect(
    usedWords(password(1, { entered: 1, devices: 1, last_used_at: "2026-12-20T12:00:00Z" })),
  ).toBe("Entered once, on about 1 device. Last used December 20, 2026.");
  expect(
    usedWords(password(1, { entered: 1204, devices: 9, last_used_at: "2026-12-20T12:00:00Z" })),
  ).toBe("Entered 1,204 times, on about 9 devices. Last used December 20, 2026.");
});

test("who can read a section in the part around it", () => {
  const by = "chapter";
  expect(inAround({ audience: "public", by, isSure: true })).toBe(
    "Anyone can read it in the chapter, which is public.",
  );
  expect(inAround({ audience: "guests", by: "section", isSure: true })).toBe(
    "Guests can read it in the section it belongs to, which is for guests.",
  );
  expect(inAround({ audience: "public", by, isSure: false })).toBe(
    "Anyone may be able to read it in the chapter, which is public, and has changed since it was published.",
  );
});

test("a public part is said to be on the list for readers", () => {
  expect(settings.public.about).toBe(
    "Anyone, without a password. It is listed on the book’s reading page. Search engines are asked not to list it.",
  );
});

const untagged = (n: number, more: Parameters<typeof problem>[2] = {}) =>
  Array.from({ length: n }, (_, i) => problem(`${more.name ?? ""}${i}`, "name_untagged", more));

test("many names without a tag are better settled in Find mentions", () => {
  expect(settleWords([])).toBeNull();
  expect(settleWords(untagged(4))).toBeNull();
  // Not by several people together, and not by what no tag settles.
  const ruth = { name: "Ruth Hale", subject_id: 8 };
  expect(settleWords([...untagged(4), ...untagged(4, ruth)])).toBeNull();
  expect(settleWords([...untagged(4), problem("k", "source_names_person")])).toBeNull();
  expect(settleWords(untagged(5))).toEqual({
    says: "Thomas Avery is named without a tag in many places. Settle each in Find mentions. A tag there holds for good, and a no for as long as the words around it stay the same. A tick here is only for this chapter or section.",
    links: [{ to: "/people/mentions?of=7", words: "Find mentions of Thomas Avery" }],
  });
  const both = settleWords([...untagged(5), ...untagged(6, ruth)]);
  expect(both?.says).toMatch(/^Thomas Avery and Ruth Hale are named without a tag/);
  expect(both?.links.map(({ to }) => to)).toEqual([
    "/people/mentions?of=7",
    "/people/mentions?of=8",
  ]);
});
