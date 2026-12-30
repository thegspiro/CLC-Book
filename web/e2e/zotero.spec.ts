import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { axeViolations, expect, overflow, setUp, test } from "./fixtures";
import { addSources } from "./sources";

/** Bringing in made-up sources from a file as Zotero writes it, against the real server. */

const person = (given: string, family: string) => ({ given, family });
const on = (...parts: (number | string)[]) => ({ "date-parts": [parts] });

const items = [
  {
    ...{ type: "book", title: "A Hall of Our Own", publisher: "Harbor Press" }, // is there already
    ...{ author: [person("Thomas", "Avery")], issued: on(1988) },
  },
  {
    ...{ type: "book", publisher: "Example Press", "publisher-place": "Springfield" },
    title:
      "Rivers, Roads, and Rented Rooms: How Small Congregations Found a Place to Meet in the Years after the War, with Letters and Photographs from Eleven Towns",
    author: [person("Ann", "Doe"), person("Bo", "Roe"), person("Cy", "Poe")],
    issued: on("1998"),
    abstract: "A summary that stays in Zotero.",
    note: "Ask at the library for the second volume.",
  },
  {
    ...{ type: "article-journal", title: "<i>Lanterns</i> and Their Makers", volume: 12, issue: 3 },
    ...{ "container-title": "Journal of Small Lights", author: [person("Zoë", "Šimek")] },
    ...{ issued: { "date-parts": [[1987]], season: "Spring" }, page: "45-60" },
  },
  {
    ...{ type: "article-newspaper", title: "The café that was a chapel" },
    ...{ "container-title": "Springfield Courier", issued: on(1951, 5, 2) },
  },
  { type: "article-magazine", title: "A Long Winter", "container-title": "The Lantern" },
  {
    ...{ type: "webpage", title: "Our history", URL: "example.org/history" }, // no such address
    issued: on(2019, 2, 31), // and no such day
  },
  { type: "speech", title: "On Hope", author: [person("Ivor", "Lunde")], issued: on(1961, 4, 2) },
  {
    // Is there too. It has no title, so who wrote it, to whom, and when say so.
    ...{ type: "personal_communication", genre: "Letter", issued: on(1952, 11, 3) },
    ...{ author: [person("Ruth", "Ellison")], recipient: [person("Thomas", "Avery")] },
  },
  { type: "thesis", title: "Meeting Houses of the Plain", author: [person("Mo", "Quill")] },
  {
    ...{ type: "chapter", title: "The First Roof", "container-title": "Barns and Halls" },
    ...{ author: [person("Eve", "Moe")], editor: [person("Bo", "Roe")], issued: on(1974) },
  },
  { type: "motion_picture", title: "Harvest", issued: on(1969) },
  { type: "document", note: "Nothing can find this one." },
].map((item, at) => ({ id: `http://zotero.org/users/local/x/items/${at}`, ...item }));

async function choose(page: Page, name: string, all: unknown) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name }).click();
  const buffer = Buffer.from(typeof all === "string" ? all : JSON.stringify(all, null, "\t"));
  await (await chooser).setFiles({ name: "My Library.json", mimeType: "application/json", buffer });
}
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });

for (const [width, height] of [
  [390, 844],
  [820, 1180],
  [1280, 800],
] as const)
  test(`sources from Zotero and back to it, at ${width}`, async ({ page, setupUrl }) => {
    test.setTimeout(90_000);
    await setUp(page, setupUrl);
    await page.setViewportSize({ width, height });
    /** In every scheme, as it is now. */
    const isFine = async (name: string) => {
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      const chosen = await page.evaluate(() => document.documentElement.dataset.scheme);
      for (const scheme of ["light", "dark", "contrast"]) {
        await page.evaluate((one) => (document.documentElement.dataset.scheme = one), scheme);
        expect(await axeViolations(page), scheme).toEqual([]);
        if (process.env.SHOTS_DIR)
          for (const fullPage of [true, false])
            await page.screenshot({
              path: `${process.env.SHOTS_DIR}/zotero-${name}-${scheme}-${width}${fullPage ? "-full" : ""}.png`,
              fullPage,
            });
      }
      await page.evaluate((one) => (document.documentElement.dataset.scheme = one), chosen);
    };

    await page.getByRole("link", { name: "Sources" }).click();
    await expect(page.getByText(/This is the list of the books/)).toBeVisible();
    await isFine("empty");
    await addSources(page);
    await page.getByRole("link", { name: "Bring in sources from Zotero" }).click();
    await expect(heading(page, "Bring in sources from Zotero")).toBeFocused();
    await choose(page, "Choose the file", "TY  - BOOK\nER  - ");
    await expect(page.getByRole("alert")).toContainText("under Format choose CSL JSON");
    await isFine("begin");

    await choose(page, "Choose the file", items);
    await expect(heading(page, "Choose what comes in")).toBeFocused();
    await expect(page.getByRole("checkbox")).toHaveCount(11);
    await expect(page.getByRole("checkbox", { name: /Letter to Thomas Avery/ })).not.toBeChecked();
    await expect(page.getByText("7 of 11 ticked")).toBeVisible();
    const lost = "Not kept, or not all of it: Web address, Date on the page.";
    await expect(page.getByText(lost)).toBeVisible();
    await isFine("list");
    // By keyboard, and what has the focus is not under the bar.
    const mine = page.getByRole("checkbox", { name: /^Harvest/ });
    await mine.focus();
    await page.keyboard.press("Space");
    await expect(mine).not.toBeChecked();
    await expect(page.getByText("6 of 11 ticked")).toBeVisible();
    await page.keyboard.press("Space");
    await heading(page, "Choose what comes in").focus();
    for (let at = 0; at < 30; at += 1) {
      await page.keyboard.press("Tab");
      const under = await page.evaluate(() => {
        const now = document.activeElement;
        const bar = document.querySelector(".source-save-bar");
        if (now === null || bar === null || !now.closest(".zotero-list")) return 0;
        return now.getBoundingClientRect().bottom - bar.getBoundingClientRect().top;
      });
      expect(under).toBeLessThanOrEqual(0);
    }

    // The bar comes before the rows for the keys, and stands under the last of them.
    const bringIn = page.getByRole("button", { name: "Bring in 7 sources" });
    await page.getByRole("button", { name: "Choose another file" }).focus();
    await page.keyboard.press("Tab");
    await expect(bringIn).toBeFocused();
    await expect(bringIn).toBeInViewport({ ratio: 1 });
    await page.evaluate(() => {
      scrollTo(0, document.documentElement.scrollHeight);
    });
    const last = await page.locator(".zotero-list li").last().boundingBox();
    const bar = await page.locator(".source-save-bar").boundingBox();
    if (last === null || bar === null) throw new Error("not to be seen");
    expect(last.y + last.height).toBeLessThanOrEqual(bar.y);
    if (process.env.SHOTS_DIR)
      await page.screenshot({ path: `${process.env.SHOTS_DIR}/zotero-end-${width}.png` });
    await bringIn.click();
    await expect(heading(page, "7 sources came in")).toBeFocused();
    await isFine("done");
    await page.getByRole("link", { name: "See your sources" }).click();
    await expect(page.getByText("16 sources")).toBeVisible();
    await isFine("sources");
    await page.getByRole("searchbox").fill("lanterns makers");
    await page.getByRole("link", { name: "Lanterns and Their Makers" }).click();
    await expect(page.getByLabel("Name of the journal")).toHaveValue("Journal of Small Lights");
    await page.getByRole("link", { name: "All sources" }).click();

    // The file for Zotero has them, and brings in nothing that is there.
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Download them for Zotero" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^Sources for Zotero, \d{4}-\d\d-\d\d\.json$/);
    const written = await readFile(await file.path(), "utf8");
    const titles = (JSON.parse(written) as { title?: string }[]).map(({ title }) => title);
    expect(titles).toHaveLength(16);
    expect(titles).toContain("Lanterns and Their Makers");
    await page.getByRole("link", { name: "Bring in sources from Zotero" }).click();
    await choose(page, "Choose another file", items);
    await expect(page.getByText("None of 11 ticked")).toBeVisible();
  });

test("the answer is lost half way, and 1,500 sources are each there once", async ({
  page,
  setupUrl,
}) => {
  test.setTimeout(90_000);
  await setUp(page, setupUrl);
  const many = Array.from({ length: 1500 }, (_, at) => ({
    ...{ type: "book", title: `Example ${at}`, author: [person("Ann", `Doe ${at % 90}`)] },
    ...{ issued: on(1900 + (at % 100)), abstract: "words ".repeat(400) },
  }));
  await page.goto("/sources/zotero");
  await choose(page, "Choose the file", many);
  await expect(page.getByText("1,500 of 1,500 ticked")).toBeVisible({ timeout: 30_000 });
  // From the press to the next picture on the screen.
  const took = await page.evaluate(async () => {
    const boxes = [...document.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    const times: number[] = [];
    for (const box of boxes.slice(0, 10)) {
      const began = performance.now();
      box.click();
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
      times.push(performance.now() - began);
    }
    return times.sort((a, b) => a - b)[5] ?? Infinity;
  });
  process.stdout.write(`a tick among 1,500: ${Math.round(took)} ms\n`);
  expect(took).toBeLessThan(200);
  await page.getByRole("button", { name: "Tick all" }).click();
  let times = 0;
  await page.route("**/api/sources/many", async (route) => {
    if (++times !== 3) return route.continue();
    await route.fetch(); // they are made, and nobody hears of it
    await route.abort();
  });
  await page.getByRole("button", { name: "Bring in 1,500 sources" }).click();
  await expect(page.getByRole("alert")).toContainText("The server cannot be reached");
  await expect(page.getByText("400 of 1,500 are in.")).toBeVisible();
  await page.getByRole("link", { name: "Sources" }).click();
  await expect(page.getByText("400 of 1,500 sources from Zotero are in.")).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  if (process.env.SHOTS_DIR)
    await page.screenshot({ path: `${process.env.SHOTS_DIR}/zotero-stopped.png` });
  await page.getByRole("link", { name: "See why" }).click();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(heading(page, "1,500 sources came in")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("link", { name: "See your sources" }).click();
  await expect(page.getByText("1,500 sources", { exact: true })).toBeVisible();
});
