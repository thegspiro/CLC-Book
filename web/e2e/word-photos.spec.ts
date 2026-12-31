import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { axeViolations, expect, overflow, setUp, test as base } from "./fixtures";
import { run } from "./run";

/** The pictures of a made-up Word file, from the file to the library and the text. */

const server = fileURLToPath(new URL("../../server", import.meta.url));
const test = base.extend<object, { book: string }>({
  book: [
    async ({}, use) => {
      const folder = await mkdtemp(join(tmpdir(), "clcbook-pictures-"));
      const path = join(folder, "The hall.docx");
      const script = fileURLToPath(new URL("word_photos.py", import.meta.url));
      await run(process.env.E2E_PYTHON ?? "", [script, path], {
        env: { ...process.env, PYTHONPATH: server },
      });
      await use(path);
      await rm(folder, { recursive: true });
    },
    { scope: "worker" },
  ],
});

/** Where to put pictures of it, to be looked at by hand. */
const folder = process.env.SHOTS_DIR ?? "";

const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const row = (page: Page, name: string) =>
  page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { level: 3, name, exact: true }) });
const text = (page: Page) => page.getByRole("textbox", { name: /^Text of/ });
const saved = (page: Page) => expect(page.getByText("All changes saved")).toBeVisible();
/** The text from its top: the first words of each line, and the caption of each photo. */
const lines = (page: Page) =>
  text(page).evaluate((root) =>
    [...root.children]
      .map((one) =>
        one.querySelector("figcaption") || one.matches("figure")
          ? `[${one.querySelector("figcaption")?.textContent ?? ""}]`
          : one.textContent.split(" ").slice(0, 3).join(" "),
      )
      .filter((words) => words !== ""),
  );
const go = (page: Page) =>
  page.getByRole("button", { name: "Put them in the library and in the text" });

async function bringIn(page: Page, book: string) {
  await page.goto("/import");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose a Word file" }).click();
  await (await chooser).setFiles(book);
  await expect(heading(page, "What was found")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Bring it in" }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "Bring it in" }).click();
  await expect(heading(page, "Your book is in the outline")).toBeVisible();
}

for (const [width, height] of [
  [390, 844],
  [820, 1180],
  [1280, 800],
] as const)
  test(`the pictures of a book that was in before find their places, at ${width}`, async ({
    page,
    context,
    setupUrl,
    book,
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width, height });
    let number = 0;
    /** In every scheme. With SHOTS_DIR it is also there to look at. */
    const isFine = async (name: string) => {
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      const small = await page
        .locator(".word-photos :is(a, button, select, .tick)")
        .evaluateAll((all) =>
          all
            .filter((one) => one.getClientRects().length > 0)
            .filter((one) => one.getBoundingClientRect().height < 44)
            .map((one) => one.outerHTML.slice(0, 200)),
        );
      expect(small, name).toEqual([]);
      number += 1;
      const chosen = await page.evaluate(() => document.documentElement.dataset.scheme);
      for (const scheme of ["dark", "contrast", chosen]) {
        await page.evaluate((one) => (document.documentElement.dataset.scheme = one), scheme);
        expect(await axeViolations(page), `${name}, ${scheme}`).toEqual([]);
        if (folder)
          await page.screenshot({
            path: `${folder}/word-${number}-${name}-${scheme}-${width}.png`,
            fullPage: true,
          });
      }
    };
    await setUp(page, setupUrl);
    // As it was before there were photos: the book comes in, and its pictures stay behind.
    await page.route("**/photos/library", (route) =>
      route.fulfill({ json: { photos: {}, without: [] } }),
    );
    await bringIn(page, book);
    await page.unroute("**/photos/library");
    await isFine("brought-in");
    await page.getByRole("link", { name: "Look at the pictures" }).click();
    await expect(row(page, "The hall in its first spring")).toContainText("Sharp enough to print");
    await expect(row(page, "The sled on the lake")).toContainText("Too small to print well");

    // Written since: a new line at the top, one more before a picture, and one that is gone.
    await row(page, "The sled on the lake").getByRole("link", { name: "1. The hall" }).click();
    await expect(text(page)).toHaveAttribute("contenteditable", "true");
    await expect(text(page).locator("figure")).toHaveCount(0);
    await text(page).getByText("The hall was built").click();
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.type("This came later.");
    await page.keyboard.press("Enter");
    await text(page).getByText("The second winter was").click({ clickCount: 3 });
    await page.keyboard.type("Another winter, in other words.");
    await saved(page);
    const chapter = page.url();
    const before = await lines(page);
    expect(before).toEqual([
      ...["This came later.", "The hall was", "Nobody had asked", "The piano came"],
      "Another winter, in",
    ]);

    // Open in another window, it is left alone, and that is said.
    const other = await context.newPage();
    await other.goto(chapter);
    const goOn = other.getByRole("button", { name: "Continue here" });
    await expect(goOn.or(text(other)).first()).toBeVisible();
    await page.goto("/photos");
    await expect(page.getByRole("link", { name: "Pictures from Word" })).toBeVisible();
    await isFine("photos");
    await page.getByRole("link", { name: "Pictures from Word" }).click();
    if (await goOn.isVisible()) await goOn.click();
    await expect(text(other)).toHaveAttribute("contenteditable", "true");
    await page.reload();
    await expect(page.getByText(/^You have “The hall” open for writing/)).toBeVisible();
    await expect(row(page, "Picture 3, no caption")).toContainText("its place cannot be found");
    await expect(row(page, "Picture 4, no caption")).toContainText("It stood in a footnote");
    await isFine("open");
    await go(page).click();
    await expect(page.getByText(/^1 photo is in the text now/)).toContainText(
      "2 photos wait, because their chapter is open for writing: “The hall”.",
    );
    await expect(page.getByText(/^1 photo is in the text now/)).toContainText(
      "2 photos are in the library only",
    );
    await isFine("half");
    await other.close();
    await expect(page.getByText(/^You have “The hall” open for writing/)).toBeHidden({
      timeout: 40_000,
    });
    await go(page).click();
    await expect(
      page.getByText("2 photos are in the text now, each where it stood in Word."),
    ).toBeVisible();
    await expect(page.getByText(/^Nothing is left to put in/)).toBeFocused();
    await isFine("done");

    await page.goto(chapter);
    await expect(text(page).locator("figure")).toHaveCount(2);
    expect(await lines(page)).toEqual([
      ...["This came later.", "The hall was", "[The hall in its first spring]"],
      ...["Nobody had asked", "The piano came", "[The sled on the lake]", "Another winter, in"],
    ]);
    if (folder)
      await page.screenshot({ path: `${folder}/word-chapter-${width}.png`, fullPage: true });

    // Written after it, and undone all the same.
    await text(page).getByText("Nobody had asked").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" And after that.");
    await saved(page);
    await page.goto("/outline");
    await page.getByRole("button", { name: "Undo putting in photos" }).click();
    await expect(page.getByRole("button", { name: "Undo putting in photos" })).toBeVisible();
    await page.goto(chapter);
    await expect(text(page)).toContainText("And after that.");
    await expect(text(page).locator("figure")).toHaveCount(0);
    expect(await lines(page)).toEqual(before);
    await page.goto("/photos/from-word");
    await expect(row(page, "The sled on the lake")).toContainText("Put it in");
  });

test("a book that comes in now has its photos in its chapters at once", async ({
  page,
  setupUrl,
  book,
}) => {
  test.setTimeout(90_000);
  await setUp(page, setupUrl);
  await bringIn(page, book);
  await page.getByRole("link", { name: "Look at the pictures" }).click();
  await expect(page.getByText("Nothing is left to put in. 4 are in the text.")).toBeVisible();
  await row(page, "The sled on the lake").getByRole("link", { name: "1. The hall" }).click();
  await expect(text(page).locator("figure")).toHaveCount(3);
  await expect(text(page).locator("figure img").first()).toBeVisible({ timeout: 20_000 });
});
