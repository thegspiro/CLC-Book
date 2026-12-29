import type { Page } from "@playwright/test";
import { block, cited, footnote, heading, line, needed, words } from "../src/writing/sampleText";
import { smallBook, writeBook } from "./books";
import { axeViolations, expect, overflow, setUp, test, watchFor } from "./fixtures";
import { addSources, mixedSources } from "./sources";

/** Pictures to look at: SHOTS_DIR=somewhere npx playwright test claims */
const folder = process.env.SHOTS_DIR ?? "";

const text = (page: Page) => page.getByRole("textbox", { name: /^Text of/ });
const saved = (page: Page) => expect(page.getByText("All changes saved")).toBeVisible();
const claims = (page: Page) => page.getByRole("region", { name: "Claims that need a source" });
const citedIn = (page: Page) => page.getByRole("region", { name: "Cited in" });
const marks = (page: Page) =>
  page.getByRole("navigation", { name: "Chapters" }).getByRole("region", { name: "Your marks" });

const hall = (id: number) =>
  block(
    "doc",
    line(words("They sang."), footnote("sang", cited(id, "3")), words(" Twice."), needed("sang")),
    heading(1, "The first gathering", "gathering"),
    line(
      words("They had rented it for the morning."),
      footnote("hall", cited(id, "12")),
      words(" Nobody expected it to last the winter."),
      needed("winter", "Ruth said so on the phone."),
      words(" It did."),
      footnote("did", cited(id, "14")),
    ),
  );
const building = (id: number) =>
  block(
    "doc",
    heading(1, "The roof", "theroof"),
    ...Array.from({ length: 30 }, () =>
      line(words("The men came back in the evening with ladders and a kettle. ".repeat(4))),
    ),
    line(words("The whole street helped to carry the bricks."), needed("bricks")),
    line(words("It was finished in a year."), footnote("year", cited(id))),
    ...["one", "two", "three", "four"].map((name) =>
      line(words(`There is no proof of number ${name}.`), needed(name)),
    ),
  );
const aside = block("doc", line(words("He was never paid."), needed("paid")));

let source = 0;
test.beforeEach(async ({ page, setupUrl, stack }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await setUp(page, setupUrl);
  [source = 0] = await addSources(page, mixedSources);
  const texts: Record<number, object> = { 3: hall(source), 6: building(source), 8: aside };
  await writeBook(
    stack.database,
    smallBook.map((piece) => {
      const own = texts[piece.id];
      return own === undefined ? piece : { ...piece, text: own, words: 40, sections: [] };
    }),
  );
});

test("a claim leads to its place, and is gone from the list once it is cited", async ({ page }) => {
  await page.goto("/sources");
  await expect(claims(page).getByText("7 claims")).toBeVisible();
  await expect(claims(page).getByRole("link")).toHaveCount(5);
  await claims(page).getByRole("button", { name: "Show all 7" }).click();
  await expect(claims(page).getByRole("link").nth(5)).toBeFocused();
  await claims(page)
    .getByRole("link", { name: /helped to carry the bricks/ })
    .click();
  // Far down in its chapter.
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await expect(page.getByRole("img", { name: "Source needed" }).first()).toBeInViewport();
  await expect(page.getByRole("heading", { name: /helped to carry the bricks/ })).toBeVisible();
  await page.getByRole("button", { name: "Choose source" }).click();
  await page.getByRole("option", { name: /A Hall of Our Own/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Put it in the footnote" }).click();
  await saved(page);
  await page.getByRole("link", { name: "Sources", exact: true }).click();
  await expect(claims(page).getByText("6 claims")).toBeVisible();
  await page.getByRole("link", { name: "A Hall of Our Own" }).click();
  await expect(citedIn(page).getByRole("listitem").first()).toContainText(
    "1. A rented hall3 footnotes",
  );
  await expect(citedIn(page)).toContainText("3. The new building2 footnotes");
  await citedIn(page).getByRole("link", { name: "The roof" }).click();
  await expect(page).toHaveURL(/\/write\/6/);
});

test("Remove says first where the source is cited, and it can be undone", async ({ page }) => {
  await page.goto(`/sources/${source}`);
  const remove = page.getByRole("button", { name: "Remove", exact: true });
  await remove.click();
  const dialog = page.getByRole("dialog", { name: "Remove this source?" });
  await expect(dialog.getByRole("listitem")).toHaveText([
    "1. A rented hall, 3 footnotes",
    "3. The new building, 1 footnote",
  ]);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(remove).toBeFocused();
  await remove.click();
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("“A Hall of Our Own” was removed.")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("link", { name: "A Hall of Our Own" })).toBeFocused();
});

test("Editing counts the claims, and leads to them in other chapters", async ({ page }) => {
  await page.goto("/write/3");
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await page.getByRole("button", { name: "Editing", exact: true }).click();
  const row = marks(page).getByRole("button", { name: /^Source needed/ });
  await expect(row).toHaveText("Source needed7");
  await row.click();
  await marks(page)
    .getByRole("link", { name: /helped to carry the bricks/ })
    .click();
  await expect(page).toHaveURL(/\/write\/6/);
  await expect(page.getByRole("img", { name: "Source needed" }).first()).toBeInViewport();
  // It is shown a moment before it can be written in.
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await expect(text(page)).toBeFocused();
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect(row).toHaveText("Source needed6");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(row).toHaveText("Source needed7");
  await saved(page);
});

test("the claims on a phone are large enough, and nothing moves when they come", async ({
  page,
  browser,
}) => {
  const problems: string[] = [];
  const context = await browser.newContext({
    ...{ storageState: await page.context().storageState(), hasTouch: true, isMobile: true },
    ...{ baseURL: new URL(page.url()).origin, viewport: { width: 390, height: 844 } },
  });
  watchFor(context, problems);
  const phone = await context.newPage();
  await phone.route("**/api/notes", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    await route.continue();
  });
  const isLarge = async () => {
    const small = await phone
      .locator(":is(.source-claims, .source-cited, dialog) :is(a, button)")
      .evaluateAll((all) =>
        all.filter((one) => one.getBoundingClientRect().height < 44).map((one) => one.textContent),
      );
    expect(small).toEqual([]);
  };
  await phone.goto("/sources");
  await phone.getByRole("searchbox").waitFor();
  await expect(claims(phone)).toBeVisible({ timeout: 1 });
  await isLarge();
  await phone.goto(`/sources/${source}`);
  await expect(citedIn(phone)).toContainText("3 footnotes");
  await isLarge();
  await phone.getByRole("button", { name: "Remove", exact: true }).tap();
  await phone.getByRole("dialog").waitFor();
  await isLarge();
  await context.close();
  expect(problems).toEqual([]);
});

for (const width of [390, 820, 1280])
  test(`claims and where a source is cited at ${width}, in every scheme`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 900 });
    for (const scheme of ["light", "dark", "contrast"]) {
      const look = async (name: string, fullPage = false) => {
        await page.evaluate((chosen) => {
          document.documentElement.dataset.scheme = chosen;
        }, scheme);
        await page.evaluate(() => document.fonts.ready);
        expect(await axeViolations(page), `${name} ${scheme}`).toEqual([]);
        expect(await overflow(page), `${name} ${scheme}`).toBeLessThanOrEqual(0);
        if (folder !== "")
          await page.screenshot({ path: `${folder}/${name}-${scheme}-${width}.png`, fullPage });
      };
      await page.goto("/sources");
      await expect(claims(page)).toBeVisible();
      await look("claims");
      await page.goto(`/sources/${source}`);
      await expect(citedIn(page)).toContainText("3 footnotes");
      await citedIn(page).scrollIntoViewIfNeeded();
      await look("cited-in", true);
      await page.getByRole("button", { name: "Remove", exact: true }).click();
      await page.getByRole("dialog").waitFor();
      await look("remove");
      await page.goto("/write/3");
      await expect(text(page)).toHaveAttribute("contenteditable", "true");
      await page.getByRole("button", { name: "Editing", exact: true }).click();
      if (width < 768) await page.getByRole("button", { name: "Chapters", exact: true }).click();
      const row = page.getByRole("button", { name: /^Source needed/ });
      await expect(row).toContainText("7");
      await row.click();
      await row.scrollIntoViewIfNeeded();
      await look("editing");
      if (width < 768) await page.keyboard.press("Escape");
    }
  });
