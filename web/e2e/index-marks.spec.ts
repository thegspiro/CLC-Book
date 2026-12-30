import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { axeViolations, expect, overflow, setUp, test as base } from "./fixtures";
import { run } from "./run";

/** What the marks for the index in a made-up Word file become, from the file to the text. */

const server = fileURLToPath(new URL("../../server", import.meta.url));
/** A made-up book, with so many names more. */
async function withBook(more: number, use: (path: string) => Promise<void>) {
  const folder = await mkdtemp(join(tmpdir(), "clcbook-marks-"));
  const path = join(folder, "The Averys.docx");
  const script = fileURLToPath(new URL("word_marks.py", import.meta.url));
  await run(process.env.E2E_PYTHON ?? "", [script, path, `${more}`], {
    env: { ...process.env, PYTHONPATH: server },
  });
  await use(path);
  await rm(folder, { recursive: true });
}
const test = base.extend<object, { book: string; longBook: string }>({
  book: [({}, use) => withBook(0, use), { scope: "worker" }],
  longBook: [({}, use) => withBook(30, use), { scope: "worker" }],
});

/** Where to put pictures of it, to be looked at by hand. */
const folder = process.env.SHOTS_DIR ?? "";

const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const row = (page: Page, name: string) =>
  page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { level: 3, name, exact: true }) });
const what = (page: Page, name: string) => row(page, name).getByRole("combobox");
const text = (page: Page) => page.getByRole("textbox", { name: /^Text of/ });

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
  test(`the names become people and things, with a tag at each place, at ${width}`, async ({
    page,
    setupUrl,
    book,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height });
    let number = 0;
    /** In every scheme. With SHOTS_DIR it is also there to look at. */
    const isFine = async (name: string) => {
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      const small = await page.locator(".index-marks :is(a, button, select)").evaluateAll((all) =>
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
            path: `${folder}/${number}-${name}-${scheme}-${width}.png`,
            fullPage: !(await page.getByRole("dialog").isVisible()),
          });
      }
    };
    await setUp(page, setupUrl);
    await bringIn(page, book);
    await isFine("brought-in");
    await page.goto("/people");
    await isFine("people-none");
    await page.getByRole("link", { name: "Index marks from Word" }).click();
    await expect(page.getByText("5 names to look at")).toBeVisible();
    await expect(what(page, "Avery, Thomas")).toHaveValue("person");
    await expect(what(page, "Hill Street Hall")).toHaveValue("");
    await row(page, "Avery, Ruth").getByRole("button", { name: "Show the places" }).click();
    await expect(row(page, "Avery, Ruth")).toContainText("It stood in the title “The mill”");
    await what(page, "Ann Roe").selectOption("New person");
    await expect(row(page, "Ann Roe")).toContainText("as “Roe, Ann”");
    await what(page, "Hill Street Hall").selectOption("New place");
    await isFine("names");

    // Into the text and back, with all that was chosen.
    await row(page, "Avery, Thomas").getByRole("button", { name: "Show the places" }).click();
    await row(page, "Avery, Thomas").getByRole("link").first().click();
    await expect(text(page).locator(".found")).toHaveText("Thomas Avery");
    const words = await text(page).innerText();
    const chapter = page.url();
    await page.goBack();
    await expect(row(page, "Avery, Thomas").getByRole("link").first()).toBeFocused();
    await expect(what(page, "Hill Street Hall")).toHaveValue("place");

    await page.getByRole("button", { name: "Add 4 names" }).click();
    const ask = page.getByRole("dialog");
    await expect(ask.getByRole("listitem")).toHaveText([
      ...["“Ann Roe” → “Roe, Ann”", "“Avery, Ruth” (proposed)", "“Avery, Thomas” (proposed)"],
      ...["“Hill Street Hall”", "5 tags in the chapters"],
      "1 other name, with its pointer in the index",
    ]);
    await isFine("question");
    await ask.getByRole("button", { name: "Add them" }).click();
    await expect(
      page.getByText(
        "4 new names in your list, 5 tags in the chapters, and 1 other name with a pointer.",
      ),
    ).toBeVisible();
    await expect(page.getByText("1 name to look at")).toBeFocused();
    await page.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "Done: 4 names" }).click();
    await isFine("done");
    await page.reload();
    await expect(page.getByText("1 name to look at")).toBeVisible();

    await page.goto("/people");
    await expect(page.getByText("4 in the list")).toBeVisible();
    await expect(page.getByRole("row", { name: /^Avery, Thomas/ })).toContainText("Brother Tom");
    await isFine("people");
    await page.goto(chapter);
    await expect(text(page).locator(".tag, [data-tag]").first()).toBeVisible();
    expect(await text(page).innerText()).toBe(words);
  });

test("with many names each is there to be read before any is made", async ({
  page,
  setupUrl,
  longBook,
}) => {
  test.setTimeout(120_000);
  await setUp(page, setupUrl);
  await bringIn(page, longBook);
  await page.goto("/people/index-marks");
  await expect(row(page, "Springfield, Ohio")).toContainText("This is a proposal");
  await what(page, "ordination").selectOption("New subject");
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    expect(await axeViolations(page)).toEqual([]);
    if (folder) await page.screenshot({ path: `${folder}/many-${width}.png`, fullPage: true });
    await page
      .getByRole("button", { name: /^Add \d+ names$/ })
      .first()
      .click();
    const ask = page.getByRole("dialog");
    await expect(ask.getByText("“Springfield, Ohio” (proposed)")).toBeVisible();
    await expect(ask.getByText("“ordination”")).toBeVisible();
    expect(await axeViolations(page)).toEqual([]);
    if (folder) await page.screenshot({ path: `${folder}/many-question-${width}.png` });
    await ask.getByRole("button", { name: "Add them" }).scrollIntoViewIfNeeded();
    if (folder) await page.screenshot({ path: `${folder}/many-question-end-${width}.png` });
    await ask.getByRole("button", { name: "Cancel" }).click();
  }
});

test("a place can be left out, and is not proposed after that", async ({
  page,
  setupUrl,
  book,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await setUp(page, setupUrl);
  await bringIn(page, book);
  await page.goto("/people/index-marks");
  const thomas = row(page, "Avery, Thomas");
  await thomas.getByRole("button", { name: "Show the places" }).click();
  await thomas.getByRole("checkbox", { name: "Tag “Avery”" }).uncheck();
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  expect(await axeViolations(page)).toEqual([]);
  if (folder) await page.screenshot({ path: `${folder}/ticks-390.png`, fullPage: true });
  await page.getByRole("button", { name: "Add 2 names" }).click();
  await expect(page.getByRole("dialog")).toContainText("2 tags in the chapters");
  await page.getByRole("dialog").getByRole("button", { name: "Add them" }).click();
  await expect(thomas).toContainText("1 of 2 places has no tag for it.");
  await expect(what(page, "Avery, Thomas")).toHaveValue("");
  await page.getByRole("button", { name: "Close" }).click();
  if (folder) await page.screenshot({ path: `${folder}/begun-390.png`, fullPage: true });
});

test("a chapter that is open in another window is named before the tags", async ({
  page,
  context,
  setupUrl,
  book,
}) => {
  test.setTimeout(90_000);
  await setUp(page, setupUrl);
  await bringIn(page, book);
  await page.goto("/people/index-marks");
  await row(page, "Avery, Thomas").getByRole("button", { name: "Show the places" }).click();
  const link = row(page, "Avery, Thomas").getByRole("link").first();
  const other = await context.newPage();
  await other.goto((await link.getAttribute("href")) ?? "");
  await expect(text(other)).toHaveAttribute("contenteditable", "true");
  for (const width of [390, 820, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.reload();
    await expect(page.getByText(/^You have “.+” open for writing in another window/)).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    expect(await axeViolations(page)).toEqual([]);
    if (folder) await page.screenshot({ path: `${folder}/open-marks-${width}.png` });
  }
  await other.goto("/people");
  await expect(page.getByText(/open for writing/)).toHaveCount(0, { timeout: 25_000 });
});

test("one undo takes the tags off, and doing it again makes nobody twice", async ({
  page,
  setupUrl,
  book,
}) => {
  test.setTimeout(90_000);
  await setUp(page, setupUrl);
  await bringIn(page, book);
  await page.getByRole("link", { name: "Look at the marks" }).click();
  const make = async (names: string, yes: string) => {
    await page.getByRole("button", { name: names }).click();
    await page.getByRole("dialog").getByRole("button", { name: yes }).click();
  };
  await make("Add 2 names", "Add them");
  await expect(page.getByText("3 names to look at")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText(/^The tags are off again/)).toBeVisible();
  await expect(what(page, "Avery, Thomas").locator("option:checked")).toHaveText(
    "“Avery, Thomas”, a person in your list",
  );
  await make("Add 2 names", "Add them");
  await expect(page.getByText("3 tags in the chapters.")).toBeVisible();
  await page.goto("/people");
  await expect(page.getByText("2 in the list")).toBeVisible();

  // The answer is lost, but it was done.
  await page.goto("/people/index-marks");
  await what(page, "mortar").selectOption("New subject");
  await page.route("**/api/imports/*/index-marks", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fetch();
    await route.abort();
  });
  await make("Add 1 name", "Add it");
  await expect(
    page.getByText("The names are in your list, and their places have tags."),
  ).toBeVisible();
  await page.goto("/people");
  await expect(page.getByText("3 in the list")).toBeVisible();
});

test("with suggested changes in its chapters, the marks come first", async ({
  page,
  setupUrl,
  book,
}) => {
  test.setTimeout(90_000);
  await setUp(page, setupUrl);
  await bringIn(page, book);
  await page.route("**/api/outline/marks", async (route) => {
    const { pieces } = (await (await route.fetch()).json()) as { pieces: object[] };
    await route.fulfill({ json: { pieces: pieces.map((one) => ({ ...one, suggestions: 2 })) } });
  });
  for (const width of [390, 820, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/people/index-marks");
    await expect(page.getByText(/^Do this before you accept suggested changes\./)).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    expect(await axeViolations(page)).toEqual([]);
    if (folder) await page.screenshot({ path: `${folder}/marks-first-${width}.png` });
  }
});
