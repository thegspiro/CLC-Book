import { render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { expect, test } from "vitest";
import { Blocks } from "./Blocks";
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
