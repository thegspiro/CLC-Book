import type { Page } from "@playwright/test";
import { block, footnote, heading, line, said, words } from "../src/writing/sampleText";
import { writeBook, type Piece } from "./books";
import { axeViolations, expect, overflow, setUp, test } from "./fixtures";
import { addPeople } from "./people";
import { intoText, isPhone, toOutline } from "./screen";

/** Where to put pictures of it, to be looked at by hand. */
const folder = process.env.SHOTS_DIR ?? "";

const filler = (count: number) =>
  Array.from({ length: count }, () => line(words("Nothing of note was written here. ".repeat(12))));

/** Four places for "harbor", far down, in bold, in a footnote, in a title, and in a loose piece. */
const book: Piece[] = [
  {
    ...{ id: 1, kind: "chapter", title: "The Harbor Road", words: 300 },
    text: block(
      "doc",
      heading(1, "Early days", "early"),
      ...filler(12),
      heading(1, "Later days", "later"),
      ...filler(2),
      line(words("They walked to the old "), words("har", "bold"), words("bor wall and back.")),
      ...filler(6),
    ),
  },
  {
    ...{ id: 2, kind: "chapter", title: "A quiet year", words: 40 },
    text: block(
      "doc",
      ...filler(8),
      line(
        words("A storm came"),
        footnote("storm", said(words("The harbor log says so."))),
        words(" in May."),
      ),
    ),
  },
  {
    ...{ id: 3, kind: "page", place: "loose", title: "Odds and ends", words: 5 },
    text: block("doc", line(words("Ask about the harbor."))),
  },
];

const field = (page: Page) => page.getByRole("searchbox", { name: "Words to find" });
const place = (page: Page, name: string | RegExp) => page.getByRole("link", { name });
const count = (page: Page) => page.locator(".find-count");
const text = (page: Page) => page.getByRole("textbox", { name: /^Text of/ });

/** From the outline to the four places. */
async function look(page: Page, setupUrl: string, database: string, sought = "harbor") {
  await setUp(page, setupUrl);
  await writeBook(database, book);
  await page.reload();
  await page.getByRole("link", { name: "Find in the book" }).click();
  await expect(field(page)).toBeFocused();
  await field(page).fill(sought);
}

for (const width of [390, 820, 1280])
  test(`words are found everywhere, and lead to their place and back, at ${width}`, async ({
    page,
    setupUrl,
    stack,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await look(page, setupUrl, stack.database);
    await expect(count(page)).toHaveText("4 places in 3 pieces");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    expect(await axeViolations(page)).toEqual([]);

    await place(page, /harbor wall and back/).click();
    const found = text(page).locator(".found");
    await expect(found).toHaveText(["har", "bor"]);
    for (const one of await found.all()) await expect(one).toBeInViewport();
    await expect(page.getByText(/not at this place any more/)).toHaveCount(0);
    expect(new URL(page.url()).hash).toBe("");
    expect(await axeViolations(page)).toEqual([]);

    await page.goBack();
    await expect(field(page)).toHaveValue("harbor");
    await expect(place(page, /harbor wall and back/)).toBeFocused();

    await place(page, /The harbor log says so/).click();
    await expect(text(page)).toContainText("A storm came");
    await expect(text(page).getByRole("img", { name: /^Footnote 1/ })).toBeInViewport();
    await page.goBack();
    await expect(place(page, /The harbor log says so/)).toBeFocused();
  });

test("the next letter comes after the words, not in their place", async ({
  page,
  setupUrl,
  stack,
  isMobile,
}) => {
  await look(page, setupUrl, stack.database, "harbor wall");
  await place(page, /harbor wall/).click();
  await intoText(page, isMobile);
  await expect(text(page).locator(".found").first()).toBeVisible();
  await page.keyboard.type("s");
  await expect(text(page)).toContainText("the old harbor walls and back.");
  await expect(text(page).locator(".found")).toHaveCount(0);
});

test("the list of chapters leads to it, with what was just written saved first", async ({
  page,
  setupUrl,
  stack,
}) => {
  await setUp(page, setupUrl);
  await writeBook(stack.database, book);
  await page.goto("/write/3");
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await text(page).getByText("Ask about").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" And the lighthouse.");
  if (isPhone(page)) await page.getByRole("button", { name: "Chapters", exact: true }).click();
  await page.getByRole("link", { name: "Find in the book" }).click();
  await field(page).fill("lighthouse");
  await expect(count(page)).toHaveText("1 place in 1 piece");
});

for (const width of [390, 1280])
  test(`words are replaced where they are ticked, and put back, at ${width}`, async ({
    page,
    setupUrl,
    stack,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await look(page, setupUrl, stack.database);
    await page.getByRole("button", { name: "Replace these words" }).click();
    await page.getByLabel("Replace with").fill("bay");
    // The capital of the title stays.
    await expect(page.locator("ins")).toHaveText(["Bay", "bay", "bay", "bay"]);
    await page.getByRole("checkbox", { name: "Replace here" }).last().uncheck();
    await expect(page.locator("ins")).toHaveCount(3);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    expect(await axeViolations(page)).toEqual([]);

    await page.getByRole("button", { name: "Replace 3 places" }).click();
    await expect(page.getByText("“harbor” is now “bay” in 3 places in 2 chapters.")).toBeVisible();
    await expect(count(page)).toHaveText("1 place in 1 piece");
    await field(page).fill("bay");
    await expect(count(page)).toHaveText("3 places in 2 chapters");
    await expect(page.getByRole("heading", { name: "1. The Bay Road" })).toBeVisible();
    await place(page, /old bay wall/).click();
    await expect(text(page).locator(".found")).toHaveText("bay");
    // Its first letters were bold, and so is the word in its place.
    await expect(text(page).locator("strong")).toHaveText("bay");

    await toOutline(page);
    await page.getByRole("button", { name: "Undo replace" }).click();
    await expect(page.getByRole("link", { name: "The Harbor Road", exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Find in the book" }).click();
    await field(page).fill("harbor");
    await expect(count(page)).toHaveText("4 places in 3 pieces");
  });

for (const width of [390, 820, 1280])
  test(`tags on words that go are said before, come off, and are put back, at ${width}`, async ({
    page,
    setupUrl,
    stack,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await setUp(page, setupUrl);
    const [avery = 0] = await addPeople(page, [{ kind: "person", name: "Avery, Thomas" }]);
    const tagged = (text: string, id: string) => ({
      ...{ type: "text", text },
      marks: [
        {
          type: "tag",
          attrs: { id: id.padEnd(12, "0"), subject_id: avery, sub: "", listed: true },
        },
      ],
    });
    const lines = block(
      "doc",
      line(words("Then "), tagged("Avery", "one"), words(" came with the piano.")),
      line(tagged("Thomas Avery", "two"), words(" played it.")),
    );
    await writeBook(stack.database, [
      { ...{ id: 1, kind: "chapter", title: "The piano", words: 9 }, text: lines },
    ]);
    await page.goto("/find");
    await field(page).fill("Avery");
    await page.getByRole("button", { name: "Replace these words" }).click();
    await page.getByLabel("Replace with").fill("Baker");
    await expect(page.getByText(/^1 of these places is tagged for the index/)).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    for (const scheme of ["light", "dark", "contrast"]) {
      await page.evaluate((one) => (document.documentElement.dataset.scheme = one), scheme);
      expect(await axeViolations(page), scheme).toEqual([]);
      if (folder)
        await page.screenshot({ path: `${folder}/tags-${scheme}-${width}.png`, fullPage: true });
    }
    await page.getByRole("button", { name: "Replace 2 places" }).click();
    await expect(page.getByText("“Avery” is now “Baker” in 2 places in 1 chapter.")).toBeVisible();
    await page.goto("/write/1");
    await expect(text(page)).toContainText("Then Baker came");
    await expect(text(page).locator("[data-tag]")).toHaveText(["Thomas Baker"]);
    await toOutline(page);
    await page.getByRole("button", { name: "Undo replace" }).click();
    await expect(page.getByRole("button", { name: "Undo replace" })).toHaveCount(0);
    await page.goto("/write/1");
    await expect(text(page).locator("[data-tag]")).toHaveText(["Avery", "Thomas Avery"]);
  });

test("a chapter written in since it was replaced is not undone over the new words", async ({
  page,
  setupUrl,
  stack,
}) => {
  await look(page, setupUrl, stack.database);
  await page.getByRole("button", { name: "Replace these words" }).click();
  await page.getByLabel("Replace with").fill("bay");
  await page.getByRole("button", { name: "Replace 4 places" }).click();
  await expect(page.getByText("“harbor” is now “bay” in 4 places in 3 pieces.")).toBeVisible();
  await page.goto("/write/3");
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await text(page).getByText("Ask about").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" New words.");
  await expect(page.getByText("All changes saved")).toBeVisible();
  await toOutline(page);
  await page.getByRole("button", { name: "Undo replace" }).click();
  await expect(
    page.getByText(/^That cannot be undone, because the chapter has been/),
  ).toBeVisible();
  await page.goto("/write/3");
  await expect(text(page)).toHaveText("Ask about the bay. New words.");
});
