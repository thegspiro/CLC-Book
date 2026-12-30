import { afterEach, expect, test } from "vitest";
import type { SourceDate } from "../sources/types";
import { draftsOf, forgetHere, keepDraft } from "./drafts";
import { emptyFact, putIn, type TypedFact } from "./facts";
import { completed, contentOf, emptyForm, formOf, problemsOf } from "./form";
import { known, thomas } from "./sample";
import { searchSubjects } from "./search";
import type { Fact } from "./types";
import { differences, factWords, isSame } from "./words";

afterEach(forgetHere);

const on = (...parts: number[]): SourceDate => ({ "date-parts": [parts] });
const fact = (more: Partial<Fact>): Fact => ({
  ...{ id: "aaaaaaaaaaaa", kind: "role", words: "", from: null, to: null },
  ...{ source_id: null, pages: "", ...more },
});
const typed = (more: Partial<TypedFact>): TypedFact => ({ ...emptyFact("role"), ...more });
const form = (...facts: TypedFact[]) => ({ ...emptyForm(), name: "Avery", facts });

test("facts come out of the form as they went in, also a date that words say less of", () => {
  expect(contentOf(formOf(known)).facts).toEqual(known.facts);
  // The words are only "1998–1999".
  const from = { "date-parts": [[1998, 5], [1999]] };
  const exact = { ...known, facts: { story: "", rows: [fact({ from })] } };
  expect(contentOf(formOf(exact)).facts).toEqual(exact.facts);
  const touched = formOf(exact);
  touched.facts = touched.facts.map((one) => ({ ...one, from: "1998" }));
  expect(contentOf(touched).facts?.rows?.[0]?.from).toEqual(on(1998));
});

test("dates are read as those of a source, and a fact with nothing in it is left out", () => {
  const made = contentOf(
    form(
      typed({ words: "  Miller,\n in town ", from: "about 1950", to: "the flood" }),
      typed({ pages: "4" }),
      typed({ source_id: 7, pages: " 4 " }),
    ),
  );
  expect(made.facts?.rows).toMatchObject([
    {
      words: "Miller, in town",
      from: { "date-parts": [[1950]], circa: true },
      to: { literal: "the flood" },
    },
    { source_id: 7, pages: "4" },
  ]);
  expect(contentOf({ ...form(typed({})), story: " \n " }).facts).toEqual({});
});

test("a new fact comes after those of its kind, in the order in which they are offered", () => {
  const kinds = (facts: TypedFact[]) => facts.map(({ kind }) => kind);
  let facts: TypedFact[] = [];
  for (const kind of ["other", "role", "born", "role", "died"] as const)
    facts = putIn(facts, emptyFact(kind));
  expect(kinds(facts)).toEqual(["born", "died", "role", "role", "other"]);
});

test("what the server would refuse is said, by the field it is in", () => {
  const [one, two] = [
    typed({ words: "x".repeat(501), pages: "1".repeat(101), source_id: 1 }),
    typed({ from: "x".repeat(2001) }),
  ];
  const problems = problemsOf({ ...form(one, two), story: "x".repeat(100_001) });
  expect([...problems.keys()]).toEqual([
    `fact-${one.id}-words`,
    `fact-${one.id}-pages`,
    `fact-${two.id}-from`,
    "story",
  ]);
  const many = Array.from({ length: 201 }, () => typed({ words: "Miller" }));
  expect([...problemsOf(form(...many)).keys()]).toEqual(["facts"]);
});

test("unsaved words from before there were facts take none away", () => {
  const { facts, story, ...old } = { ...formOf(known), name: "Typed before" };
  expect([facts.length, story]).toEqual([2, known.facts?.story]);
  localStorage.setItem(
    "clc.subject-draft.one.a",
    JSON.stringify({ key: "one", subject: 1, form: old, revision: 1, at: 1 }),
  );
  const [draft] = draftsOf("a");
  expect(draft?.form.name).toBe("Typed before");
  if (draft === undefined) return;
  const content = contentOf(completed(draft.form, known));
  expect(content).toMatchObject({ name: "Typed before", facts: known.facts });
  expect(contentOf(completed(draft.form, null)).facts).toEqual({});
});

test("only facts that the form wrote are taken for unsaved words", () => {
  const draft = { key: "one", subject: 1, form: formOf(known), revision: 1, at: 1 };
  keepDraft("a", draft);
  const put = (key: string, more: object) => {
    const form = { ...draft.form, ...more };
    localStorage.setItem(`clc.subject-draft.${key}.a`, JSON.stringify({ ...draft, key, form }));
  };
  put("two", { facts: [{ id: "x" }] });
  put("three", { story: null });
  put("four", { facts: draft.form.facts.map((one) => ({ ...one, kind: "scroll" })) });
  expect(draftsOf("a")).toEqual([draft]);
});

test.each<[Partial<Fact>, string]>([
  [{ from: on(1950), to: on(1960), words: "Miller" }, "1950 to 1960, Miller"],
  [{ from: on(1950) }, "from 1950"],
  [{ to: on(1960), words: "Miller" }, "until 1960, Miller"],
  [{ kind: "born", from: on(1901, 5, 3), words: "Springfield" }, "May 3, 1901, Springfield"],
  [{ kind: "other", from: on(1950) }, "1950"],
  [{ source_id: 3, pages: "4" }, "(Source: Letters, 4)"],
])("a fact in words, %#", (more, words) => {
  expect(factWords(fact(more), () => "Letters")).toBe(words);
});

test("what two states do not have in common is told of the facts too", () => {
  const one = { ...known, facts: { story: "One.", rows: [fact({ words: "Miller" })] } };
  const other = { ...known, facts: { story: "", rows: [fact({ words: "Miller", source_id: 3 })] } };
  expect(differences(one, other, () => "Letters")).toEqual([
    { label: "Facts", one: "Role: Miller", other: "Role: Miller (Source: Letters)" },
    { label: "Biography", one: "One.", other: "" },
  ]);
  expect(isSame(one, other)).toBe(false);
  // As the database gives the parts back in another order.
  const turned = { rows: [{ ...fact({ words: "Miller" }), id: "aaaaaaaaaaaa" }], story: "One." };
  expect(isSame(one, { ...one, facts: turned })).toBe(true);
  const { kind, thing, name, others, note } = one;
  // Whoever says nothing of them leaves them as they are.
  expect(isSame(one, { kind, thing, name, others, note })).toBe(true);
});

test("the search with notes looks into the facts too", () => {
  expect(searchSubjects([thomas, known], "millrace", { notes: true })).toEqual([known]);
  expect(searchSubjects([thomas, known], "river", { notes: true })).toEqual([known]);
  expect(searchSubjects([thomas, known], "millrace")).toEqual([]);
});
