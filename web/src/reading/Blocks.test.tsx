import { fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { expect, test, vi } from "vitest";
import { Blocks, type Mark } from "./Blocks";
import { plain, wordsIn } from "./comments/places";
import type { Block, Run } from "./types";

const text = (s: string): Run => ({ t: "text", s });
const note = (s: string): Run => ({ t: "note", runs: [text(s)] });
const show = (blocks: unknown[], idPrefix = "a") =>
  render(<Blocks blocks={blocks as Block[]} idPrefix={idPrefix} />).container;

test("each kind of block becomes what it is", () => {
  const page = show([
    { t: "h", level: 1, runs: [text("The mill")] },
    { t: "h", level: 2, runs: [text("Its wheel")] },
    { t: "p", runs: [text("One"), { t: "br" }, text("two")] },
    { t: "quote", blocks: [{ t: "p", runs: [text("Said")] }] },
    { t: "break" },
    {
      t: "list",
      ordered: true,
      items: [
        [
          { t: "p", runs: [text("First")] },
          { t: "list", ordered: false, items: [[{ t: "p", runs: [text("Inner")] }]] },
        ],
      ],
    },
  ]);
  expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("The mill");
  expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("Its wheel");
  expect(page.querySelector("p")?.innerHTML).toBe("One<br>two");
  expect(page.querySelector("blockquote > p")?.textContent).toBe("Said");
  expect(page.querySelectorAll("hr")).toHaveLength(1);
  expect(page.querySelector("ol > li > ul > li > p")?.textContent).toBe("Inner");
  expect(screen.queryByText("Footnotes")).toBeNull();
});

test("words keep all their looks at once", () => {
  const page = show([
    { t: "p", runs: [{ t: "text", s: "AD", b: true, i: true, sc: true }, text(" plain")] },
    {
      t: "p",
      runs: [
        { t: "text", s: "th", sup: true },
        { t: "text", s: "2", sub: true },
      ],
    },
  ]);
  const words = page.querySelector("i b .small-caps, b i .small-caps");
  expect(words?.textContent).toBe("AD");
  expect(page.querySelector("sup")?.textContent).toBe("th");
  expect(page.querySelector("sub")?.textContent).toBe("2");
});

test("footnotes are numbered as they stand, and lead to the list and back", () => {
  render(
    <StrictMode>
      <Blocks
        idPrefix="mill"
        blocks={[
          { t: "h", level: 1, runs: [text("The mill"), note("In the heading")] },
          { t: "quote", blocks: [{ t: "p", runs: [text("Said"), note("In the quote")] }] },
          { t: "list", ordered: false, items: [[{ t: "p", runs: [note("In the list")] }]] },
        ]}
      />
    </StrictMode>,
  );
  const list = screen.getByRole("region", { name: "Footnotes" });
  const all = within(list).getAllByRole("listitem");
  expect(all.map((one) => one.textContent)).toEqual([
    "1. In the heading",
    "2. In the quote",
    "3. In the list",
  ]);
  for (const [index, one] of all.entries()) {
    const number = screen.getByRole("link", { name: `Footnote ${index + 1}` });
    expect(number.textContent).toBe(String(index + 1));
    expect(number.getAttribute("href")).toBe(`#${one.id}`);
    const back = within(one).getByRole("link", { name: "Back to the text" });
    expect(back.getAttribute("href")).toBe(`#${number.id}`);
  }
  expect(all[0]?.id).toBe("mill-note-1");
});

test("two footnotes with no words between them are kept apart", () => {
  show([{ t: "p", runs: [text("One"), note("A"), note("B"), text(" two"), note("C")] }]);
  const isNext = screen
    .getAllByRole("link", { name: /^Footnote/ })
    .map((one) => one.classList.contains("reader-note-next"));
  expect(isNext).toEqual([false, true, false]);
});

test("what is not known is left out, and never shown as data", () => {
  const page = show([
    { t: "photo", src: "secret-1" },
    {
      t: "p",
      runs: [text("Seen"), { t: "tag", s: "secret-2", runs: [text("secret-3")] }, note("A")],
    },
    {
      t: "p",
      runs: [{ t: "note", runs: [text("B"), note("secret-4"), { t: "x", s: "secret-5" }] }],
    },
  ]);
  expect(page.textContent).toContain("Seen");
  expect(page.innerHTML).not.toMatch(/secret|photo|object/);
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
});

test("words that look like code stay words", () => {
  const page = show([{ t: "p", runs: [text("<img src=x>")] }]);
  expect(page.querySelector("img")).toBeNull();
  expect(page.textContent).toBe("<img src=x>");
});

const rain: unknown[] = [
  {
    t: "p",
    runs: [
      text("It "),
      { t: "text", s: "rained", i: true, b: true },
      note("As they said."),
      text(" all day."),
    ],
  },
  { t: "quote", blocks: [{ t: "p", runs: [text("Then"), { t: "br" }, text("it snowed.")] }] },
  { t: "break" },
  { t: "list", ordered: false, items: [[{ t: "p", runs: [text("At last 🌧 sun.")] }]] },
];
const TEXT = "It rained all day.\nThen\nit snowed.\nAt last 🌧 sun.";
const marked = (marks: Mark[]) =>
  render(<Blocks blocks={rain as Block[]} idPrefix="a" marks={marks} />).container;
const words = (page: Element) => [...page.querySelectorAll("mark")].map((one) => one.textContent);
const at = (some: string, more: Partial<Mark> = {}): Mark => {
  const from = TEXT.indexOf(some);
  return { from, to: from + some.length, ...more };
};

test("without marks the text is as it always was", () => {
  const plainly = show(rain).innerHTML;
  expect(marked([]).innerHTML).toBe(plainly);
  expect(plainly).not.toMatch(/mark|button/);
});

test("marked words keep their looks and their footnotes", () => {
  const page = marked([at("t rained all")]);
  expect(words(page)).toEqual(["t ", "rained", " all"]);
  expect(page.querySelector("mark b")?.textContent).toBe("rained");
  expect(page.querySelector("i")?.textContent).toBe("rained");
  const number = screen.getByRole("link", { name: "Footnote 1" });
  expect(number.closest("mark")).toBeNull();
  expect(page.querySelector("p")?.textContent).toBe("It rained1 all day.");
});

test("marks go over lines, and are found after an emoji", () => {
  expect(words(marked([at("day.\nThen\nit")]))).toEqual(["day.", "Then", "it"]);
  expect(words(marked([at("sun")]))).toEqual(["sun"]);
});

test("marks that lie over each other", () => {
  const page = marked([at("rained all"), at("all day"), at("rained all day")]);
  expect(words(page).join("|")).toBe("rained| |all| day");
  expect(page.querySelector("p")?.textContent).toBe("It rained1 all day.");
});

test("a button after the words opens what is about them", () => {
  const open = vi.fn();
  const page = marked([
    at("rained", { button: { id: "one", label: "First", onPress: open } }),
    at("it snowed.", { button: { id: "two", label: "Second", onPress: () => undefined } }),
  ]);
  const first = screen.getByRole("button", { name: "First" });
  // After the number of the footnote, which stays with its word.
  expect(first.previousElementSibling).toBe(screen.getByRole("link", { name: "Footnote 1" }));
  fireEvent.click(first);
  expect(open).toHaveBeenCalledTimes(1);
  const second = screen.getByRole("button", { name: "Second" });
  expect(second.id).toBe("two");
  expect(second.previousElementSibling?.textContent).toBe("it snowed.");
  expect(page.querySelectorAll("button")).toHaveLength(2);
});

test("the page has the text that the places are counted in, with marks or without", () => {
  const button = { id: "one", label: "First", onPress: () => undefined };
  for (const marks of [[], [at("rained all day", { button }), at("🌧", { button })]]) {
    const page = marked(marks);
    const root = page.querySelector(".reader-text");
    if (root === null) throw new Error("no text");
    const all = document.createRange();
    all.selectNodeContents(root);
    expect(plain(rain as Block[])).toBe(TEXT);
    expect(wordsIn(root, all, TEXT)).toMatchObject({ words: TEXT, place: 0 });
  }
});
