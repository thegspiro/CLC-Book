import { beforeEach, expect, test } from "vitest";
import { photoDrafts } from "./drafts";
import { contentOf, differences, emptyForm, formOf, isSame, problemsOf, tidyCaption } from "./form";
import { photo, said, some } from "./sample";

const choir = some.find(({ id }) => id === 15) ?? photo(15);

beforeEach(photoDrafts.forgetHere);

test("a form that nobody touched saves what is there", () => {
  const content = contentOf(formOf(choir), choir);
  expect(isSame(content, choir)).toBe(true);
  expect(content.taken).toBe(choir.taken);
  expect(formOf(choir).taken).toBe("June 1951");
});

test("a caption has nothing around it, and its looks stay with their words", () => {
  expect(
    tidyCaption([said("  The "), said("Lantern ", "italic"), said(""), said("  ", "bold")]),
  ).toEqual([said("The "), said("Lantern", "italic")]);
  expect(tidyCaption([said("   ")])).toEqual([]);
  expect(tidyCaption([said("a"), said("b")])).toEqual([said("ab")]);
});

test("the same words with other looks are another caption, however they are divided", () => {
  const plain = photo(1, { caption: [said("The hall")] });
  expect(isSame(plain, photo(1, { caption: [said("The "), said("hall")] }))).toBe(true);
  const other = photo(1, { caption: [said("The "), said("hall", "italic")] });
  expect(isSame(plain, other)).toBe(false);
  expect(differences(plain, other)).toEqual([
    { label: "Caption", one: "The hall", other: "The hall (italic: “hall”)" },
  ]);
});

test("a comparison names people and places", () => {
  const names = new Map([
    [1, "Ann Lee"],
    [2, "The hall"],
  ]);
  expect(
    differences(photo(1, { people: [1] }), photo(1, { place_id: 2 }), (id) => names.get(id) ?? ""),
  ).toEqual([
    { label: "People in this photo", one: "Ann Lee", other: "" },
    { label: "Place", one: "", other: "The hall" },
  ]);
});

test("what is too long is said before it is sent", () => {
  const form = { ...emptyForm(), caption: [said("é".repeat(2_001))], credit: "a".repeat(302) };
  expect([...problemsOf(form)]).toEqual([
    ["caption", "This is too long by 1 character."],
    ["credit", "This is too long by 2 characters."],
  ]);
  expect(problemsOf(emptyForm()).size).toBe(0);
});

test("what was typed comes back, and what is damaged does not", () => {
  const form = { ...emptyForm(), caption: [said("Half a cap", "bold")] };
  photoDrafts.keepDraft("a", { key: "k", photo: 5, revision: 1, at: 1, form });
  expect(photoDrafts.draftBy("a", "k")?.form).toEqual(form);
  localStorage.setItem(
    "clc.photo-draft.x.a",
    JSON.stringify({ key: "x", photo: 5, revision: 1, at: 1, form: { ...form, caption: "words" } }),
  );
  expect(photoDrafts.draftsOf("a").map(({ key }) => key)).toEqual(["k"]);
});
