import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FileChooser, Page } from "@playwright/test";
import { axeViolations, expect, overflow, setUp, test as base } from "./fixtures";
import { run } from "./run";

/** Bringing in a made-up Word file, against the real server, its database, and its worker. */

const server = fileURLToPath(new URL("../../server", import.meta.url));
const test = base.extend<object, { book: string }>({
  book: [
    async ({}, use) => {
      const folder = await mkdtemp(join(tmpdir(), "clcbook-word-"));
      const path = join(folder, "A Hall of Our Own.docx");
      const script = fileURLToPath(new URL("word_book.py", import.meta.url));
      await run(process.env.E2E_PYTHON ?? "", [script, path], {
        env: { ...process.env, PYTHONPATH: server },
      });
      await use(path);
      await rm(folder, { recursive: true });
    },
    { scope: "worker" },
  ],
});

const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const press = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name }).first().click();
const saved = (page: Page) => expect(page.getByText("All answers saved")).toBeVisible();

async function choose(
  page: Page,
  name: string | RegExp,
  file: Parameters<FileChooser["setFiles"]>[0],
) {
  const chooser = page.waitForEvent("filechooser");
  await press(page, name);
  await (await chooser).setFiles(file);
}

async function send(page: Page, book: string) {
  await page.goto("/import");
  await choose(page, "Choose a Word file", book);
  await expect(heading(page, "What was found")).toBeVisible({ timeout: 30_000 });
}

test("the whole way: send, check, bring in, see it, and take it out", async ({
  page,
  setupUrl,
  book,
}) => {
  test.setTimeout(90_000);
  await setUp(page, setupUrl);
  await page.goto("/settings");
  await page.getByRole("link", { name: "Bring in a Word file" }).click();
  await expect(heading(page, "Bring in a Word file")).toBeFocused();
  await choose(page, "Choose a Word file", {
    ...{ name: "notes.docx", mimeType: "text/plain", buffer: Buffer.from("not a zip") },
  });
  await expect(page.getByRole("alert")).toContainText("This is not a Word file");
  await choose(page, "Choose a Word file", book);
  await expect(heading(page, "What was found")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("“A Hall of Our Own.docx”")).toBeVisible();

  await page.getByRole("link", { name: "Chapters" }).click();
  await page.getByRole("textbox", { name: "Title of chapter 3" }).fill("The new building");
  await saved(page);

  await page
    .getByRole("link", { name: /^Sources/ })
    .nth(1)
    .click();
  await expect(heading(page, "Sources")).toBeVisible();
  const unsure = page.getByRole("listitem").filter({ hasText: "Check this one" });
  await unsure.getByRole("button", { name: /^Change/ }).click();
  const form = page.getByRole("dialog", { name: "Change this source" });
  await form.getByLabel("Title or description").fill("Letters from the hill");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: "Letters from the hill" })).toBeVisible();

  await page.goto("/import/footnotes");
  await expect(page.getByText("(Mill Press, 1950), 45.")).toBeVisible();
  await press(page, /^All 20 on this page are right/);
  await expect(page.getByText("20 footnotes confirmed.")).toBeVisible();
  await press(page, /^All \d+ on this page are right/);
  await press(page, /^Go on with “Probably matched”/);
  const remark = page.getByRole("listitem").filter({ hasText: "She was there" });
  await remark.getByRole("button", { name: /^Add them after the source/ }).click();
  await expect(remark.getByText("50. She was there when it burned.")).toHaveCount(2);
  await remark.getByRole("button", { name: /^This is right/ }).click();
  await saved(page);
  await page.reload();
  // What was decided is there after a reload.
  await page.getByRole("button", { name: /^Probably matched/ }).click();
  await expect(page.getByRole("heading", { level: 3 })).toHaveCount(1);

  await press(page, "Bring it in");
  const ask = page.getByRole("dialog", { name: "Bring it in?" });
  await expect(ask.getByText(/^4 footnotes are not confirmed/)).toBeVisible();
  await ask.getByRole("button", { name: "Bring it in" }).click();
  await expect(heading(page, "Your book is in the outline")).toBeFocused();
  await expect(page.getByText(/^3 chapters and 1 page came in/)).toBeVisible();

  await page.getByRole("link", { name: "Open the outline" }).click();
  await page.getByRole("link", { name: "A rented hall" }).click();
  const list = page.getByRole("region", { name: "Footnotes" });
  await expect(list.getByRole("listitem")).toHaveCount(8);
  await expect(list).toContainText("John Smith, Barns of the North (Mill Press, 1950), 45.");
  await expect(list).toContainText("50. She was there when it burned.");
  await expect(list.getByText("Not checked yet")).toHaveCount(3);
  await page.goto("/sources");
  await expect(page.getByRole("link", { name: "Letters from the hill" })).toBeVisible();

  await page.goto("/import");
  await press(page, "Take it out again");
  await page.getByRole("dialog").getByRole("button", { name: "Take it out" }).click();
  await expect(heading(page, "What was found")).toBeVisible();
  await expect(page.getByText("It is out of the outline again.")).toBeVisible();
  await page.goto("/outline");
  await expect(page.getByRole("link", { name: "A rented hall" })).toHaveCount(0);
  // And in again, with all that was decided.
  await page.goto("/import");
  await press(page, "Bring it in");
  await page.getByRole("dialog").getByRole("button", { name: "Bring it in" }).click();
  await expect(heading(page, "Your book is in the outline")).toBeVisible();
});

test("the connection drops while it is sent, and the window is closed", async ({
  page,
  setupUrl,
  book,
}) => {
  test.setTimeout(60_000);
  await setUp(page, setupUrl);
  await page.goto("/import");
  let pieces = 0;
  await page.route("**/api/imports/*/file?*", async (route) => {
    pieces += 1;
    // Once in the middle, which it mends by itself, and for good before the last piece.
    if (pieces === 2 || route.request().url().endsWith("at=2000000")) await route.abort();
    else await route.continue();
  });
  await choose(page, "Choose a Word file", book);
  await expect(page.getByText("2 MB of 2.3 MB is here.")).toBeVisible();
  await expect(page.getByText(/There is no connection just now/)).toBeVisible();
  // The browser asks first whether to go, as the file is only in this window.
  page.on("dialog", (dialog) => void dialog.accept());
  await page.unroute("**/api/imports/*/file?*");
  await page.reload();
  // It may have ended just before.
  const again = heading(page, "Your file is not here yet");
  await expect(again.or(heading(page, "What was found"))).toBeVisible({ timeout: 30_000 });
  if (await again.isVisible()) await choose(page, "Choose the same file again", book);
  await expect(heading(page, "What was found")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("link", { name: "Pictures" }).click();
  await expect(page.getByRole("img", { name: /snow/ })).toBeVisible();
});

test("two windows, a wrong file, and then a second one", async ({
  page,
  context,
  setupUrl,
  book,
}) => {
  test.setTimeout(90_000);
  await setUp(page, setupUrl);
  await send(page, book);
  // A file that is no good does not cost this one.
  await choose(page, "Send another file", {
    ...{ name: "old.docx", mimeType: "", buffer: Buffer.from("not a zip") },
  });
  await page.getByRole("dialog").getByRole("button", { name: "Send it" }).click();
  await expect(page.getByText("This is not a Word file")).toBeVisible();
  await expect(heading(page, "What was found")).toBeVisible();

  const other = await context.newPage();
  await other.goto("/import/footnotes");
  await page.goto("/import/sources");
  await expect(heading(other, "Footnotes")).toBeVisible();
  await page.getByRole("button", { name: /^Leave it out.*Barns/ }).click();
  await saved(page);
  // The other window does not know that yet. What it is refused it says, and then it knows.
  await other.getByRole("button", { name: /^This is right.*footnote 1 in A rented hall/ }).click();
  await expect(other.getByRole("alert")).toContainText(
    "It was about footnote 1 in “A rented hall”.",
  );
  await expect(other.getByText(/^You left out the source “Barns/).first()).toBeVisible();

  // Both lose the connection and are closed. The next one has what both decided.
  await context.route("**/api/imports/*/answers", (route) => route.abort());
  await page.goto("/import/places");
  await press(page, /^Leave the mark out/);
  await other.goto("/import/chapters");
  await other.getByRole("textbox", { name: "Title of chapter 3" }).fill("The new building");
  await expect(page.getByText("Not saved yet", { exact: true })).toBeVisible();
  await expect(other.getByText("Not saved yet", { exact: true })).toBeVisible();
  await other.close();
  await context.unroute("**/api/imports/*/answers");
  await page.reload();
  await saved(page);
  await expect(page.getByText("The mark is left out")).toBeVisible();
  await page.goto("/import/chapters");
  await expect(page.getByRole("textbox", { name: "Title of chapter 3" })).toHaveValue(
    "The new building",
  );

  const bring = async () => {
    await press(page, "Bring it in");
    await page.getByRole("dialog").getByRole("button", { name: "Bring it in" }).click();
    await expect(heading(page, "Your book is in the outline")).toBeVisible();
  };
  await bring();
  await press(page, "Send another file");
  await choose(page, "Choose a Word file", book);
  await expect(heading(page, "What was found")).toBeVisible({ timeout: 30_000 });
  await bring();

  // Chapters that are put back after they were taken out would be there twice.
  await press(page, "Take it out again");
  await page.getByRole("dialog").getByRole("button", { name: "Take it out" }).click();
  await expect(heading(page, "What was found")).toBeVisible();
  await other.close();
  await page.goto("/outline");
  await press(page, /^Undo/);
  await expect(page.getByRole("link", { name: "A rented hall" })).toHaveCount(2);
  await page.goto("/import");
  await press(page, "Bring it in");
  const ask = page.getByRole("dialog");
  await ask.getByRole("button", { name: "Bring it in" }).click();
  await ask.getByRole("button", { name: "Take it out again" }).click();
  await expect(ask.getByText("It is out of the outline again.")).toBeVisible();
  await ask.getByRole("button", { name: "Bring it in" }).click();
  await expect(heading(page, "Your book is in the outline")).toBeVisible();
  await page.goto("/outline");
  await expect(page.getByRole("link", { name: "A rented hall" })).toHaveCount(2);
});

test("a damaged file says so, and another can be sent at once", async ({
  page,
  setupUrl,
  book,
}) => {
  test.setTimeout(60_000);
  await setUp(page, setupUrl);
  await page.goto("/import");
  const buffer = Buffer.concat([Buffer.from("PK\u0003\u0004"), Buffer.alloc(3000, 7)]);
  await choose(page, "Choose a Word file", { name: "broken.docx", mimeType: "", buffer });
  await expect(heading(page, "This file could not be read")).toBeVisible({ timeout: 30_000 });
  await choose(page, "Send another file", book);
  await expect(heading(page, "What was found")).toBeVisible({ timeout: 30_000 });
});

test("footnotes with the keyboard alone", async ({ page, setupUrl, book }) => {
  test.setTimeout(60_000);
  await setUp(page, setupUrl);
  await send(page, book);
  await page.goto("/import/footnotes");
  await expect(heading(page, "Footnotes")).toBeFocused();
  const focused = () => page.evaluate(() => document.activeElement?.textContent ?? "");
  const tabTo = async (words: RegExp) => {
    for (let presses = 0; presses < 40; presses++) {
      if (words.test(await focused())) return;
      await page.keyboard.press("Tab");
    }
    throw new Error(`${String(words)} was not reached`);
  };
  await tabTo(/^This is right/);
  await page.keyboard.press("Enter");
  await expect.poll(focused).toMatch(/^Footnote 2/);
  await tabTo(/^This is right.*footnote 2/);
  await page.keyboard.press("Enter");
  await expect.poll(focused).toMatch(/^Footnote 3/);
  await tabTo(/^Another source/);
  await page.keyboard.press("Enter");
  await page.keyboard.type("weirs");
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter"); // on the button that uses it
  await expect(page.getByText("Confirmed: Weirs and Bridges")).toBeVisible();
  await expect.poll(focused).toMatch(/^Footnote 7/);
  await saved(page);
});

const folder = process.env.SHOTS_DIR ?? "";

for (const scheme of ["light", "dark", "contrast"])
  test(`every step in ${scheme}, at three widths`, async ({ page, setupUrl, book }) => {
    test.setTimeout(150_000);
    const looks = async (name: string) => {
      await page.evaluate((chosen) => {
        document.documentElement.dataset.scheme = chosen;
      }, scheme);
      for (const width of [390, 820, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        const at = `${name} at ${width}`;
        await expect(page.getByText("Getting it ready")).toHaveCount(0);
        expect(await overflow(page), at).toBeLessThanOrEqual(0);
        expect(await axeViolations(page), at).toEqual([]);
        const small = await page.locator("body").evaluate((body) =>
          [...body.querySelectorAll("a, button, label:has(input), select, input:not([type])")]
            .filter((one) => one.getClientRects().length > 0 && !one.closest("dialog:not([open])"))
            .filter((one) => {
              // In a row that is a link all of the row can be pressed.
              const place = one.closest(".import-steps li") ?? one;
              const { width, height } = place.getBoundingClientRect();
              return width < 44 || height < 44;
            })
            .map((one) => one.outerHTML.slice(0, 200)),
        );
        expect(small, at).toEqual([]);
        if (folder !== "")
          await page.screenshot({ path: `${folder}/all-${name}-${scheme}-${width}.png` });
      }
    };
    await setUp(page, setupUrl);
    await page.goto("/import");
    await expect(heading(page, "Bring in a Word file")).toBeVisible();
    await looks("before");
    await send(page, book);
    await looks("overview");
    for (const [path, name] of [
      ["chapters", "Chapters"],
      ["sources", "Sources"],
      ["footnotes", "Footnotes"],
      ["footnotes?group=probable", "Footnotes"],
      ["places", "Places marked ##"],
      ["pictures", "Pictures"],
      ["found", "Also found"],
    ] as const) {
      await page.goto(`/import/${path}`);
      await expect(heading(page, name)).toBeVisible();
      await looks(path.replace("?group=", "-"));
      const said = await page.locator("main").innerText();
      expect(said).not.toMatch(/\b(pars(e|ed|ing)|match score|nodes?|jobs?|blobs?|workers?)\b/i);
    }
    await page.goto("/import/footnotes?group=probable");
    await press(page, /^Another source/);
    await looks("choose");
    await page.keyboard.press("Enter");
    await looks("place");
    await page.goto("/import/sources");
    await press(page, /^Change/);
    await looks("form");
    await page.keyboard.press("Escape");
    await press(page, "Bring it in");
    await looks("ask");
    await page.getByRole("dialog").getByRole("button", { name: "Bring it in" }).click();
    await expect(heading(page, "Your book is in the outline")).toBeVisible();
    await looks("after");
  });
